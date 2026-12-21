// SPDX-License-Identifier: EUPL-1.2
// @ts-check
/**
 * CLI for the static linters: source lint over the ~include tree plus
 * whole-program stack inference over the assembled bytes.
 *
 *   node scripts/lint.mjs <entry.tal> [app|lib] [--baseline <file>] [--strict]
 *
 * Include paths resolve against the process cwd after the including
 * file's directory misses (the Volvelle trees are root-relative and
 * assemble from the project root), so run from the repository root.
 *
 * Findings print as `file:line: severity: rule: message`. A baseline
 * file lists accepted findings, one stable key per line:
 * `file: rule: @name` (the leading token of the message — usually the
 * routine). Line numbers are deliberately absent so edits do not rot
 * the baseline; a listed key suppresses every finding whose key starts
 * with it.
 * Without --strict the exit code is always 0 (advisory); with --strict
 * it is 1 when any non-suppressed error-severity finding remains.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { lint } from "../src/linter.js";
import { stackLintSource } from "../src/stacklint.js";

const args = process.argv.slice(2);
const entry = args.find((a) => !a.startsWith("--") && !a.startsWith("app") && !a.startsWith("lib"));
const modeArg = args.find((a) => a === "app" || a === "lib");
const mode = modeArg ?? "lib";
const strict = args.includes("--strict");
const baseIdx = args.indexOf("--baseline");
const baselineFile = baseIdx >= 0 ? args[baseIdx + 1] : undefined;

if (!entry) {
  console.error("usage: node scripts/lint.mjs <entry.tal> [app|lib] [--baseline <file>] [--strict]");
  process.exit(1);
}

/** @type {Set<string>} */
const baseline = new Set();
if (baselineFile && fs.existsSync(baselineFile)) {
  for (const line of fs.readFileSync(baselineFile, "utf8").split("\n")) {
    const key = line.trim();
    if (key && !key.startsWith("#")) baseline.add(key);
  }
}

const rel = (/** @type {string} */ f) => path.relative(process.cwd(), f) || f;
const keyOf = (/** @type {{file: string, rule: string, message: string}} */ v) =>
  `${rel(v.file)}: ${v.rule}: ${v.message.split(" ")[0] ?? ""}`;

/** @type {{file: string, line: number, rule: string, severity: string, message: string}[]} */
const all = [];

const source = await lint(entry, { mode });
all.push(...source.violations);

let whole = null;
const traceIdx = args.indexOf("--trace");
const traceName = traceIdx >= 0 ? args[traceIdx + 1] : undefined;
try {
  whole = await stackLintSource(entry, { trace: traceName });
} catch {
  whole = null; // assembly failure: the source lint already reports it
}
if (whole) all.push(...whole.violations);

let errors = 0;
const lines = [];
for (const v of all) {
  const key = keyOf(v);
  if (args.includes("--print-keys")) {
    console.log(key);
    continue;
  }
  if ([...baseline].some((b) => key === b || key.startsWith(b))) continue;
  lines.push(`${rel(v.file)}:${v.line}: ${v.severity}: ${v.rule}: ${v.message}`);
  if (v.severity === "error") errors += 1;
}
if (args.includes("--print-keys")) process.exit(0);
lines.sort();
for (const l of lines) console.log(l);
console.log(
  `${all.length - lines.length} suppressed, ${lines.length} reported (${errors} error${errors === 1 ? "" : "s"})`,
);
process.exit(strict && errors > 0 ? 1 : 0);
