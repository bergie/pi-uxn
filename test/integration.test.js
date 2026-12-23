// SPDX-License-Identifier: EUPL-1.2
// @ts-check
/**
 * End-to-end integration: lint -> assemble -> headless TAP run and
 * UI simulation, against the fixture ROMs. Everything here runs on the
 * built-in pure-JS assembler; only the byte-identical comparison tests
 * in uxntal.test.js need the external uxnasm toolchain.
 */
import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as url from "node:url";
import { lint } from "../src/linter.js";
import { parseSym, assemble } from "../src/assembler.js";
import { runTests, uiSim, parseTap } from "../src/runner.js";
import { inspectRom } from "../src/inspector.js";

const here = path.dirname(url.fileURLToPath(import.meta.url));
const fixtures = (/** @type {string} */ name) =>
  path.join(here, "fixtures", name);

test("linter: clean fixture passes", async () => {
  const result = await lint(fixtures("smoke.tal"));
  assert.equal(
    result.violations.filter((v) => v.severity === "error").length,
    0,
  );
  // Counts for the "OK (N files, M routines checked)" summary
  assert.ok(result.files >= 1);
  assert.ok(result.routines >= 1);
});

test("linter: missing stack signature is reported", async () => {
  const bad = fixtures("lint-bad.tal");
  const { writeFileSync } = await import("node:fs");
  writeFileSync(bad, "|0100\n@routine DUP\nBRK\n");
  const result = await lint(bad);
  const hits = result.violations.filter(
    (v) => v.rule === "MISSING_STACK_SIGNATURE",
  );
  assert.equal(hits.length, 1);
  assert.equal(hits[0].severity, "error");
});

test("linter: zero-page rewind after |0100 is an error", async () => {
  const bad = fixtures("lint-rewind.tal");
  const { writeFileSync } = await import("node:fs");
  writeFileSync(bad, "|0100\nBRK\n|00 @var $1\n");
  const result = await lint(bad);
  assert.ok(
    result.violations.some(
      (v) => v.rule === "ZERO_PAGE_REWIND" && v.severity === "error",
    ),
  );
});

test("linter: app mode checks the metadata header", async () => {
  const bad = fixtures("lint-meta.tal");
  const { writeFileSync } = await import("node:fs");
  writeFileSync(bad, "|0100\n@on-reset ( -> )\nBRK\n");
  const result = await lint(bad, { mode: "app" });
  assert.ok(
    result.violations.some((v) => v.rule === "MISSING_METADATA_HEADER"),
  );
  // lib mode does not
  const libResult = await lint(bad, { mode: "lib" });
  assert.ok(
    !libResult.violations.some((v) => v.rule === "MISSING_METADATA_HEADER"),
  );
});

test("linter: ,&label JCN is flagged", async () => {
  const bad = fixtures("lint-jump.tal");
  const { writeFileSync } = await import("node:fs");
  writeFileSync(bad, "|0100\n@main ( -- )\n,&skip JCN\nBRK\n&skip\nBRK\n");
  const result = await lint(bad);
  assert.ok(result.violations.some((v) => v.rule === "SUSPECT_REL_JUMP"));
});

test("linter: a ~ token inside a comment is not an include", async () => {
  // regression (uxnflo session 9): the comment text mentioned
  // ~nonexistent-include.tal and the walk treated it as one
  const result = await lint(fixtures("lint-comment-include.tal"));
  assert.equal(result.files, 1); // only the entry file was visited
  assert.equal(
    result.violations.filter((v) => v.severity === "error").length,
    0,
  );
});

test("linter: @meta block over 256 bytes is flagged in app mode", async () => {
  const bad = fixtures("lint-meta-size.tal");
  const { writeFileSync } = await import("node:fs");
  const longLine = "x".repeat(300);
  writeFileSync(
    bad,
    `|0100
@on-reset ( -> )
;meta #06 DEO2
BRK
@meta 01 "App 0a "${longLine} 00
`,
  );
  const result = await lint(bad, { mode: "app" });
  const hits = result.violations.filter(
    (v) => v.rule === "MISSING_METADATA_HEADER" && /256 bytes/.test(v.message),
  );
  assert.equal(hits.length, 1);
});

test("sym parser handles the uxnasm symbol format", () => {
  // addr16 big-endian + NUL-terminated name, three entries
  const data = Buffer.from([
    0x01,
    0x00,
    0x6d,
    0x61,
    0x69,
    0x6e,
    0x00, // 0x0100 main
    0x01,
    0x20,
    0x68,
    0x65,
    0x6c,
    0x70,
    0x00, // 0x0120 help
  ]);
  const symbols = parseSym(data);
  assert.equal(symbols.get(0x0100), "main");
  assert.equal(symbols.get(0x0120), "help");
});

test("TAP line parser", () => {
  const tap = parseTap("1..3\nok 1 - a\nnot ok 2 - b\n# diag\nok 3 - c\n");
  assert.equal(tap.planned, 3);
  assert.equal(tap.passed, 2);
  assert.equal(tap.failed, 1);
  assert.deepEqual(tap.diags, ["# diag"]);
});

test("runTests executes the smoke fixture with AgentTest", async () => {
  const summary = await runTests(fixtures("smoke.tal"));
  assert.equal(summary.ok, true);
  assert.equal(summary.assertions, 2);
  assert.equal(summary.stackLeaks, 0);
  assert.ok((summary.cycles ?? 0) > 0);
});

test("runTests reports failing assertions with details", async () => {
  const failing = fixtures("tap-fail.tal");
  const { writeFileSync } = await import("node:fs");
  writeFileSync(
    failing,
    `|00 @System &vector $2 &expansion $2 &wst $1 &rst $1 &metadata $2 &r $2 &g $2 &b $2 &debug $1 &state $1
|10 @Console &vector $2 &read $5 &type $1 &write $1 &error $1
|0100
@on-reset ( -> )
	tap-init
	#0001 tap-plan
	#00 ;t/nope tap-ok
	tap-done
BRK
@t/nope "expected 20 "failure 00
|2000
~../../tal/tap.tal
`,
  );
  const summary = await runTests(failing);
  assert.equal(summary.ok, false);
  assert.equal(summary.assertions, 1);
  assert.ok((summary.failure ?? "").includes("not ok"));
});

test("runTests catches a real stack bug", async () => {
  const leaky = fixtures("leaky.tal");
  const { writeFileSync } = await import("node:fs");
  // pushes two bytes then BRK: BRK restores, but the subroutine leaks:
  // sub pushes an extra byte before returning
  writeFileSync(
    leaky,
    `|00 @System &vector $2 &expansion $2 &wst $1 &rst $1 &metadata $2 &r $2 &g $2 &b $2 &debug $1 &state $1
|0100
@on-reset ( -> )
	#01 #02 ;leaky-sub JSR2
	BRK
@leaky-sub ( a^ b^ -- )
	#03 POP POP POP POP
	JMP2r
`,
  );
  const summary = await runTests(leaky);
  assert.equal(summary.ok, false);
  if (!summary.ok)
    assert.ok(
      String(summary.failure).includes("WST_UNDERFLOW") ||
        String(summary.failure).includes("not ok"),
    );
});

test("runTests leakCheck traps a clean-exit leak the restore would absorb", async () => {
  const leakyExit = fixtures("leaky-exit.tal");
  const { writeFileSync } = await import("node:fs");
  // pushes two bytes and exits cleanly: the harness restore absorbs the
  // residue silently unless leakCheck is on
  writeFileSync(
    leakyExit,
    `|00 @System &vector $2 &expansion $2 &wst $1 &rst $1 &metadata $2 &r $2 &g $2 &b $2 &debug $1 &state $1
|0100
@on-reset ( -> )
	#01 #02
	BRK
`,
  );
  const without = await runTests(leakyExit);
  assert.equal(without.ok, true);
  const withCheck = await runTests(leakyExit, { leakCheck: true });
  assert.equal(withCheck.ok, false);
  assert.match(withCheck.failure ?? "", /WST_LEAK/);
});

test("uiSim boots a screen fixture and reports the grid", async () => {
  const result = await uiSim(fixtures("screen.tal"), {});
  assert.equal(result.ok, true);
  assert.equal(result.meta?.actualWidth, 320);
  assert.equal(result.meta?.actualHeight, 240);
  assert.equal(result.grid?.length, 30);
  assert.equal(result.grid?.[0]?.length, 40);
  assert.equal(result.idleDrawOps, 0);
});

test("uiSim writes a full-resolution netpbm screenshot", async () => {
  const { mkdtempSync, readFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "pi-uxn-ppm-"));
  try {
    const ppmPath = join(dir, "screen.ppm");
    const result = await uiSim(fixtures("screen.tal"), { ppmOutPath: ppmPath });
    assert.equal(result.ok, true);
    assert.equal(result.ppmBytes, "P6\n320 240\n255\n".length + 320 * 240 * 3);
    const ppm = readFileSync(ppmPath);
    assert.equal(ppm.subarray(0, 15).toString("ascii"), "P6\n320 240\n255\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("uiSim flags a redraw-happy ROM", async () => {
  const busy = fixtures("busy.tal");
  const { writeFileSync } = await import("node:fs");
  writeFileSync(
    busy,
    `|00 @System &vector $2 &expansion $2 &wst $1 &rst $1 &metadata $2 &r $2 &g $2 &b $2 &debug $1 &state $1
|20 @Screen &vector $2 &width $2 &height $2 &auto $1 &pad $1 &x $2 &y $2 &addr $2 &pixel $1 &sprite $1
|0100
@on-reset ( -> )
	;on-frame .Screen/vector DEO2
	BRK
@on-frame ( -> )
	#0100 .Screen/x DEO2
	#0100 .Screen/y DEO2
	#82 .Screen/pixel DEO
	BRK
`,
  );
  const result = await uiSim(busy, {});
  assert.equal(result.ok, true);
  assert.ok((result.idleDrawOps ?? 0) > 0);
});

test("opctest conformance: official opcode suite passes in lenient mode", async () => {
  // The official 54K opcode tester (wiki.xxiivv.com/etc/opctest.tal.txt):
  // sweeps all 256 opcode forms, verifies stack/RAM/PC/zero-page/device
  // wrap-around and the sentinel. Runs with strict disabled, because the
  // suite deliberately underflows/overflows the stacks to exercise the
  // reference core's circular wrap.
  const { createMachine } = await import("../src/devices.js");
  const asm = await assemble(fixtures("opctest.tal"));
  assert.equal(asm.ok, true, JSON.stringify(asm.errors));
  const fs = await import("node:fs");
  const machine = createMachine({ strict: false });
  machine.uxn.setSymbols(asm.symbols ?? new Map());
  machine.loadRom(
    new Uint8Array(fs.readFileSync(/** @type {string} */ (asm.romPath))),
  );
  const result = machine.uxn.evalVector(0x0100, 100_000_000);
  const { stdout } = machine.console.drainOutput();
  const lines = stdout.split("\n").filter((l) => l.trim().length > 0);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(
    "exitCode" in result ? result.exitCode : 0,
    0,
    "ROM reported failure",
  );
  assert.ok(
    lines.some((l) => l.startsWith("Opc-test: pass")),
    "opcode sweep",
  );
  assert.ok(
    lines.some((l) => l.startsWith("Sentinel: pass")),
    "stack sentinel",
  );
  for (const suite of [
    "Stk-wrap",
    "Ram-wrap",
    "Pc1-wrap",
    "Pc2-wrap",
    "Zer-wrap",
    "Dev-wrap",
    "Lt1-wrap",
    "Lt2-wrap",
    "Jmi-wrap",
    "Jsi-wrap",
    "Jci-wrap",
  ]) {
    const line = lines.find((l) => l.startsWith(suite + ":"));
    assert.ok(line, `missing suite ${suite}`);
    assert.ok(line.endsWith("pass"), line);
  }
  assert.ok(
    !lines.some((l) => l.includes("fail")),
    "no failing tests in output",
  );
});

test("opctest conformance: strict mode faults exactly at the stack-wrap test", async () => {
  // Documents the deliberate divergence: the harness traps on the suite's
  // intentional stack underflow (Stk-wrap) instead of wrapping silently.
  const { createMachine } = await import("../src/devices.js");
  const asm = await assemble(fixtures("opctest.tal"));
  const fs = await import("node:fs");
  const machine = createMachine({ strict: true });
  machine.uxn.setSymbols(asm.symbols ?? new Map());
  machine.loadRom(
    new Uint8Array(fs.readFileSync(/** @type {string} */ (asm.romPath))),
  );
  const result = machine.uxn.evalVector(0x0100, 100_000_000);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.fault, "WST_UNDERFLOW");
    assert.equal(result.symbol, "λ00+0x32");
  }
  const { stdout } = machine.console.drainOutput();
  assert.ok(
    stdout.includes("Opc-test: pass"),
    "full opcode sweep passes under strict too",
  );
  assert.ok(stdout.includes("Sentinel: pass"));
  assert.ok(!stdout.includes("fail"), "no test failed before the fault");
});

test("runTests counts TAP lines printed to Console/write (0x18)", async () => {
  // A ROM may emit plain TAP output without the AgentTest device.
  const plain = fixtures("tap-plain.tal");
  const { writeFileSync } = await import("node:fs");
  writeFileSync(
    plain,
    `|00 @System &vector $2 &expansion $2 &wst $1 &rst $1 &metadata $2 &r $2 &g $2 &b $2 &debug $1 &state $1
|10 @Console &vector $2 &read $5 &type $1 &write $1 &error $1
|0100
@on-reset ( -> )
	;msg
&loop
		LDAk DUP ?&emit
		POP POP2
		BRK
&emit
		#18 DEO
		INC2 !&loop
@msg 6f 6b 20 31 20 2d 20 68 65 6c 6c 6f 0a 6e 6f 74 20 6f 6b 20 32 20 2d 20 62 79 65 0a 00
`,
  );
  const summary = await runTests(plain);
  assert.equal(summary.assertions, 2);
  assert.equal(summary.ok, false);
  assert.ok((summary.failure ?? "").includes("not ok 2"));
});

test("inspector: validates a well-formed metadata block", () => {
  const info = buildMetaRom(
    [
      { tag: 0x56, payload: [0x00, 0x50] },
      { tag: 0x83, payload: [0x03, 0x00] },
    ],
    { padTo: 0x0400, iconAddr: 0x0300 },
  );
  assert.equal(info.metaOk, true);
  assert.deepEqual(info.lines, ["App"]);
  assert.equal(info.version, 0x00);
  assert.equal(info.size, 1 + 4 + 1 + 6);
  assert.equal(info.fields?.length, 2);
  assert.equal(info.fields?.[0]?.tag, 0x56);
  assert.equal(info.fields?.[0]?.name, "varvara-version");
  assert.equal(info.fields?.[0]?.value, 0x0050);
  assert.equal(info.fields?.[1]?.name, "appicon-24x24");
  assert.equal(info.validation.ok, true);
  assert.equal(info.validation.errors.length, 0);
  assert.equal(info.validation.warnings.length, 0);
});

test("inspector: rejects a rom without the metadata header", () => {
  const romPath = writeMetaRom(Buffer.alloc(0x20));
  const info = inspectRom(romPath);
  assert.equal(info.metaOk, false);
  assert.equal(info.validation.ok, false);
  assert.ok(info.validation.errors.some((e) => e.includes("a0 hblb 80 06 37")));
});

test("inspector: rejects truncated fields and over-256 metadata", () => {
  // one field declared but the value short missing from the file
  const truncated = buildMetaRom([{ tag: 0x56, payload: [0x00] }], {
    rawLastField: true,
  });
  assert.equal(truncated.validation.ok, false);
  assert.ok(truncated.validation.errors.some((e) => e.includes("truncated")));
  // over-256 bytes: a very long description
  const big = buildMetaRom([], { textLines: ["App", "x".repeat(300)] });
  assert.equal(big.validation.ok, false);
  assert.ok(big.validation.errors.some((e) => e.includes("256 bytes")));
});

test("inspector: warns on non-zero version and out-of-rom pointers", () => {
  const info = buildMetaRom([{ tag: 0x83, payload: [0x00, 0x10] }], {
    version: 0x01,
  });
  assert.ok(info.validation.warnings.some((w) => w.includes("version")));
  assert.ok(
    info.validation.warnings.some((w) => w.includes("outside the rom body")),
  );
  assert.equal(info.validation.ok, true); // warnings, not errors
});

/**
 * Build a synthetic rom with a metadata block for inspector tests.
 * @param {Array<{tag: number, payload: number[]}>} fields
 * @param {{version?: number, textLines?: string[], rawLastField?: boolean, padTo?: number, iconAddr?: number}} [options]
 * @returns {import('../src/inspector.js').RomInfo}
 */
function buildMetaRom(fields, options = {}) {
  const version = options.version ?? 0x00;
  const textLines = options.textLines ?? ["App"];
  const rom = Buffer.alloc(options.padTo ?? 0x0300);
  rom.set([0xa0, 0x02, 0x00, 0x80, 0x06, 0x37], 0);
  // metadata at 0x0200 -> rom offset 0x0100
  let i = 0x0100;
  rom[i++] = version;
  for (const line of textLines) {
    const bytes = Buffer.from(line + "\0");
    rom.set(bytes, i);
    i += bytes.length;
  }
  if (fields.length > 0 || !options.rawLastField) {
    rom[i++] = fields.length;
    for (const [index, field] of fields.entries()) {
      rom[i++] = field.tag;
      if (index === fields.length - 1 && options.rawLastField) break;
      rom[i++] = field.payload[0];
      rom[i++] = field.payload[1];
    }
  }
  if (options.iconAddr !== undefined) {
    // 24x24 1bpp chr icon: 24 rows x 3 bytes
    rom.set(Buffer.alloc(72, 0xff), options.iconAddr - 0x0100);
  }
  // Without an explicit padTo, the file ends at the metadata body so
  // truncated-field cases really hit the end of file.
  return inspectRom(writeMetaRom(rom.subarray(0, options.padTo ?? i)));
}

/**
 * Write a rom image to a temp file and return its path.
 * @param {Buffer} rom
 * @returns {string}
 */
function writeMetaRom(rom) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-uxn-rom-"));
  const romPath = path.join(dir, "meta.rom");
  fs.writeFileSync(romPath, rom);
  return romPath;
}
