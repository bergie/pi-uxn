// SPDX-License-Identifier: EUPL-1.2
// @ts-check
/**
 * Stage 1 assembler: wraps the external `uxnasm` binary and parses the
 * generated .sym symbol file. Designed behind an async `assemble()`
 * contract so a pure-JS assembler can replace it in Stage 2 with zero
 * API changes.
 */
import { assembleTal } from "./uxntal.js";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";

const execFileP = promisify(execFile);

/**
 * @typedef {Object} AssembleError
 * @property {string} file
 * @property {number} line
 * @property {string} message
 */

/**
 * @typedef {Object} AssembleResult
 * @property {boolean} ok
 * @property {string} [romPath]
 * @property {number} [romBytes]
 * @property {Map<number, string>} [symbols] - address -> label
 * @property {AssembleError[]} errors
 * @property {string} [stderr]
 */

/**
 * Locate a usable uxnasm binary: explicit option, PI_UXN_UXNASM env,
 * then PATH.
 * @param {string} [explicit]
 * @returns {string | null}
 */
export function findUxnasm(explicit) {
  const candidates = [explicit, process.env.PI_UXN_UXNASM, "uxnasm"];
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (candidate.includes(path.sep)) {
      const abs = path.resolve(candidate);
      try {
        fs.accessSync(abs, fs.constants.X_OK);
        return abs;
      } catch {
        continue;
      }
    }
    for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
      if (!dir) continue;
      try {
        const full = path.join(dir, candidate);
        fs.accessSync(full, fs.constants.X_OK);
        return full;
      } catch {
        continue;
      }
    }
  }
  return null;
}

/**
 * Parse a uxnasm .sym file: for each label, a big-endian 16-bit address
 * followed by the NUL-terminated label name.
 * @param {Buffer} data
 * @returns {Map<number, string>}
 */
export function parseSym(data) {
  /** @type {Map<number, string>} */
  const symbols = new Map();
  let i = 0;
  while (i + 3 <= data.length) {
    const addr = (data[i] << 8) | data[i + 1];
    i += 2;
    let end = i;
    while (end < data.length && data[end] !== 0) end++;
    const name = data.subarray(i, end).toString("utf8");
    if (name) {
      // First label at an address wins; sublabels refine it later.
      if (!symbols.has(addr)) symbols.set(addr, name);
    }
    i = end + 1;
  }
  return symbols;
}

/**
 * Parse uxnasm's diagnostics into structured errors. The newer uxnasm
 * prints `Message: detail, /path/file.tal:LINE`; older builds print
 * `Message: detail` without a location.
 * @param {string} stderr
 * @param {string} entryPath
 * @returns {AssembleError[]}
 */
export function parseAssemblerErrors(stderr, entryPath) {
  /** @type {AssembleError[]} */
  const errors = [];
  for (const raw of stderr.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("--")) continue;
    const match = /^(.*?),?\s*(.+?\.tal):(\d+)$/.exec(line);
    if (match) {
      errors.push({
        file: match[2],
        line: Number(match[3]),
        message: match[1],
      });
    } else {
      errors.push({ file: entryPath, line: 0, message: line });
    }
  }
  return errors;
}

/**
 * Assemble a .tal file. Default engine is the built-in pure-JS assembler
 * (no toolchain needed); `engine: 'uxnasm'` delegates to the external
 * binary. Both produce the same result shape and, for well-formed input,
 * byte-identical ROM and .sym output.
 * @param {string} entryPath
 * @param {{engine?: 'js' | 'uxnasm', uxnasmPath?: string, outPath?: string}} [options]
 * @returns {Promise<AssembleResult>}
 */
export async function assemble(entryPath, options = {}) {
  const engine = options.engine ?? "js";
  const romPath =
    options.outPath ??
    path.join(
      os.tmpdir(),
      `pi-uxn-${path.basename(entryPath, ".tal")}-${process.pid}.rom`,
    );
  if (engine === "js") {
    const result = assembleTal(entryPath, {
      romPath,
      symPath: romPath + ".sym",
    });
    if (!result.ok) return { ok: false, errors: result.errors };
    return {
      ok: true,
      romPath,
      romBytes: result.romBytes,
      symbols: result.symbols,
      errors: [],
    };
  }
  const assembler = findUxnasm(options.uxnasmPath);
  if (!assembler) {
    return {
      ok: false,
      errors: [
        {
          file: entryPath,
          line: 0,
          message:
            "uxnasm not found: install the Uxn toolchain or set PI_UXN_UXNASM",
        },
      ],
    };
  }
  const absEntry = path.resolve(entryPath);
  /** @type {AssembleError[]} */
  let errors = [];
  try {
    await execFileP(assembler, [absEntry, romPath], {
      cwd: path.dirname(absEntry),
    });
  } catch (err) {
    const e = /** @type {{stdout?: string, stderr?: string, code?: number}} */ (
      err
    );
    // The newer uxnasm reports errors on stdout; older ones on stderr.
    const output = `${e.stdout ?? ""}\n${e.stderr ?? ""}`;
    errors = parseAssemblerErrors(output, entryPath);
    return { ok: false, errors, stderr: output };
  }
  const symPath = romPath + ".sym";
  const rom = fs.readFileSync(romPath);
  const symbols = fs.existsSync(symPath)
    ? parseSym(fs.readFileSync(symPath))
    : new Map();
  return { ok: true, romPath, romBytes: rom.length, symbols, errors };
}
