// SPDX-License-Identifier: EUPL-1.2
// @ts-check
/**
 * End-to-end integration: lint -> assemble -> headless TAP run and
 * UI simulation, against the fixture ROMs. Tests that need the
 * external uxnasm toolchain skip gracefully when it is absent.
 */
import test from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";
import * as url from "node:url";
import { lint } from "../src/linter.js";
import { parseSym, findUxnasm, assemble } from "../src/assembler.js";
import { runTests, uiSim, parseTap } from "../src/runner.js";

const here = path.dirname(url.fileURLToPath(import.meta.url));
const fixtures = (/** @type {string} */ name) =>
  path.join(here, "fixtures", name);
const hasUxnasm = findUxnasm() !== null;

test("linter: clean fixture passes", async () => {
  const violations = await lint(fixtures("smoke.tal"));
  assert.equal(violations.filter((v) => v.severity === "error").length, 0);
});

test("linter: missing stack signature is reported", async () => {
  const bad = fixtures("lint-bad.tal");
  const { writeFileSync } = await import("node:fs");
  writeFileSync(bad, "|0100\n@routine DUP\nBRK\n");
  const violations = await lint(bad);
  const hits = violations.filter((v) => v.rule === "MISSING_STACK_SIGNATURE");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].severity, "error");
});

test("linter: zero-page rewind after |0100 is an error", async () => {
  const bad = fixtures("lint-rewind.tal");
  const { writeFileSync } = await import("node:fs");
  writeFileSync(bad, "|0100\nBRK\n|00 @var $1\n");
  const violations = await lint(bad);
  assert.ok(
    violations.some(
      (v) => v.rule === "ZERO_PAGE_REWIND" && v.severity === "error",
    ),
  );
});

test("linter: app mode checks the metadata header", async () => {
  const bad = fixtures("lint-meta.tal");
  const { writeFileSync } = await import("node:fs");
  writeFileSync(bad, "|0100\n@on-reset ( -> )\nBRK\n");
  const violations = await lint(bad, { mode: "app" });
  assert.ok(violations.some((v) => v.rule === "MISSING_METADATA_HEADER"));
  // lib mode does not
  const libViolations = await lint(bad, { mode: "lib" });
  assert.ok(!libViolations.some((v) => v.rule === "MISSING_METADATA_HEADER"));
});

test("linter: ,&label JCN is flagged", async () => {
  const bad = fixtures("lint-jump.tal");
  const { writeFileSync } = await import("node:fs");
  writeFileSync(bad, "|0100\n@main ( -- )\n,&skip JCN\nBRK\n&skip\nBRK\n");
  const violations = await lint(bad);
  assert.ok(violations.some((v) => v.rule === "SUSPECT_REL_JUMP"));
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

test("runTests executes the smoke fixture with AgentTest", {
  skip: !hasUxnasm && "uxnasm not installed",
}, async () => {
  const summary = await runTests(fixtures("smoke.tal"));
  assert.equal(summary.ok, true);
  assert.equal(summary.assertions, 2);
  assert.equal(summary.stackLeaks, 0);
  assert.ok((summary.cycles ?? 0) > 0);
});

test("runTests reports failing assertions with details", {
  skip: !hasUxnasm && "uxnasm not installed",
}, async () => {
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

test("runTests catches a real stack bug", {
  skip: !hasUxnasm && "uxnasm not installed",
}, async () => {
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

test("uiSim boots a screen fixture and reports the grid", {
  skip: !hasUxnasm && "uxnasm not installed",
}, async () => {
  const result = await uiSim(fixtures("screen.tal"), {});
  assert.equal(result.ok, true);
  assert.equal(result.meta?.actualWidth, 320);
  assert.equal(result.meta?.actualHeight, 240);
  assert.equal(result.grid?.length, 30);
  assert.equal(result.grid?.[0]?.length, 40);
  assert.equal(result.idleDrawOps, 0);
});

test("uiSim flags a redraw-happy ROM", {
  skip: !hasUxnasm && "uxnasm not installed",
}, async () => {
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

test("opctest conformance: official opcode suite passes in lenient mode", {
  skip: !hasUxnasm && "uxnasm not installed",
}, async () => {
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

test("opctest conformance: strict mode faults exactly at the stack-wrap test", {
  skip: !hasUxnasm && "uxnasm not installed",
}, async () => {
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
