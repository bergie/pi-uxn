// SPDX-License-Identifier: EUPL-1.2
// @ts-check
/**
 * Device suite: Screen blitting/blending, File sandbox, Controller,
 * AgentTest (0xd0) TAP and stack-leak semantics.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createMachine } from "../src/devices.js";
import { fnv1a64 } from "../src/screen.js";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

const SANDBOX_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "tmp-uxn-"));
const SANDBOX_DIR = path.join(SANDBOX_ROOT, "sandbox");

test("screen: pixel plot and quadrant fill", () => {
  const m = createMachine({ width: 64, height: 32 });
  m.uxn.dev[0x28] = 0;
  m.uxn.dev[0x29] = 10; // x=10
  m.uxn.dev[0x2a] = 0;
  m.uxn.dev[0x2b] = 5; // y=5
  m.screen.deo(0x0e, 0x02); // plot color 2 on bg
  assert.equal(m.screen.bg[10 + 5 * 64], 2);
  // fill quadrant to the right/down from 20,10
  m.uxn.dev[0x28] = 0;
  m.uxn.dev[0x29] = 20;
  m.uxn.dev[0x2a] = 0;
  m.uxn.dev[0x2b] = 10;
  m.screen.deo(0x0e, 0x83); // fill, color 3
  assert.equal(m.screen.bg[20 + 10 * 64], 3);
  assert.equal(m.screen.bg[63 + 31 * 64], 3);
  assert.equal(m.screen.bg[19 + 10 * 64], 0); // outside quadrant
  assert.equal(m.screen.bg[63 + 9 * 64], 0); // above y=10
});

test("screen: 1bpp sprite blit with blend and flip", () => {
  const m = createMachine({ width: 16, height: 8 });
  // sprite: single row 0b11111111 at row 0
  m.uxn.ram[0x0200] = 0xff;
  m.uxn.dev[0x2c] = 0x02;
  m.uxn.dev[0x2d] = 0x00; // addr 0x0200
  m.uxn.dev[0x28] = 0;
  m.uxn.dev[0x29] = 0; // x=0
  m.uxn.dev[0x2a] = 0;
  m.uxn.dev[0x2b] = 0; // y=0
  m.screen.deo(0x0f, 0x01); // 1bpp bg blend 1 (color 1 where set)
  assert.equal(m.screen.bg[0], 1);
  assert.equal(m.screen.bg[7], 1);
  // blend 0 is transparent for unset pixels only; color arg 0 keeps 0-pixels opaque(erase)
  // flip x: same sprite at x=8 flipped
  m.uxn.dev[0x28] = 0;
  m.uxn.dev[0x29] = 8;
  m.screen.deo(0x0f, 0x11); // flip x
  assert.equal(m.screen.bg[8], 1); // row still covers all
});

test("screen: 2bpp sprite with transparent blend 5", () => {
  const m = createMachine({ width: 16, height: 8 });
  // 2bpp: two planes; pixel value 3 everywhere
  m.uxn.ram[0x0200] = 0xff;
  m.uxn.ram[0x0208] = 0xff;
  m.uxn.dev[0x2c] = 0x02;
  m.uxn.dev[0x2d] = 0x00;
  m.uxn.dev[0x28] = 0;
  m.uxn.dev[0x29] = 0;
  m.uxn.dev[0x2a] = 0;
  m.uxn.dev[0x2b] = 0;
  m.screen.deo(0x0f, 0x83); // 2bpp blend 3 -> pixel3 maps to color?
  assert.equal(m.screen.bg[0], 2); // BLEND[0x33] = 2
  // blend 5: color-0 pixels transparent, others still blended
  m.uxn.dev[0x2a] = 0;
  m.uxn.dev[0x2b] = 0; // reset y
  m.screen.deo(0x0f, 0x85); // 2bpp blend 5
  assert.equal(m.screen.bg[0], 3); // BLEND[0x35] = 3
});

test("screen: pixel mode auto bit 0 advances x (hline pattern)", () => {
  const m = createMachine({ width: 32, height: 8 });
  m.uxn.dev[0x26] = 0x01; // auto bit 0
  m.uxn.dev[0x28] = 0;
  m.uxn.dev[0x29] = 0; // x=0
  m.uxn.dev[0x2a] = 0;
  m.uxn.dev[0x2b] = 3; // y=3
  m.screen.deo(0x0e, 0x01); // plot color 1
  assert.equal(m.screen.bg[0 + 3 * 32], 1);
  assert.equal((m.uxn.dev[0x28] << 8) | m.uxn.dev[0x29], 1); // x advanced
  assert.equal((m.uxn.dev[0x2a] << 8) | m.uxn.dev[0x2b], 3); // y unchanged
});

test("system: wst/rst port view matches stock 79K (frozen at vector entry)", () => {
  const m = createMachine({});
  const ram = m.uxn.ram;
  // Push 3 bytes, read .System/wst (expect the entry depth 0, not 3),
  // store it at 0x9000; rewind the port view to 2 via DEO, read it back
  // (expect 2) and store at 0x9001; BRK. The live stack must be untouched
  // by both the pushes (BRK restores entry) and the rewind DEO.
  const bytes = [
    0x80,
    0x11,
    0x80,
    0x22,
    0x80,
    0x33, // 3x LIT push, live depth 3
    0x80,
    0x04,
    0x16, // LIT 0x04, DEI -> port view
    0xa0,
    0x90,
    0x00,
    0x15, // LIT2 0x9000, STA
    0x80,
    0x02,
    0x80,
    0x04,
    0x17, // LIT 0x02, LIT 0x04, DEO -> port view = 2
    0x80,
    0x04,
    0x16, // LIT 0x04, DEI -> 2
    0xa0,
    0x90,
    0x01,
    0x15, // LIT2 0x9001, STA
    0x00, // BRK
  ];
  ram.set(bytes, 0x0200);
  const res = m.uxn.evalVector(0x0200);
  assert.equal(res.ok, true, `vector faulted: ${JSON.stringify(res)}`);
  assert.equal(ram[0x9000], 0, "DEI during the vector reports the entry depth");
  assert.equal(
    ram[0x9001],
    2,
    "a rewind DEO is visible to a later DEI in the same vector",
  );
  assert.equal(
    m.uxn.wstPtr,
    0,
    "the live stack is unaffected by pushes at BRK and by the DEO",
  );
  assert.equal(
    m.uxn.wstPort,
    0,
    "BRK re-arms the port view to the restored pointer",
  );
});

test("system: expansion cpyl with 16-bit banks", () => {
  const m = createMachine({});
  const ram = m.uxn.ram;
  ram[0x3000] = 0xaa;
  ram[0x3001] = 0xbb;
  // record at 0x4000: cmd 01, length 2, srcBank 0, srcAddr 0x3000, dstBank 0, dstAddr 0x3002
  ram[0x4000] = 0x01;
  ram[0x4001] = 0x00;
  ram[0x4002] = 0x02;
  ram[0x4003] = 0x00;
  ram[0x4004] = 0x00;
  ram[0x4005] = 0x30;
  ram[0x4006] = 0x00;
  ram[0x4007] = 0x00;
  ram[0x4008] = 0x00;
  ram[0x4009] = 0x30;
  ram[0x400a] = 0x02;
  m.uxn.dev[0x02] = 0x40;
  m.uxn.dev[0x03] = 0x00;
  m.system.deo(0x03, 0x00);
  assert.equal(ram[0x3002], 0xaa);
  assert.equal(ram[0x3003], 0xbb);
  // fill across a bank boundary clamps
  ram[0x4100] = 0x00; // cmd fill
  ram[0x4101] = 0xff;
  ram[0x4102] = 0xff; // length 65535
  ram[0x4103] = 0x00;
  ram[0x4104] = 0x01; // bank 1
  ram[0x4105] = 0xff;
  ram[0x4106] = 0xfe; // addr 0xfffe
  ram[0x4107] = 0x55; // value
  m.uxn.dev[0x02] = 0x41;
  m.uxn.dev[0x03] = 0x00;
  m.system.deo(0x03, 0x00);
  assert.equal(ram[0x10000 + 0xfffe], 0x55);
  assert.equal(ram[0x10000 + 0xffff], 0x55);
  assert.equal(ram[0x20000], 0); // did not cross into bank 2
});

test("screen: auto byte draws a column of sprites", () => {
  const m = createMachine({ width: 32, height: 64 });
  m.uxn.ram[0x0200] = 0x18; // some pattern
  m.uxn.dev[0x26] = 0x21; // count 2 (3 sprites), bit0: advance down
  m.uxn.dev[0x2c] = 0x02;
  m.uxn.dev[0x2d] = 0x00;
  m.uxn.dev[0x28] = 0;
  m.uxn.dev[0x29] = 0;
  m.uxn.dev[0x2a] = 0;
  m.uxn.dev[0x2b] = 0;
  m.screen.deo(0x0f, 0x01);
  // three sprites at y=0,8,16 (bit 0 walks down); x stays 0 during the run
  assert.equal(m.screen.bg[3], 1); // bit 4 of 0x18 -> color 1
  assert.equal(m.screen.bg[3 + 8 * 32], 1);
  assert.equal(m.screen.bg[3 + 16 * 32], 1);
  assert.equal((m.uxn.dev[0x28] << 8) | m.uxn.dev[0x29], 8); // x stepped after the run
});

test("screen: cell grid hashes glyphs", () => {
  const m = createMachine({ width: 16, height: 8 });
  // cell (0,0): all color 1; cell (1,0): blank
  for (let i = 0; i < 8; i++)
    for (let j = 0; j < 8; j++) m.screen.bg[i + j * 16] = 1;
  const glyph = fnv1a64(new Array(64).fill(1));
  const grid = m.screen.dumpCellGrid(new Map([[glyph, "X"]]));
  assert.equal(grid.length, 1);
  assert.equal(grid[0], "X ");
});

test("screen: PNG export is a valid 4-color indexed PNG", () => {
  const m = createMachine({ width: 8, height: 8 });
  m.screen.bg.fill(2);
  const png = m.screen.toPngBuffer("monochrome");
  assert.deepEqual(
    [...png.subarray(0, 8)],
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  );
  assert.equal(png.readUInt32BE(8), 13); // IHDR length
  assert.equal(png.toString("ascii", 12, 16), "IHDR");
});

test("screen: PPM export is a valid binary netpbm P6 raster", () => {
  const m = createMachine({ width: 8, height: 8 });
  m.screen.bg.fill(2);
  const ppm = m.screen.toPpmBuffer("monochrome");
  assert.equal(ppm.subarray(0, 11).toString("ascii"), "P6\n8 8\n255\n");
  assert.equal(ppm.length, 11 + 8 * 8 * 3);
  // Color 2 maps to black in monochrome mode
  assert.deepEqual([...ppm.subarray(11, 14)], [0, 0, 0]);
  // themeHex overrides the palette: with bg color 2, "123456789abc" renders #7799bb
  const themed = m.screen.toPpmBuffer("theme", "123456789abc");
  assert.deepEqual([...themed.subarray(11, 14)], [0x77, 0x99, 0xbb]);
  // Device palette is the default: color 2 is 0x7f gray
  const def = m.screen.toPpmBuffer("theme");
  assert.deepEqual([...def.subarray(11, 14)], [0x7f, 0x7f, 0x7f]);
});

test("screen: lockSize refuses ROM resize writes", () => {
  const m = createMachine({ width: 320, height: 240, lockSize: true });
  m.uxn.dev[0x22] = 0x01;
  m.uxn.dev[0x23] = 0x00; // request 256
  m.screen.deo(0x03, 0x00);
  assert.equal(m.screen.width, 320);
  const open = createMachine({ width: 320, height: 240, lockSize: false });
  open.uxn.dev[0x22] = 0x01;
  open.uxn.dev[0x23] = 0x00;
  open.screen.deo(0x03, 0x00);
  assert.equal(open.screen.width, 256);
});

test("controller: key byte is cleared after the vector", () => {
  const m = createMachine({});
  let seen = -1;
  // vector: LIT 0x83, DEI (key), LIT 0x20, STZ, BRK
  m.uxn.ram[0x0200] = 0x80;
  m.uxn.ram[0x0201] = 0x83;
  m.uxn.ram[0x0202] = 0x16;
  m.uxn.ram[0x0203] = 0x80;
  m.uxn.ram[0x0204] = 0x20;
  m.uxn.ram[0x0205] = 0x11;
  m.uxn.ram[0x0206] = 0x00;
  m.uxn.dev[0x80] = 0x02;
  m.uxn.dev[0x81] = 0x00; // vector 0x0200
  m.controller.pressKey("a");
  assert.equal(m.uxn.ram[0x20], "a".charCodeAt(0));
  assert.equal(m.uxn.dev[0x83], 0); // cleared after the vector
});

test("datetime: deterministic clock", () => {
  const m = createMachine({ fixedTimestamp: Date.UTC(2026, 10, 28, 4, 30, 0) });
  assert.equal(m.datetime.dei(0x00), 0x07); // 2026 >> 8
  assert.equal(m.datetime.dei(0x01), 0xea); // 2026 & 0xff
  assert.equal(m.datetime.dei(0x02), 10); // month 0-based
  assert.equal(m.datetime.dei(0x03), 28);
});

test("file: sandbox rejects path traversal", () => {
  const m = createMachine({ workDir: SANDBOX_DIR });
  fs.mkdirSync(SANDBOX_DIR, { recursive: true });
  // write ../escape via name port
  const name = "../escape.txt";
  const bytes = Buffer.from(name + "\0");
  m.uxn.ram.set(bytes, 0x0300);
  m.uxn.dev[0xa8] = 0x03;
  m.uxn.dev[0xa9] = 0x00;
  m.file1.deo(0x09, 0x00); // open
  m.uxn.dev[0xab] = 0x00;
  m.uxn.dev[0xac] = 0x05;
  m.uxn.dev[0xae] = 0x03;
  m.uxn.dev[0xaf] = 0x10; // write buffer 0x0310
  m.uxn.ram[0x0310] = 0x78; // 'x'
  m.file1.deo(0x0f, 0x78);
  const success = (m.uxn.dev[0xa2] << 8) | m.uxn.dev[0xa3];
  assert.equal(success, 0);
  assert.ok(!fs.existsSync(path.join(SANDBOX_ROOT, "escape.txt")));
});

test("file: write and read back within the sandbox", () => {
  const m = createMachine({ workDir: SANDBOX_DIR });
  fs.mkdirSync(SANDBOX_DIR, { recursive: true });
  // name = note.txt
  m.uxn.ram.set(Buffer.from("note.txt\0"), 0x0300);
  m.uxn.dev[0xa8] = 0x03;
  m.uxn.dev[0xa9] = 0x00;
  m.file1.deo(0x09, 0);
  m.uxn.dev[0xaa] = 0x00;
  m.uxn.dev[0xab] = 0x02;
  m.file1.deo(0x0b, 0x02);
  m.uxn.ram[0x0310] = 0x68;
  m.uxn.ram[0x0311] = 0x69; // "hi"
  m.uxn.dev[0xae] = 0x03;
  m.uxn.dev[0xaf] = 0x10;
  m.file1.deo(0x0f, 0);
  let success = (m.uxn.dev[0xa2] << 8) | m.uxn.dev[0xa3];
  assert.equal(success, 2);
  // read back via File2
  m.uxn.ram.set(Buffer.from("note.txt\0"), 0x0320);
  m.uxn.dev[0xb8] = 0x03;
  m.uxn.dev[0xb9] = 0x20;
  m.file2.deo(0x09, 0);
  m.uxn.dev[0xba] = 0x00;
  m.uxn.dev[0xbb] = 0x08;
  m.file2.deo(0x0b, 0x08);
  m.uxn.dev[0xbc] = 0x03;
  m.uxn.dev[0xbd] = 0x30;
  m.file2.deo(0x0d, 0);
  success = (m.uxn.dev[0xb2] << 8) | m.uxn.dev[0xb3];
  assert.equal(success, 2);
  assert.equal(m.uxn.ram[0x0330], 0x68);
  assert.equal(m.uxn.ram[0x0331], 0x69);
  fs.rmSync(SANDBOX_DIR, { recursive: true, force: true });
});

test("file: stat writes exactly the requested length", () => {
  const m = createMachine({ workDir: SANDBOX_DIR });
  fs.mkdirSync(SANDBOX_DIR, { recursive: true });
  fs.writeFileSync(path.join(SANDBOX_DIR, "note.txt"), "hi");
  m.uxn.ram.set(Buffer.from("note.txt\0"), 0x0300);
  m.uxn.dev[0xa8] = 0x03;
  m.uxn.dev[0xa9] = 0x00;
  m.file1.deo(0x09, 0); // open
  m.uxn.dev[0xaa] = 0x00;
  m.uxn.dev[0xab] = 0x01; // length* = 1
  m.file1.deo(0x0b, 0x01);
  m.uxn.dev[0xa4] = 0x03;
  m.uxn.dev[0xa5] = 0x40; // stat* = 0x0340
  m.uxn.ram[0x0340] = 0x00;
  m.uxn.ram[0x0341] = 0xee; // guard byte
  m.file1.deo(0x05, 0); // stat
  const success = (m.uxn.dev[0xa2] << 8) | m.uxn.dev[0xa3];
  assert.equal(success, 1);
  assert.equal(m.uxn.ram[0x0340], 0x32); // '2' of the hex size "2"
  assert.equal(m.uxn.ram[0x0341], 0xee); // length respected, guard intact
  fs.rmSync(SANDBOX_DIR, { recursive: true, force: true });
});

test("file: sequential writes stream instead of truncating", () => {
  const m = createMachine({ workDir: SANDBOX_DIR });
  fs.mkdirSync(SANDBOX_DIR, { recursive: true });
  const target = path.join(SANDBOX_DIR, "stream.bin");
  m.uxn.ram.set(Buffer.from("stream.bin\0"), 0x0300);
  m.uxn.dev[0xa8] = 0x03;
  m.uxn.dev[0xa9] = 0x00;
  m.uxn.dev[0xaa] = 0x00;
  m.uxn.dev[0xab] = 0x01;
  m.file1.deo(0x0b, 0x01);
  m.uxn.dev[0xae] = 0x03;
  m.uxn.dev[0xaf] = 0x10;
  m.file1.deo(0x09, 0); // open
  m.uxn.ram[0x0310] = 0x61; // 'a'
  m.file1.deo(0x0f, 0);
  m.uxn.ram[0x0310] = 0x62; // 'b'
  m.file1.deo(0x0f, 0);
  assert.equal(fs.readFileSync(target, "utf8"), "ab");
  // reopening the name truncates on the next write
  m.file1.deo(0x09, 0);
  m.uxn.ram[0x0310] = 0x63; // 'c'
  m.file1.deo(0x0f, 0);
  assert.equal(fs.readFileSync(target, "utf8"), "c");
  // reopening with the append flag set keeps existing content
  m.file1.deo(0x09, 0);
  m.uxn.dev[0xa7] = 0x01;
  m.uxn.ram[0x0310] = 0x64; // 'd'
  m.file1.deo(0x0f, 0);
  assert.equal(fs.readFileSync(target, "utf8"), "cd");
  fs.rmSync(SANDBOX_DIR, { recursive: true, force: true });
});

test("agent: plan/assert/done TAP flow", () => {
  const m = createMachine({});
  assert.ok(m.agent);
  // plan 2
  m.uxn.dev[0xd0] = 0x00;
  m.uxn.dev[0xd1] = 0x02;
  m.agent.deo(0x01, 0x02);
  // assert true
  m.agent.deo(0x02, 0x01);
  // assert false
  m.agent.deo(0x02, 0x00);
  // done
  m.agent.deo(0x0f, 0x01);
  assert.equal(m.agent.passed, 1);
  assert.equal(m.agent.failed, 1);
  assert.equal(m.uxn.exitRequest, 0x01); // halt with failure
  const types = m.agent.events.map((e) => e.type);
  assert.deepEqual(types, ["plan", "ok", "not-ok", "done"]);
});

test("agent: stack mark/check detects leaks", () => {
  const m = createMachine({});
  assert.ok(m.agent);
  m.agent.deo(0x01, 0x01); // plan 1
  // simulate: mark with wst=2 rst=1
  m.uxn.wstPtr = 2;
  m.uxn.rstPtr = 1;
  m.agent.deo(0x03, 0x00); // mark
  // leak: wst grew by 3 (expected delta 0)
  m.uxn.wstPtr = 5;
  m.agent.deo(0x04, 0x00); // check, delta 0
  assert.equal(m.agent.failed, 1);
  assert.equal(
    /** @type {{type: string}} */ (m.agent.events.at(-1)).type,
    "stack-leak",
  );
});

test("agent: probe port identifies the device", () => {
  const m = createMachine({});
  assert.equal(m.uxn.dei(0xd1), 0xd0);
});

test("file: vector fires after a completed read", () => {
  const m = createMachine({ workDir: SANDBOX_DIR });
  fs.mkdirSync(SANDBOX_DIR, { recursive: true });
  fs.writeFileSync(path.join(SANDBOX_DIR, "note.txt"), "hi");
  // File/vector* at 0x0200: prints 'A' (0x41) to Console/write when fired
  m.uxn.ram.set([0x80, 0x41, 0x80, 0x18, 0x17, 0x00], 0x0200);
  m.uxn.dev[0xa0] = 0x02;
  m.uxn.dev[0xa1] = 0x00;
  // open note.txt
  m.uxn.ram.set(Buffer.from("note.txt\0"), 0x0300);
  m.uxn.dev[0xa8] = 0x03;
  m.uxn.dev[0xa9] = 0x00;
  m.file1.deo(0x09, 0);
  // read 2 bytes into 0x0310
  m.uxn.dev[0xaa] = 0x00;
  m.uxn.dev[0xab] = 0x02;
  m.file1.deo(0x0b, 0x02); // length*
  m.uxn.dev[0xac] = 0x03;
  m.uxn.dev[0xad] = 0x10;
  m.file1.deo(0x0d, 0);
  const success = (m.uxn.dev[0xa2] << 8) | m.uxn.dev[0xa3];
  assert.equal(success, 2);
  // the vector ran exactly once, writing 'A' to stdout
  assert.deepEqual(m.console.stdout, [0x41]);
  fs.rmSync(SANDBOX_DIR, { recursive: true, force: true });
});

test("sendInput honors a per-byte cycle budget", () => {
  const m = createMachine({});
  // Console vector at 0x0200: an intentional infinite loop (JMP $0)
  m.uxn.ram.set([0x0c, 0x00, 0x00], 0x0200); // !0200
  m.uxn.dev[0x10] = 0x02;
  m.uxn.dev[0x11] = 0x00;
  m.console.sendInput("x", 0x01, 5_000);
  // the default budget is 16M; a tight budget surfaces via cycleCount
  assert.ok(m.uxn.cycleCount <= 5_000 + 8);
  const m2 = createMachine({});
  m2.uxn.ram.set([0x00], 0x0200); // BRK
  m2.uxn.dev[0x10] = 0x02;
  m2.uxn.dev[0x11] = 0x00;
  const res = m2.console.sendInput("x", 0x01);
  assert.equal(res.cycleCount, 1);
});
