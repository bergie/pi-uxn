// SPDX-License-Identifier: EUPL-1.2
// @ts-check
/**
 * uxn_run generic headless runner: console/argument input, live RAM
 * dumps by address and symbol, File-device operation trace, fault
 * symbolication, and .rom-with-.sym input.
 */
import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as url from "node:url";
import { runProgram } from "../src/runner.js";

const here = path.dirname(url.fileURLToPath(import.meta.url));
const fixtures = (/** @type {string} */ name) =>
  path.join(here, "fixtures", name);

test("run: stdin and args echo, File trace, symbol memory dump", async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-uxn-run-"));
  try {
    const s = await runProgram(fixtures("run-echo.tal"), {
      stdin: "hi",
      args: ["x"],
      workDir,
      dumpFiles: true,
      dumpMemory: ["@saved:2", "@out-name:6", "@payload:6", "0x0100:2"],
      dumpStacks: true,
    });
    assert.equal(s.ok, true, s.failure ?? "");
    assert.equal(s.halted, true);
    assert.equal(s.exitCode, 0);
    assert.match(s.stdout ?? "", /hix/);
    // file trace: one write of 6 bytes into the sandbox
    assert.ok(s.files);
    assert.equal(s.files.length, 1);
    assert.match(s.files[0], /File1 write ok 6B out\.txt/);
    assert.ok(fs.existsSync(path.join(workDir, "out.txt")));
    assert.equal(
      fs.readFileSync(path.join(workDir, "out.txt"), "utf8"),
      "hello!",
    );
    // symbol dumps read live RAM (saved is zero-page, out-name and the
    // code band are real addresses; 0x0100 is the first ROM byte)
    assert.deepEqual(s.memory, [
      `0x00b0 (saved): ab cd`,
      `0x0143 (out-name): 6f 75 74 2e 74 78`,
      `0x014b (payload): 68 65 6c 6c 6f 21`,
      `0x0100 (on-reset): a0 01`,
    ]);
    // stacks dumped at halt
    assert.ok(s.stacks);
    assert.match(s.stacks[0], /^WST: /);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test("run: strict traps report the faulting symbol", async () => {
  const s = await runProgram(fixtures("run-fault.tal"));
  assert.equal(s.ok, false);
  assert.match(s.failure ?? "", /WST_UNDERFLOW/);
  assert.match(s.failure ?? "", /on-reset/);
  assert.equal(s.halted, false);
});

test("run: assembled .rom with sibling .sym loads and runs", async () => {
  const s = await runProgram(fixtures("smoke.rom"));
  assert.equal(s.ok, true, s.failure ?? "");
  assert.ok(s.cycles > 0);
});

test("run: without dumps the summary stays compact", async () => {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-uxn-run-"));
  try {
    const s = await runProgram(fixtures("run-echo.tal"), {
      args: ["a"],
      workDir,
    });
    assert.equal(s.ok, true, s.failure ?? "");
    assert.equal(s.stacks, undefined);
    assert.equal(s.devices, undefined);
    assert.equal(s.memory, undefined);
    assert.equal(s.files, undefined);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});
