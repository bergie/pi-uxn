// SPDX-License-Identifier: EUPL-1.2
// @ts-check
/**
 * Upstream toolchain ROM suite: the vendored drifblim/uxnbal/uxnlin ROMs
 * run on the built-in VM through the uxn2 console CLI protocol, and the
 * wrapper modules parse their plain-text output into structured results.
 */
import { test } from "node:test";
import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createMachine } from "../src/devices.js";
import { runCliRom, createToolMachine } from "../src/clitool.js";
import {
  runUxnlin,
  runUxnbal,
  parseUxnlinOutput,
  parseUxnbalOutput,
} from "../src/toolchain.js";
import { assemble, findUxnasm } from "../src/assembler.js";
import { findToolchainRom, hasMetadataHeader } from "../src/roms.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(here, "fixtures", "toolchain");
const fixture = (/** @type {string} */ name) => path.join(fixtures, name);
const tmp = (/** @type {string} */ name) =>
  path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pi-uxn-toolchain-")), name);

test("toolchain ROMs are vendored with valid metadata headers", () => {
  for (const name of ["drifblim", "uxnbal", "uxnlin"]) {
    const romPath = findToolchainRom(name);
    assert.ok(romPath, `${name}.rom should be vendored`);
    const rom = new Uint8Array(fs.readFileSync(romPath));
    assert.ok(hasMetadataHeader(rom), `${name}.rom metadata header`);
  }
  assert.equal(findToolchainRom("nonexistent"), null);
  // an explicit path that does not exist falls through to the vendored copy
  assert.match(
    String(findToolchainRom("uxnbal", "/nonexistent/path.rom")),
    /vendor\/roms\/uxnbal\.rom$/,
  );
  assert.match(
    String(findToolchainRom("drifblim")),
    /vendor\/roms\/drifblim\.rom$/,
  );
});

test("parseUxnlinOutput: warnings, summary and pass-through", () => {
  const parsed = parseUxnlinOutput(
    '-- POP POP "POP2", in main, at lintme.tal:1\nLinted lintme.tal with 5 tokens, 1 warnings.\n',
  );
  assert.equal(parsed.warnings.length, 1);
  assert.deepEqual(parsed.warnings[0], {
    text: 'POP POP "POP2"',
    scope: "main",
    file: "lintme.tal",
    line: 1,
  });
  assert.deepEqual(parsed.summary, {
    file: "lintme.tal",
    tokens: 5,
    warnings: 1,
  });
  assert.deepEqual(
    parseUxnlinOutput("Linted clean.tal with 8 tokens, 0 warnings.\n"),
    {
      warnings: [],
      summary: { file: "clean.tal", tokens: 8, warnings: 0 },
      unknown: [],
    },
  );
});

test("parseUxnbalOutput: imbalance, issue lines and summary", () => {
  const parsed = parseUxnbalOutput(
    "-- Imbalance: @main <rst>(+2) in BRK\nBalanced unbal.tal with 0/1 validated, 1 definitions, 1 warnings.\n",
  );
  assert.deepEqual(parsed.issues, ["Imbalance: @main <rst>(+2) in BRK"]);
  assert.deepEqual(parsed.summary, {
    file: "unbal.tal",
    validated: 0,
    total: 1,
    definitions: 1,
    warnings: 1,
  });
  const duplicate = parseUxnbalOutput("-- Duplicate: err-duplicate\n");
  assert.deepEqual(duplicate.issues, ["Duplicate: err-duplicate"]);
  assert.equal(duplicate.summary, null);
  const clean = parseUxnbalOutput(
    "Balanced clean.tal with 1/1 validated, 1 definitions, 0 warnings.\n",
  );
  assert.deepEqual(clean.issues, []);
  assert.equal(clean.summary?.validated, 1);
});

test("runUxnlin: clean fixture passes, pattern fixture warns", () => {
  const clean = runUxnlin(fixture("clean.tal"));
  assert.equal(clean.available, true);
  assert.equal(clean.ok, true);
  assert.deepEqual(clean.warnings, []);
  assert.equal(clean.fault, null);

  const linted = runUxnlin(fixture("lintme.tal"));
  assert.equal(linted.available, true);
  assert.equal(linted.ok, false);
  assert.equal(linted.warnings.length, 1);
  assert.equal(linted.warnings[0].text, 'POP POP "POP2"');
  assert.equal(linted.warnings[0].scope, "main");
  assert.equal(linted.warnings[0].file, "lintme.tal");
  assert.equal(linted.warnings[0].line, 2);
});

test("runUxnbal: clean fixture validates, unbalanced fixture warns", () => {
  const clean = runUxnbal(fixture("clean.tal"));
  assert.equal(clean.available, true);
  assert.equal(clean.ok, true);
  assert.deepEqual(clean.issues, []);
  assert.equal(clean.summary?.validated, clean.summary?.total);

  const unbalanced = runUxnbal(fixture("unbal.tal"));
  assert.equal(unbalanced.available, true);
  assert.equal(unbalanced.ok, false);
  assert.ok(
    unbalanced.issues.some((issue) => issue.startsWith("Imbalance:")),
    `expected an Imbalance issue, got ${JSON.stringify(unbalanced.issues)}`,
  );
  assert.equal(unbalanced.summary?.warnings ?? 0, 1);
});

test("runCliRom: boots a tool ROM and delivers args per the uxn2 protocol", () => {
  const romPath = findToolchainRom("uxnbal");
  assert.ok(romPath);
  const machine = createToolMachine(fixtures);
  const result = runCliRom(machine, new Uint8Array(fs.readFileSync(romPath)), [
    path.basename(fixture("clean.tal")),
  ]);
  assert.equal(result.ok, true);
  assert.equal(result.exitCode, 0); // uxnbal halts with #800f -> code 0
  assert.match(result.stderr, /^Balanced clean\.tal with 1\/1 validated/);
  assert.ok(result.cycles > 0);
});

test("assemble engine 'drifblim': produces a runnable ROM and symbols", async () => {
  const result = await assemble(fixture("clean.tal"), {
    engine: "drifblim",
  });
  assert.equal(result.ok, true);
  assert.ok((result.romBytes ?? 0) > 0);
  assert.ok(result.romPath);
  assert.equal(result.errors.length, 0);
  assert.ok(result.symbols?.has(0x0100) ?? false, "main symbol at 0x0100");
  // the assembled ROM runs and prints its text
  const machine = createMachine({ strict: false });
  machine.loadRom(
    new Uint8Array(fs.readFileSync(/** @type {string} */ (result.romPath))),
  );
  const run = machine.uxn.evalVector(0x0100, 100_000);
  assert.equal(run.ok, true);
  const { stdout } = machine.console.drainOutput();
  assert.equal(stdout, "made by drifblim\n");
  assert.ok(
    [...(result.symbols?.values() ?? [])].includes("<print>"),
    "<print> symbol should be present",
  );
  // temporary outputs live in the default romPath location
  assert.ok(fs.existsSync(/** @type {string} */ (result.romPath)));
});

test("assemble engine 'drifblim': reports structured errors", async () => {
  const result = await assemble(fixture("badasm.tal"), {
    engine: "drifblim",
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.length > 0);
  assert.ok(
    result.errors.some((e) => /Reference invalid/.test(e.message)),
    `expected a Reference invalid error, got ${JSON.stringify(result.errors)}`,
  );
});

test("assemble engine 'drifblim': matches the JS engine output", async () => {
  const outDrifblim = tmp("drifblim-parity.rom");
  const outJs = tmp("js-parity.rom");
  const viaDrifblim = await assemble(fixture("clean.tal"), {
    engine: "drifblim",
    outPath: outDrifblim,
  });
  const viaJs = await assemble(fixture("clean.tal"), {
    engine: "js",
    outPath: outJs,
  });
  assert.equal(viaDrifblim.ok, true);
  assert.equal(viaJs.ok, true);
  assert.deepEqual(
    fs.readFileSync(/** @type {string} */ (viaDrifblim.romPath)),
    fs.readFileSync(/** @type {string} */ (viaJs.romPath)),
    "drifblim and JS engines should produce identical ROMs",
  );
  assert.equal(viaDrifblim.romBytes, viaJs.romBytes);
  // Same label set at the same addresses, except for 0x0100: drifblim
  // hardcodes a "Top" entry label in its sym (core.tal &reset "Top)
  // where uxnasm/the js engine record the source label (@main).
  const stripEntry = (/** @type {Map<number, string>} */ m) =>
    [...m].filter(([addr]) => addr !== 0x0100).sort((a, b) => a[0] - b[0]);
  assert.deepEqual(
    stripEntry(viaDrifblim.symbols ?? new Map()),
    stripEntry(viaJs.symbols ?? new Map()),
  );
});

// --- 100% stock uxn toolchain parity --------------------------------
//
// The built-in stack must behave indistinguishably from the reference
// C toolchain: assemble() engines produce the same bytes as stock
// uxnasm, and console ROMs produce the same stdout/stderr/exit code
// under the built-in VM as under stock uxncli.

/**
 * Locate the stock uxncli binary: explicit env var, then PATH.
 * @returns {string | null}
 */
function findUxncli() {
  const explicit = process.env.PI_UXN_UXNCLI;
  if (explicit && fs.existsSync(explicit)) return explicit;
  const probe = spawnSync("uxncli", [], { encoding: "utf8" });
  if (probe.error && /** @type {any} */ (probe.error).code === "ENOENT") {
    return null;
  }
  return "uxncli";
}

const stockUxnasm = findUxnasm();
const stockUxncli = findUxncli();

/** Every fixture that participates in assembler parity. The 54K acid
 *  fixture is excluded: its reference tool is drifblim/drifloon (the
 *  54K assembler), not the C uxnasm, and it is covered by its own
 *  conformance test in conformance.test.js. */
function* fixtureCorpus() {
  const roots = [path.join(here, "fixtures"), fixtures];
  for (const root of roots) {
    for (const name of fs.readdirSync(root)) {
      if (name.endsWith(".tal") && name !== "uxntal-acid.tal") {
        yield path.join(root, name);
      }
    }
  }
}

test("stock uxnasm parity: fixture corpus assembles byte-identically", {
  skip: !stockUxnasm && "uxnasm not installed",
}, async () => {
  for (const tal of fixtureCorpus()) {
    const outJs = tmp(`js-${path.basename(tal)}.rom`);
    const outRef = tmp(`ref-${path.basename(tal)}.rom`);
    const viaJs = await assemble(tal, { engine: "js", outPath: outJs });
    const viaRef = await assemble(tal, { engine: "uxnasm", outPath: outRef });
    assert.equal(
      viaJs.ok,
      viaRef.ok,
      `${tal}: engines disagree on whether the source assembles`,
    );
    if (!viaJs.ok) continue;
    assert.deepEqual(
      fs.readFileSync(outJs),
      fs.readFileSync(outRef),
      `${tal}: ROM bytes differ from stock uxnasm`,
    );
    assert.deepEqual(
      fs.readFileSync(`${outJs}.sym`),
      fs.readFileSync(`${outRef}.sym`),
      `${tal}: .sym bytes differ from stock uxnasm`,
    );
  }
});

/**
 * Run a console tool rom under stock uxncli in an isolated work dir.
 * @param {string} romPath
 * @param {string[]} args
 * @param {string} workDir
 */
function runStockUxncli(romPath, args, workDir) {
  const res = spawnSync(stockUxncli ?? "uxncli", [romPath, ...args], {
    cwd: workDir,
    encoding: "utf8",
    timeout: 30_000,
  });
  return {
    ok: res.status === 0,
    exitCode: res.status ?? -1,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

test("stock uxncli parity: toolchain ROMs behave identically", {
  skip: !stockUxncli && "uxncli not installed",
}, () => {
  // [tool rom, entry source, expected-halt exit code]
  const runs = [
    ["drifblim", "clean.tal"],
    ["uxnlin", "lintme.tal"],
    ["uxnbal", "unbal.tal"],
    ["uxnbal", "clean.tal"],
  ];
  for (const [tool, source] of runs) {
    const romPath = findToolchainRom(tool);
    assert.ok(romPath, `${tool}.rom should be vendored`);
    const workDir = fs.mkdtempSync(
      path.join(os.tmpdir(), "pi-uxn-cli-parity-"),
    );
    fs.copyFileSync(fixture(source), path.join(workDir, source));
    const ours = path.join(workDir, "ours.rom");
    const machine = createToolMachine(workDir);
    const viaVm = runCliRom(
      machine,
      new Uint8Array(fs.readFileSync(/** @type {string} */ (romPath))),
      [source, path.basename(ours)],
    );
    const viaCli = runStockUxncli(
      /** @type {string} */ (romPath),
      [source, path.basename(ours)],
      workDir,
    );
    assert.equal(
      viaVm.exitCode,
      viaCli.exitCode,
      `${tool} ${source}: exit code differs (ours ${viaVm.exitCode}, uxncli ${viaCli.exitCode})`,
    );
    assert.equal(
      viaVm.stdout,
      viaCli.stdout,
      `${tool} ${source}: stdout differs`,
    );
    assert.equal(
      viaVm.stderr,
      viaCli.stderr,
      `${tool} ${source}: stderr differs`,
    );
  }
});

test("stock uxncli parity: tap.tal vanilla-mode output matches", {
  skip: !stockUxncli && "uxncli not installed",
}, async () => {
  for (const name of ["tap-plain.tal", "tap-fail.tal"]) {
    const entry = path.join(here, "fixtures", name);
    const out = tmp(`tap-${name}.rom`);
    const viaJs = await assemble(entry, { engine: "js", outPath: out });
    assert.equal(viaJs.ok, true, `${name} should assemble`);
    const workDir = path.dirname(out);
    const viaCli = runStockUxncli(out, [], workDir);
    const machine = createToolMachine(workDir);
    const viaVm = runCliRom(machine, new Uint8Array(fs.readFileSync(out)), []);
    assert.equal(viaCli.stdout, viaVm.stdout, `${name}: TAP output differs`);
    assert.equal(viaCli.exitCode, viaVm.exitCode, `${name}: exit code differs`);
  }
});
