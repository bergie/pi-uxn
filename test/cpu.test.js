// SPDX-License-Identifier: EUPL-1.2
// @ts-check
/**
 * Opcode and stack edge-case suite for the Uxn CPU core. Test programs
 * are hand-assembled into RAM; results are stored to zero page and read
 * back after the run.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { Uxn, stackHex } from "../src/cpu.js";

const SLOT = 0x00f0; // zero-page result slot

/**
 * Byte-builder helpers.
 * @param {number[]} bytes
 * @param {number} byte - push one literal byte
 */
function lit(bytes, byte) {
  bytes.push(0x80, byte & 0xff);
}
/** @param {number[]} bytes @param {number} short - push one literal short */
function lit2(bytes, short) {
  bytes.push(0xa0, (short >> 8) & 0xff, short & 0xff);
}
/** @param {number[]} bytes - store the 16-bit result at SLOT */
function store16(bytes) {
  lit2(bytes, SLOT);
  bytes.push(0x35); // STA2 (val* addr* -- )
}
/** @param {number[]} bytes - store the 8-bit result at SLOT */
function store8(bytes) {
  lit(bytes, SLOT);
  bytes.push(0x11); // STZ ( val^ addr^ -- )
}

/**
 * Run a hand-assembled program.
 * @param {number[]} bytes
 * @param {number} [maxCycles]
 */
function run(bytes, maxCycles = 100000) {
  const uxn = new Uxn();
  uxn.ram.set(bytes, 0x0100);
  const result = uxn.evalVector(0x0100, maxCycles);
  return { uxn, result };
}

/** @param {Uint8Array} ram @param {number} slot */
function read16(ram, slot) {
  return (ram[slot] << 8) | ram[slot + 1];
}

test("byte literal and ADD", () => {
  /** @type {number[]} */
  const bytes = [];
  lit(bytes, 0x10);
  lit(bytes, 0x20);
  bytes.push(0x18); // ADD
  store8(bytes);
  bytes.push(0x00);
  const { uxn, result } = run(bytes);
  assert.equal(result.ok, true);
  assert.equal(uxn.ram[SLOT], 0x30);
});

test("ADD2 with carry masking", () => {
  /** @type {number[]} */
  const bytes = [];
  lit2(bytes, 0x1234);
  lit2(bytes, 0xffff);
  bytes.push(0x38); // ADD2
  store16(bytes);
  bytes.push(0x00);
  const { uxn, result } = run(bytes);
  assert.equal(result.ok, true);
  assert.equal(read16(uxn.ram, SLOT), 0x1233);
});

test("SUB wraps below zero", () => {
  /** @type {number[]} */
  const bytes = [];
  lit(bytes, 0x01);
  lit(bytes, 0x02);
  bytes.push(0x19); // SUB: 1-2
  store8(bytes);
  bytes.push(0x00);
  const { uxn } = run(bytes);
  assert.equal(uxn.ram[SLOT], 0xff);
});

test("MUL2 keeps low 16 bits", () => {
  /** @type {number[]} */
  const bytes = [];
  lit2(bytes, 0x1234);
  lit2(bytes, 0x5678);
  bytes.push(0x3a); // MUL2
  store16(bytes);
  bytes.push(0x00);
  const { uxn } = run(bytes);
  assert.equal(read16(uxn.ram, SLOT), (0x1234 * 0x5678) & 0xffff);
});

test("DIV by zero yields zero", () => {
  /** @type {number[]} */
  const bytes = [];
  lit(bytes, 0x07);
  lit(bytes, 0x00);
  bytes.push(0x1b); // DIV
  store8(bytes);
  bytes.push(0x00);
  const { uxn } = run(bytes);
  assert.equal(uxn.ram[SLOT], 0x00);
});

test("DIV truncates", () => {
  /** @type {number[]} */
  const bytes = [];
  lit(bytes, 0x07);
  lit(bytes, 0x02);
  bytes.push(0x1b);
  store8(bytes);
  bytes.push(0x00);
  const { uxn } = run(bytes);
  assert.equal(uxn.ram[SLOT], 0x03);
});

test("AND ORA EOR", () => {
  const build = (
    /** @type {number} */ a,
    /** @type {number} */ b,
    /** @type {number} */ op,
  ) => {
    /** @type {number[]} */
    const bytes = [];
    lit(bytes, a);
    lit(bytes, b);
    bytes.push(op);
    store8(bytes);
    bytes.push(0x00);
    return run(bytes).uxn.ram[SLOT];
  };
  assert.equal(build(0x0f, 0x03, 0x1c), 0x03); // AND
  assert.equal(build(0x0f, 0x30, 0x1d), 0x3f); // ORA
  assert.equal(build(0x0f, 0x03, 0x1e), 0x0c); // EOR
});

test("SFT2 shifts right then left within width", () => {
  /** @type {number[]} */
  const bytes = [];
  lit2(bytes, 0x00ff);
  lit(bytes, 0x14); // shift: >>4 then <<1
  bytes.push(0x3f); // SFT2
  store16(bytes);
  bytes.push(0x00);
  const { uxn } = run(bytes);
  assert.equal(read16(uxn.ram, SLOT), 0x001e);
});

test("keep mode leaves operands in place", () => {
  /** @type {number[]} */
  const bytes = [];
  lit(bytes, 0x01);
  lit(bytes, 0x02);
  bytes.push(0x98); // ADDk -> stack [1, 2, 3]
  // store all three bytes (top first)
  store8(bytes); // stores 3
  lit(bytes, SLOT - 1);
  bytes.push(0x11); // store next (2)
  lit(bytes, SLOT - 2);
  bytes.push(0x11); // store next (1)
  bytes.push(0x00);
  const { uxn, result } = run(bytes);
  assert.equal(result.ok, true);
  assert.equal(uxn.ram[SLOT], 0x03);
  assert.equal(uxn.ram[SLOT - 1], 0x02);
  assert.equal(uxn.ram[SLOT - 2], 0x01);
});

test("SWP swaps top two", () => {
  /** @type {number[]} */
  const bytes = [];
  lit(bytes, 0x01);
  lit(bytes, 0x02);
  bytes.push(0x04); // SWP -> [2, 1]
  store16(bytes);
  bytes.push(0x00); // stores 0x0201
  const { uxn } = run(bytes);
  assert.equal(read16(uxn.ram, SLOT), 0x0201);
});

test("ROT: third from top moves to top", () => {
  /** @type {number[]} */
  const bytes = [];
  lit(bytes, 0x01);
  lit(bytes, 0x02);
  lit(bytes, 0x03);
  bytes.push(0x05); // ROT -> [2, 3, 1] top pair 0x0301
  store16(bytes);
  bytes.push(0x00);
  const { uxn } = run(bytes);
  assert.equal(read16(uxn.ram, SLOT), 0x0301);
});

test("NIP keeps the top", () => {
  /** @type {number[]} */
  const bytes = [];
  lit(bytes, 0x01);
  lit(bytes, 0x02);
  bytes.push(0x03); // NIP -> [2]
  store8(bytes);
  bytes.push(0x00);
  const { uxn } = run(bytes);
  assert.equal(uxn.ram[SLOT], 0x02);
});

test("OVR keeps the second", () => {
  /** @type {number[]} */
  const bytes = [];
  lit(bytes, 0x01);
  lit(bytes, 0x02);
  bytes.push(0x07); // OVR -> [1, 2, 1]
  store16(bytes);
  bytes.push(0x00); // top pair = 0x0201
  const { uxn } = run(bytes);
  assert.equal(read16(uxn.ram, SLOT), 0x0201);
});

test("EQU/NEQ/GTH/LTH compare below vs top", () => {
  const build = (
    /** @type {number} */ a,
    /** @type {number} */ b,
    /** @type {number} */ op,
  ) => {
    /** @type {number[]} */
    const bytes = [];
    lit(bytes, a);
    lit(bytes, b);
    bytes.push(op);
    store8(bytes);
    bytes.push(0x00);
    return run(bytes).uxn.ram[SLOT];
  };
  assert.equal(build(0x05, 0x05, 0x08), 0x01); // EQU
  assert.equal(build(0x05, 0x06, 0x09), 0x01); // NEQ
  assert.equal(build(0x05, 0x06, 0x0a), 0x00); // GTH: 5 > 6
  assert.equal(build(0x05, 0x06, 0x0b), 0x01); // LTH: 5 < 6
});

test("STH moves to return stack, STHr brings back", () => {
  /** @type {number[]} */
  const bytes = [];
  lit(bytes, 0x42);
  bytes.push(0x0f); // STH
  store8(bytes); // store top of WST (empty -> would underflow!)
  bytes.push(0x00);
  const bad = run(bytes);
  assert.equal(bad.result.ok, false); // the store underflows: value really moved

  /** @type {number[]} */
  const good = [];
  lit(good, 0x42);
  good.push(0x0f); // STH -> rst
  good.push(0x4f); // STHr -> back to wst
  store8(good);
  good.push(0x00);
  const { uxn, result } = run(good);
  assert.equal(result.ok, true);
  assert.equal(uxn.ram[SLOT], 0x42);
});

test("JSR2/JMP2r call and return", () => {
  /** @type {number[]} */
  const bytes = [];
  lit(bytes, 0x07);
  lit2(bytes, 0x0120);
  bytes.push(0x2e); // JSR2
  store8(bytes); // store the returned value
  bytes.push(0x00); // BRK
  // pad 0x010e..0x011f
  while (bytes.length < 0x20) bytes.push(0x00);
  // subroutine at 0x0120
  lit(bytes, 0x01);
  bytes.push(0x18); // ADD
  bytes.push(0x6c); // JMP2r
  const { uxn, result } = run(bytes);
  assert.equal(result.ok, true);
  assert.equal(uxn.ram[SLOT], 0x08);
});

test("JCI falls through when zero, jumps when non-zero", () => {
  /** @type {number[]} */
  const bytes = [];
  lit(bytes, 0x00);
  bytes.push(0x20, 0x00, 0x05); // JCI: cond 0 -> fall through
  lit(bytes, 0x2a);
  lit(bytes, SLOT);
  bytes.push(0x11); // executed
  lit(bytes, 0x01);
  bytes.push(0x20, 0x00, 0x05); // JCI: cond 1 -> jump over the 0x2c store
  lit(bytes, 0x2c);
  lit(bytes, SLOT);
  bytes.push(0x11); // skipped
  lit(bytes, 0x2b);
  lit(bytes, SLOT);
  bytes.push(0x11); // jump target
  bytes.push(0x00);
  const { uxn, result } = run(bytes);
  assert.equal(result.ok, true);
  assert.equal(uxn.ram[SLOT], 0x2b);
});

test("JMI unconditional relative jump", () => {
  /** @type {number[]} */
  const bytes = [];
  bytes.push(0x40, 0x00, 0x05); // JMI +5
  lit(bytes, 0xaa);
  lit(bytes, SLOT);
  bytes.push(0x11); // skipped
  lit(bytes, 0xbb);
  lit(bytes, SLOT);
  bytes.push(0x11); // executed
  bytes.push(0x00);
  const { uxn } = run(bytes);
  assert.equal(uxn.ram[SLOT], 0xbb);
});

test("JSI relative call", () => {
  /** @type {number[]} */
  const bytes = [];
  bytes.push(0x60, 0x00, 0x04); // JSI to +4
  store8(bytes); // runs after return: stores result
  bytes.push(0x00);
  lit(bytes, 0x99);
  bytes.push(0x6c); // JMP2r at 0x010d
  const { uxn, result } = run(bytes);
  assert.equal(result.ok, true);
  assert.equal(uxn.ram[SLOT], 0x99);
});

test("LDZ/STZ zero-page round trip", () => {
  /** @type {number[]} */
  const bytes = [];
  lit(bytes, 0x42);
  lit(bytes, 0x55);
  bytes.push(0x11); // 0x42 -> zp 0x55
  lit(bytes, 0x55);
  bytes.push(0x10); // LDZ 0x55
  store8(bytes);
  bytes.push(0x00);
  const { uxn, result } = run(bytes);
  assert.equal(result.ok, true);
  assert.equal(uxn.ram[SLOT], 0x42);
});

test("LDA/STA absolute round trip", () => {
  /** @type {number[]} */
  const bytes = [];
  lit(bytes, 0x77);
  lit2(bytes, 0x0200);
  bytes.push(0x15); // STA 0x77 -> 0x0200
  lit2(bytes, 0x0200);
  bytes.push(0x14); // LDA 0x0200
  store8(bytes);
  bytes.push(0x00);
  const { uxn, result } = run(bytes);
  assert.equal(result.ok, true);
  assert.equal(uxn.ram[0x0200], 0x77);
  assert.equal(uxn.ram[SLOT], 0x77);
});

test("LDR/STR relative addressing", () => {
  /** @type {number[]} */
  const bytes = [];
  // idx: 0-1 LIT 77; 2-4 STR +6; 5-7 LDR +5; 8-10 store; 11 BRK; 12 data
  lit(bytes, 0x77);
  lit(bytes, 0x06);
  bytes.push(0x13); // STR: pc-after(0x0105) + 6 = 0x010b (idx 11? = BRK slot!) adjust
  bytes.push(0x00);
  const probe = run(bytes);
  void probe;
  // Recompute precisely: STR at idx 2-4, pc after operand = 0x0100+5.
  // target = 0x0105 + off. Use off=0x08 -> 0x010d (idx 12).
  /** @type {number[]} */
  const b2 = [];
  lit(b2, 0x77);
  lit(b2, 0x08);
  b2.push(0x13); // STR -> 0x010d
  lit(b2, 0x06);
  b2.push(0x12); // LDR: pc-after(0x0108) + 6 = 0x010e?? off
  // LDR at idx 5-7: pc after = 0x0108; want 0x010d -> off 5
  /** @type {number[]} */
  const b3 = [];
  lit(b3, 0x77);
  lit(b3, 0x08);
  b3.push(0x13); // STR -> pc 0x105 + 8 = 0x10d
  lit(b3, 0x05);
  b3.push(0x12); // LDR -> pc 0x108 + 5 = 0x10d
  store8(b3);
  b3.push(0x00); // idx 8-10, 11
  // idx 12 = data slot
  const { uxn, result } = run(b3);
  assert.equal(result.ok, true);
  assert.equal(uxn.ram[0x010d], 0x77);
  assert.equal(uxn.ram[SLOT], 0x77);
});

test("DEI/DEO dispatch to device handlers", () => {
  const uxn = new Uxn();
  let written = -1;
  uxn.attachDevice(0xe0, {
    name: "Test",
    deo: (port, val) => {
      if (port === 0x05) written = val;
    },
    dei: (port) => (port === 0x05 ? 0xab : 0),
  });
  /** @type {number[]} */
  const bytes = [];
  lit(bytes, 0x42);
  lit(bytes, 0xe5);
  bytes.push(0x17); // DEO: port 0xe5
  lit(bytes, 0xe5);
  bytes.push(0x16); // DEI: port 0xe5
  store8(bytes);
  bytes.push(0x00);
  uxn.ram.set(bytes, 0x0100);
  const result = uxn.evalVector(0x0100);
  assert.equal(result.ok, true);
  assert.equal(written, 0x42);
  assert.equal(uxn.ram[SLOT], 0xab);
});

test("WST underflow traps", () => {
  const { result } = run([0x02, 0x00]); // POP on empty
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.fault, "WST_UNDERFLOW");
});

test("WST overflow traps past 255 bytes", () => {
  /** @type {number[]} */
  const bytes = [];
  for (let i = 0; i < 256; i++) lit(bytes, 0x01); // 255 fit, the 256th overflows
  bytes.push(0x00);
  const { result } = run(bytes);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.fault, "WST_OVERFLOW");
});

test("cycle limit traps", () => {
  /** @type {number[]} */
  const bytes = [];
  lit(bytes, 0x01);
  lit(bytes, 0x02);
  lit(bytes, 0x03);
  lit(bytes, 0x04);
  bytes.push(0x00);
  const { result } = run(bytes, 3);
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.fault, "CYCLE_LIMIT");
});

test("BRK restores stack pointers", () => {
  const { uxn, result } = run([0x80, 0x01, 0x80, 0x02, 0x00]);
  assert.equal(result.ok, true);
  assert.equal(uxn.wstPtr, 0);
  assert.equal(uxn.rstPtr, 0);
});

test("System/state halts with exit code", () => {
  const uxnState = new Uxn();
  uxnState.attachDevice(0x00, {
    name: "System",
    deo: (port, val) => {
      if (port === 0x0f) uxnState.exitRequest = val & 0x7f;
    },
  });
  /** @type {number[]} */
  const bytes = [];
  lit(bytes, 0x81);
  lit(bytes, 0x0f);
  bytes.push(0x17); // DEO 0x81 -> state
  lit(bytes, SLOT);
  lit(bytes, 0x99);
  bytes.push(0x11); // never reached
  bytes.push(0x00);
  uxnState.ram.set(bytes, 0x0100);
  const result = uxnState.evalVector(0x0100);
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.exitCode, 0x01);
  assert.equal(uxnState.ram[SLOT], 0x00);
});

test("return-mode arithmetic runs on the return stack", () => {
  /** @type {number[]} */
  const bytes = [];
  lit(bytes, 0x03);
  bytes.push(0x0f); // STH: 3 -> rst
  lit(bytes, 0x04);
  bytes.push(0x0f); // STH: 4 -> rst (rst: [3, 4])
  bytes.push(0x58); // ADDr (0x18|0x40): pops rst -> 7 on rst
  bytes.push(0x4f); // STHr: rst top (7) -> wst
  store8(bytes);
  bytes.push(0x00);
  const { uxn, result } = run(bytes);
  assert.equal(result.ok, true);
  assert.equal(uxn.ram[SLOT], 0x07);
});

test("symbolicate finds nearest label", () => {
  const uxn = new Uxn();
  uxn.setSymbols(
    new Map([
      [0x0100, "main"],
      [0x0120, "helper"],
    ]),
  );
  assert.equal(uxn.symbolicate(0x0100), "main");
  assert.equal(uxn.symbolicate(0x0123), "helper+0x3");
  assert.equal(uxn.symbolicate(0x00ff), undefined);
});

test("stackHex formats dumps", () => {
  const stack = new Uint8Array([0xde, 0xad]);
  assert.equal(stackHex(stack, 2), "de ad <02");
});

test("vector exit reports stack leak in the result fields", () => {
  const uxn = new Uxn();
  uxn.ram.set([0x80, 0x2a, 0x00], 0x0100); // LIT #2a, BRK
  const result = uxn.evalVector(0x0100);
  assert.equal(result.ok, true);
  assert.equal(result.wstLeak, 1);
  assert.equal(result.rstLeak, 0);
});

test("balanced vector reports zero leak", () => {
  const uxn = new Uxn();
  uxn.ram.set([0x80, 0x2a, 0x02, 0x00], 0x0100); // LIT #2a, POP, BRK
  const result = uxn.evalVector(0x0100);
  assert.equal(result.ok, true);
  assert.equal(result.wstLeak, 0);
  assert.equal(result.rstLeak, 0);
});

test("leakCheck traps a leaking vector and leaves the residue visible", () => {
  const uxn = new Uxn();
  uxn.ram.set([0x80, 0x2a, 0x00], 0x0100); // LIT #2a, BRK
  const result = uxn.evalVector(0x0100, 100000, { leakCheck: true });
  assert.equal(result.ok, false);
  assert.equal(result.fault, "WST_LEAK");
  // trapped before the restore: the residue is on the stack for the dump
  assert.equal(uxn.wstPtr, 1);
  assert.equal(uxn.wst[0], 0x2a);
});

test("leakCheck traps a return-stack leak as RST_LEAK", () => {
  const uxn = new Uxn();
  // LIT2 abcd, STH2, BRK — wst clean, rst two deep
  uxn.ram.set([0xa0, 0xab, 0xcd, 0x2f, 0x00], 0x0100);
  const result = uxn.evalVector(0x0100, 100000, { leakCheck: true });
  assert.equal(result.ok, false);
  assert.equal(result.fault, "RST_LEAK");
  assert.equal(uxn.rstPtr, 2);
});

test("leakCheck passes a balanced vector cleanly", () => {
  const uxn = new Uxn();
  uxn.ram.set([0x80, 0x2a, 0x02, 0x00], 0x0100); // LIT #2a, POP, BRK
  const result = uxn.evalVector(0x0100, 100000, { leakCheck: true });
  assert.equal(result.ok, true);
});
