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
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { createMachine } from "../src/devices.js";
import { runCliRom, createToolMachine } from "../src/clitool.js";
import {
  runUxnlin,
  runUxnbal,
  parseUxnlinOutput,
  parseUxnbalOutput,
} from "../src/toolchain.js";
import { assemble } from "../src/assembler.js";
import { findToolchainRom, hasMetadataHeader } from "../src/roms.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(here, "fixtures", "toolchain");
const fixture = (/** @type {string} */ name) => path.join(fixtures, name);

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
  const viaDrifblim = await assemble(fixture("clean.tal"), {
    engine: "drifblim",
  });
  const viaJs = await assemble(fixture("clean.tal"), { engine: "js" });
  assert.equal(viaDrifblim.ok, true);
  assert.equal(viaJs.ok, true);
  assert.deepEqual(
    fs.readFileSync(/** @type {string} */ (viaDrifblim.romPath)),
    fs.readFileSync(/** @type {string} */ (viaJs.romPath)),
    "drifblim and JS engines should produce identical ROMs",
  );
});
