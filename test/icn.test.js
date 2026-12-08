// SPDX-License-Identifier: EUPL-1.2
// @ts-check
/**
 * ICN/CHR sprite encode/decode: byte layout must mirror the VM's
 * sprite blender (src/screen.js blit): 1bpp = 8 row bytes, bit 7
 * leftmost; 2bpp = plane-separated halves (bytes 0-7 low plane, 8-15
 * high plane).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { encodeIcn, decodeIcn } from "../src/icn.js";

test("icn: 1bpp single tile, bit 7 is leftmost", () => {
  const r = encodeIcn([
    "########",
    "#.......",
    ".#......",
    "..#.....",
    "...#....",
    "....#...",
    ".....#..",
    "......#.",
  ]);
  assert.equal(r.ok, true);
  assert.deepEqual(
    r.tiles[0].bytes,
    [0xff, 0x80, 0x40, 0x20, 0x10, 0x08, 0x04, 0x02],
  );
});

test("icn: 1bpp digits accepted, round-trips", () => {
  const grid = [
    "10101010",
    "01010101",
    "10101010",
    "01010101",
    "10101010",
    "01010101",
    "10101010",
    "01010101",
  ];
  const r = encodeIcn(grid, { bpp: 1 });
  assert.equal(r.ok, true);
  assert.deepEqual(
    r.tiles[0].bytes,
    [0xaa, 0x55, 0xaa, 0x55, 0xaa, 0x55, 0xaa, 0x55],
  );
  const d = decodeIcn(new Uint8Array(r.tiles[0].bytes), { bpp: 1 });
  assert.equal(d.ok, true);
  assert.deepEqual(
    d.grids,
    grid.map((row) => row.replaceAll("1", "#").replaceAll("0", ".")),
  );
});

test("icn: 2bpp planes are separated halves (blit contract)", () => {
  const r = encodeIcn(
    [
      "........",
      "--------",
      "++++++++",
      "########",
      "........",
      "........",
      "........",
      "........",
    ],
    { bpp: 2 },
  );
  assert.equal(r.ok, true);
  const b = r.tiles[0].bytes;
  assert.equal(b.length, 16);
  // low plane (color bit 0): rows with - or #
  assert.deepEqual(
    b.slice(0, 8),
    [0x00, 0xff, 0x00, 0xff, 0x00, 0x00, 0x00, 0x00],
  );
  // high plane (color bit 1): rows with + or #
  assert.deepEqual(
    b.slice(8, 16),
    [0x00, 0x00, 0xff, 0xff, 0x00, 0x00, 0x00, 0x00],
  );
  const d = decodeIcn(r.hex, { bpp: 2 });
  assert.equal(d.ok, true);
  assert.deepEqual(d.grids, [
    "........",
    "--------",
    "++++++++",
    "########",
    "........",
    "........",
    "........",
    "........",
  ]);
});

test("icn: wide sprites split into row-major tiles", () => {
  const r = encodeIcn([
    "########........",
    "########........",
    "########........",
    "########........",
    "########........",
    "########........",
    "########........",
    "########........",
  ]);
  assert.equal(r.ok, true);
  assert.equal(r.columns, 2);
  assert.equal(r.rows, 1);
  assert.deepEqual(r.tiles[0].bytes, new Array(8).fill(0xff));
  assert.deepEqual(r.tiles[1].bytes, new Array(8).fill(0x00));
});

test("icn: tall grids pack into tile rows", () => {
  const row = "########";
  const r = encodeIcn([
    row,
    row,
    row,
    row,
    row,
    row,
    row,
    row,
    row,
    row,
    row,
    row,
    row,
    row,
    row,
    row,
  ]);
  assert.equal(r.ok, true);
  assert.equal(r.columns, 1);
  assert.equal(r.rows, 2);
  assert.equal(r.tiles.length, 2);
});

test("icn: rejects ragged rows, bad width, unknown chars", () => {
  const ragged = encodeIcn(["########", "##"]);
  assert.equal(ragged.ok, false);
  assert.match(ragged.errors[0].message, /row 1/);

  const badWidth = encodeIcn(["#######"]);
  assert.equal(badWidth.ok, false);
  assert.match(badWidth.errors[0].message, /multiple of 8/);

  const badChar = encodeIcn(["###x####"]);
  assert.equal(badChar.ok, false);
  assert.match(badChar.errors[0].message, /unknown pixel char/);
});

test("icn: decode validates byte counts and hex hygiene", () => {
  const odd = decodeIcn("abc", { bpp: 1 });
  assert.equal(odd.ok, false);
  assert.match(odd.errors[0].message, /odd hex/);

  const frac = decodeIcn("aabbcc", { bpp: 1 });
  assert.equal(frac.ok, false);
  assert.match(frac.errors[0].message, /multiple of 8/);

  // separators and 0x prefixes tolerated
  const r = decodeIcn("0xaa 0x55, 0xaa 0x55: 0xaa 0x55 0xaa 0x55", {
    bpp: 1,
  });
  assert.equal(r.ok, true);
  assert.match(r.grids[0], /#\.#/);
});

test("icn: decode 2bpp from raw byte array", () => {
  const bytes = [
    ...new Array(8).fill(0xff), // low plane full
    ...new Array(8).fill(0x00), // high plane empty -> color 1 everywhere
  ];
  const d = decodeIcn(new Uint8Array(bytes), { bpp: 2 });
  assert.equal(d.ok, true);
  for (const row of d.grids) assert.equal(row, "--------");
});
