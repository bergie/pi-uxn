// SPDX-License-Identifier: EUPL-1.2
// @ts-check
/**
 * Memory-map analysis: layout collection from the assembler, zero-page
 * cells and free ranges, RAM/ROM collision detection (the silent-growth
 * bug class), reservation overlaps, device-page collisions, and the
 * .farlabel truncation warnings.
 */
import test from "node:test";
import assert from "node:assert/strict";
import * as path from "node:path";
import * as url from "node:url";
import { assemble } from "../src/assembler.js";
import { analyzeLayout, formatMemMap } from "../src/memmap.js";

const here = path.dirname(url.fileURLToPath(import.meta.url));
const fixtures = (/** @type {string} */ name) =>
  path.join(here, "fixtures", name);

/**
 * @param {Array<Record<string, any>>} entries
 * @returns {import("../src/memmap.js").LayoutEntry[]}
 */
const mkLayout = (entries) => /** @type {any} */ (entries);

test("memmap: synthetic layout — zp cells, sizes, free ranges", () => {
  const m = analyzeLayout(
    mkLayout([
      { kind: "label", name: "System", addr: 0x00, file: "a.tal", line: 1 },
      {
        kind: "label",
        name: "System/state",
        addr: 0x0f,
        file: "a.tal",
        line: 1,
      },
      {
        kind: "pad",
        token: "$1",
        from: 0x0f,
        to: 0x10,
        file: "a.tal",
        line: 1,
        len: 0,
      },
      {
        kind: "pad",
        token: "|0100",
        from: 0x10,
        to: 0x0100,
        file: "a.tal",
        line: 2,
        len: 0,
      },
      { kind: "label", name: "on-reset", addr: 0x0100, file: "a.tal", line: 3 },
      {
        kind: "pad",
        token: "|8000",
        from: 0x0110,
        to: 0x8000,
        file: "a.tal",
        line: 4,
        len: 0x10,
      },
      { kind: "label", name: "arena", addr: 0x8000, file: "a.tal", line: 5 },
      {
        kind: "pad",
        token: "$100",
        from: 0x8000,
        to: 0x8100,
        file: "a.tal",
        line: 5,
        len: 0x10,
      },
    ]),
    { romBytes: 0x10 },
  );
  assert.deepEqual(
    m.cells.map((c) => [c.name, c.addr, c.size]),
    [
      ["System", 0x00, 0x0f],
      ["System/state", 0x0f, 0x01],
    ],
  );
  assert.deepEqual(m.free, [{ from: 0x10, to: 0xd0 }]);
  assert.equal(m.zpFree, 0xc0);
  assert.equal(m.reservations.length, 1);
  assert.equal(m.reservations[0].addr, 0x8000);
  assert.equal(m.reservations[0].end, 0x8100);
  assert.deepEqual(m.footprint, {
    romBytes: 0x10,
    end: 0x0110,
    of: 0xff00,
    free: 0xff00 - 0x10,
  });
  assert.equal(m.findings.length, 0);
});

test("memmap: a region declared inside written ROM is a collision", () => {
  const m = analyzeLayout(
    mkLayout([
      {
        kind: "pad",
        token: "|0100",
        from: 0x00,
        to: 0x0100,
        file: "a.tal",
        line: 1,
        len: 0,
      },
      { kind: "label", name: "on-reset", addr: 0x0100, file: "a.tal", line: 2 },
      // code/data grew through 0x0150; then a RAM region is declared at
      // 0x0120 — the pad rewinds into written ROM
      {
        kind: "pad",
        token: "|0120",
        from: 0x0150,
        to: 0x0120,
        file: "a.tal",
        line: 3,
        len: 0x50,
      },
      { kind: "label", name: "buffer", addr: 0x0120, file: "a.tal", line: 4 },
      {
        kind: "pad",
        token: "$40",
        from: 0x0120,
        to: 0x0160,
        file: "a.tal",
        line: 4,
        len: 0x50,
      },
    ]),
    { romBytes: 0x50 },
  );
  const collision = m.findings.find((f) => f.rule === "RAM_ROM_COLLISION");
  assert.ok(collision, "expected RAM_ROM_COLLISION");
  assert.match(collision.message, /0x0120/);
  assert.match(collision.message, /grows through it/);
});

test("memmap: overlapping reservations are flagged", () => {
  const m = analyzeLayout(
    mkLayout([
      {
        kind: "pad",
        token: "|0100",
        from: 0x00,
        to: 0x0100,
        file: "a.tal",
        line: 1,
        len: 0,
      },
      {
        kind: "pad",
        token: "|8000",
        from: 0x10,
        to: 0x8000,
        file: "a.tal",
        line: 2,
        len: 0x10,
      },
      { kind: "label", name: "arena", addr: 0x8000, file: "a.tal", line: 2 },
      {
        kind: "pad",
        token: "$100",
        from: 0x8000,
        to: 0x8100,
        file: "a.tal",
        line: 2,
        len: 0x10,
      },
      {
        kind: "pad",
        token: "|8080",
        from: 0x8100,
        to: 0x8080,
        file: "b.tal",
        line: 3,
        len: 0x10,
      },
      { kind: "label", name: "scratch", addr: 0x8080, file: "b.tal", line: 3 },
      {
        kind: "pad",
        token: "$10",
        from: 0x8080,
        to: 0x8090,
        file: "b.tal",
        line: 3,
        len: 0x10,
      },
    ]),
    { romBytes: 0x10 },
  );
  const overlap = m.findings.find((f) => f.rule === "RESERVATION_OVERLAP");
  assert.ok(overlap, "expected RESERVATION_OVERLAP");
  assert.match(overlap.message, /0x8080/);
});

test("memmap: a forward code region inside the image is not flagged", () => {
  // a library included at |2000 in a ROM small enough to end below it:
  // no rewinding involved, no collision
  const m = analyzeLayout(
    mkLayout([
      {
        kind: "pad",
        token: "|0100",
        from: 0x00,
        to: 0x0100,
        file: "a.tal",
        line: 1,
        len: 0,
      },
      { kind: "label", name: "on-reset", addr: 0x0100, file: "a.tal", line: 2 },
      {
        kind: "pad",
        token: "|2000",
        from: 0x10,
        to: 0x2000,
        file: "lib.tal",
        line: 3,
        len: 0x10,
      },
      {
        kind: "label",
        name: "lib/routine",
        addr: 0x2000,
        file: "lib.tal",
        line: 4,
      },
    ]),
    { romBytes: 0x10 },
  );
  assert.ok(m.reservations.some((r) => r.addr === 0x2000));
  assert.equal(m.findings.length, 0);
});

test("memmap: zero-page cell in the device pages is flagged", () => {
  const m = analyzeLayout(
    mkLayout([
      { kind: "label", name: "ok", addr: 0x30, file: "a.tal", line: 1 },
      {
        kind: "pad",
        token: "$2",
        from: 0x30,
        to: 0x32,
        file: "a.tal",
        line: 1,
        len: 0,
      },
      { kind: "label", name: "late", addr: 0xd8, file: "a.tal", line: 2 },
      {
        kind: "pad",
        token: "$4",
        from: 0xd8,
        to: 0xdc,
        file: "a.tal",
        line: 2,
        len: 0,
      },
      {
        kind: "pad",
        token: "|0100",
        from: 0xdc,
        to: 0x0100,
        file: "a.tal",
        line: 3,
        len: 0,
      },
    ]),
    { romBytes: 1 },
  );
  const hit = m.findings.find((f) => f.rule === "ZP_DEVICE_PAGE");
  assert.ok(hit, "expected ZP_DEVICE_PAGE");
  assert.match(hit.message, /late/);
  assert.equal(hit.severity, "warn");
});

test("memmap: the collide fixture assembles and trips all three findings", async () => {
  const asm = await assemble(fixtures("layout-collide.tal"));
  assert.equal(asm.ok, true);
  const m = analyzeLayout(/** @type {any} */ (asm).layout, {
    romBytes: /** @type {any} */ (asm).romBytes,
  });
  assert.ok(m.findings.some((f) => f.rule === "RAM_ROM_COLLISION"));
  assert.ok(m.findings.some((f) => f.rule === "ZP_DEVICE_PAGE"));
  // device layout cells appear in the map with correct addresses
  const state = m.cells.find((c) => c.name === "System/state");
  assert.ok(state);
  assert.equal(state.addr, 0x0f);
  assert.equal(state.size, 1);
  const late = m.cells.find((c) => c.name === "late");
  assert.ok(late);
  assert.equal(late.addr, 0xd8);
  assert.equal(late.size, 4);
  const buf = m.reservations.find((r) => r.addr === 0x0110);
  assert.ok(buf);
  assert.equal(buf.end, 0x0150);
  const text = formatMemMap(m);
  assert.match(text, /layout findings:/);
  assert.match(text, /rom: 25 bytes/);
});

test("memmap: .farlabel truncation surfaces as an assemble warning", async () => {
  const asm = await assemble(fixtures("layout-collide.tal"));
  assert.equal(asm.ok, true);
  const warnings = /** @type {any} */ (asm).warnings ?? [];
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /\.farflag references 0x0200/);
  assert.match(warnings[0], /use ;farflag/);
});
