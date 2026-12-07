// SPDX-License-Identifier: EUPL-1.2
// @ts-check
/**
 * Pure-JS Uxntal assembler tests: byte-identical output against the
 * reference uxnasm (when installed), rune/label/lambda/macro unit tests,
 * error cases, and end-to-end runs through the harness.
 */
import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as url from "node:url";
import { execFileSync } from "node:child_process";
import { assembleTal, findOpcode } from "../src/uxntal.js";
import { assemble, findUxnasm } from "../src/assembler.js";
import { runTests } from "../src/runner.js";

const here = path.dirname(url.fileURLToPath(import.meta.url));
const fixtures = (/** @type {string} */ name) =>
  path.join(here, "fixtures", name);
const tmp = (/** @type {string} */ name) =>
  path.join(os.tmpdir(), `pi-uxn-test-${process.pid}-${name}`);
const hasUxnasm = findUxnasm() !== null;

/** @param {string} tal @returns {Buffer} */
function assembleJs(tal) {
  const romPath = tmp("js.rom");
  const result = assembleTal(tal, { romPath, symPath: romPath + ".sym" });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
  return fs.readFileSync(romPath);
}

/**
 * Reference-assemble a tal with the external uxnasm (cwd = the tal's dir,
 * so ~includes resolve the way the C tool expects).
 * @param {string} tal
 * @returns {Buffer}
 */
function assembleRef(tal) {
  const romPath = tmp("ref.rom");
  fs.rmSync(romPath, { force: true });
  try {
    execFileSync(findUxnasm() ?? "uxnasm", [tal, romPath], {
      cwd: path.dirname(tal),
      stdio: "pipe",
    });
  } catch {
    return Buffer.alloc(0);
  }
  return fs.readFileSync(romPath);
}

test("findOpcode maps mnemonics and modes", () => {
  assert.equal(findOpcode("BRK"), null); // BRK is byte 0 via the isOpc special case
  assert.equal(findOpcode("LIT"), 0x80);
  assert.equal(findOpcode("LIT2"), 0xa0);
  assert.equal(findOpcode("LITr"), 0xc0);
  assert.equal(findOpcode("LIT2r"), 0xe0);
  assert.equal(findOpcode("ADD"), 0x18);
  assert.equal(findOpcode("ADD2"), 0x38);
  assert.equal(findOpcode("ADDk"), 0x98);
  assert.equal(findOpcode("STA2k"), 0xb5);
  assert.equal(findOpcode("NOPE"), null);
  assert.equal(findOpcode("ADDx"), null);
});

test("assembles a minimal program", () => {
  const tal = tmp("min.tal");
  fs.writeFileSync(tal, "|0100 @on-reset ( -> ) #01 #02 ADD BRK\n");
  // The trailing BRK byte is zero, so it is trimmed from the ROM
  // (reference behavior: length only advances past nonzero bytes).
  const rom = assembleJs(tal);
  assert.deepEqual([...rom], [0x80, 0x01, 0x80, 0x02, 0x18]);
});

test("labels, sublabels and scope resolution", () => {
  const tal = tmp("labels.tal");
  fs.writeFileSync(tal, "|0100 @main ( -- ) ,&local LDR BRK &local #42 BRK\n");
  const rom = assembleJs(tal);
  // ,&local -> LIT rel8; rel = local - refaddr - 2; refaddr = LIT+1
  assert.equal(rom[0], 0x80); // LIT
  const rel = rom[1] | 0;
  assert.ok(rel > 0); // forward jump
  assert.equal(rom[2], 0x12); // LDR
  assert.equal(rom[3], 0x00); // BRK (zero byte kept mid-ROM)
  assert.equal(rom[4], 0x80); // LIT
  assert.equal(rom[5], 0x42);
});

test("lambda blocks nest and get stable ids", () => {
  const tal = tmp("lambda.tal");
  fs.writeFileSync(
    tal,
    "|0100 @on-reset ( -- ) #01 ?{ #02 } #03 ?{ #04 { #05 } #06 } BRK\n",
  );
  const rom = assembleJs(tal);
  assert.equal(rom[0], 0x80); // LIT 01
  assert.equal(rom[1], 0x01);
  assert.equal(rom[2], 0x20); // JCI over the block
  // nested lambda labels exist in the sym
  const sym = fs.readFileSync(tmp("js.rom.sym"));
  const names = [];
  let i = 0;
  while (i + 3 <= sym.length) {
    i += 2;
    let end = i;
    while (end < sym.length && sym[end] !== 0) end++;
    names.push(sym.subarray(i, end).toString("latin1"));
    i = end + 1;
  }
  const lambdas = names.filter((n) => n.startsWith("\xce\xbb"));
  assert.equal(lambdas.length, 3); // outer, inner, innermost
  // Labels are registered when their block CLOSES, so sym order is
  // by closing brace, not opening: 00, then the inner 02, then 01.
  assert.deepEqual(
    lambdas.map((n) => n.slice(2)),
    ["00", "02", "01"],
  );
});

test("macros expand with nested braces", () => {
  const tal = tmp("macro.tal");
  fs.writeFileSync(
    tal,
    "%two { #01 #02 } %wrap { { #09 } } |0100 @on-reset ( -- ) two ADD BRK\n",
  );
  const rom = assembleJs(tal);
  assert.deepEqual([...rom], [0x80, 0x01, 0x80, 0x02, 0x18]);
});

test("pads absolute and relative, and trailing zeros trim", () => {
  const tal = tmp("pad.tal");
  fs.writeFileSync(
    tal,
    "|0100 @on-reset ( -- ) BRK |0080 @var $2 |0104 #05 BRK\n",
  );
  const rom = assembleJs(tal);
  // BRK at 0x100 writes a zero (kept mid-ROM), #05 = LIT+05 at 0x104,
  // final BRK trimmed (zero byte never extends length).
  assert.equal(rom.length, 6);
  assert.equal(rom[4], 0x80);
  assert.equal(rom[5], 0x05);
});

test("allowRewind permits multi-region layouts", async () => {
  const tal = tmp("rewind.tal");
  // a region at a low address after a higher one: the pointer rewinds
  fs.writeFileSync(tal, "|0100 BRK |9000 #12 BRK |2000 #34 BRK\n");
  const strict = assembleTal(tal, {
    romPath: tmp("rewind-strict.rom"),
    symPath: tmp("rewind-strict.rom.sym"),
  });
  assert.equal(strict.ok, false);
  const relaxed = assembleTal(tal, {
    romPath: tmp("rewind-relaxed.rom"),
    symPath: tmp("rewind-relaxed.rom.sym"),
    allowRewind: true,
  });
  assert.equal(relaxed.ok, true, JSON.stringify(relaxed.errors));
  // monotonic length: the later rewind does not shrink the tracked end
  const rom = fs.readFileSync(tmp("rewind-relaxed.rom"));
  assert.equal(rom.length, 0x9002 - 0x100); // through the |9000 LIT operand
  assert.equal(rom[0x9001 - 0x100], 0x12);
  assert.equal(rom[0x2001 - 0x100], 0x34);
  // and through assemble() options
  const viaAsm = await assemble(tal, { engine: "js", allowRewind: true });
  assert.equal(viaAsm.ok, true, JSON.stringify(viaAsm.errors));
});

test("label and reference limits fit large multi-module flats", () => {
  // 1,100 labels: over the old 0x400 cap, inside the 0x1000 one — the
  // edit.rom flat carries ~1,355 labels plus ~1,000 lambdas
  const parts = ["|0100"];
  for (let i = 0; i < 1100; i++) parts.push(`@l${i} #01 BRK`);
  parts.push("BRK");
  const tal = tmp("many-labels.tal");
  fs.writeFileSync(tal, parts.join("\n") + "\n");
  const result = assembleTal(tal, {
    romPath: tmp("many-labels.rom"),
    symPath: tmp("many-labels.rom.sym"),
  });
  assert.equal(result.ok, true, JSON.stringify(result.errors));
});

test("error cases surface with file and line", () => {
  const cases = [
    ["|0100 @x DUP @x BRK\n", "Label duplicate"],
    ["|0100 !nowhere BRK\n", "Label unknown: nowhere"],
    ["|0100 #01 BRK |0100 #02 BRK\n", "Writing rewind"],
    ["|0100 BRK |0080 BRK\n", "Writing zero-page"],
    ["|0100 #123 BRK\n", "Hexadecimal invalid"],
    ["|0100 @1 BRK\n", "Label invalid"],
  ];
  for (const [src, expected] of cases) {
    const tal = tmp("err.tal");
    fs.writeFileSync(tal, src);
    const result = assembleTal(tal, {
      romPath: tmp("err.rom"),
      symPath: tmp("err.rom.sym"),
    });
    assert.equal(result.ok, false, src);
    const messages = result.errors.map((e) => e.message).join("\n");
    assert.ok(messages.includes(expected), `${src} -> ${messages}`);
    assert.ok(
      result.errors[0].line > 0 || expected === "Label unknown: nowhere",
    );
  }
});

test("oversized token fails loudly, not silently", () => {
  // A token longer than 0x2f chars (the C uxnasm token buffer) must
  // surface "Token size exceeded"; it used to end pass 1 silently,
  // leaving later labels unregistered ("Label unknown" instead).
  const src =
    "|0100 @main ;t-a BRK\n" +
    '@t-a "' +
    "x".repeat(47) +
    " 00\n" +
    '@t-b "short 00\n';
  const tal = tmp("tok.tal");
  fs.writeFileSync(tal, src);
  const result = assembleTal(tal, {
    romPath: tmp("tok.rom"),
    symPath: tmp("tok.rom.sym"),
  });
  assert.equal(result.ok, false);
  assert.match(result.errors[0].message, /Token size exceeded/);
});

test("relative jump range check", () => {
  const far = tmp("far.tal");
  const body = ["|0100 @on-reset ( -- ) !forward BRK"];
  // pad far away so the 16-bit relative jump... 16-bit always fits; use _ rel8 instead
  body.push("|8000 @forward BRK");
  fs.writeFileSync(far, body.join("\n") + "\n");
  const result = assembleTal(far, {
    romPath: tmp("far.rom"),
    symPath: tmp("far.rom.sym"),
  });
  assert.equal(result.ok, true); // 16-bit rel fits

  const near = tmp("near.tal");
  fs.writeFileSync(near, "|0100 @on-reset ( -- ) ,far BRK |0200 @far BRK\n");
  const result2 = assembleTal(near, {
    romPath: tmp("near.rom"),
    symPath: tmp("near.rom.sym"),
  });
  assert.equal(result2.ok, false);
  assert.ok(
    result2.errors
      .map((e) => e.message)
      .join("\n")
      .includes("Reference too far"),
  );
});

test("includes resolve relative to the including file", () => {
  const dir = tmp("inc");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "main.tal"),
    "|0100 @on-reset ( -- ) ~lib.tal BRK\n",
  );
  fs.writeFileSync(path.join(dir, "lib.tal"), "( helper ) #07 POP\n");
  const rom = assembleJs(path.join(dir, "main.tal"));
  assert.deepEqual([...rom], [0x80, 0x07, 0x02]);
});

test("deprecated colon rune still assembles", () => {
  const tal = tmp("colon.tal");
  fs.writeFileSync(tal, "|0100 @on-reset ( -- ) :dst BRK @dst $2\n");
  const result = assembleTal(tal, {
    romPath: tmp("colon.rom"),
    symPath: tmp("colon.rom.sym"),
  });
  assert.equal(result.ok, true);
  assert.ok(result.notes.some((n) => n.includes("Deprecated rune")));
});

test("end-to-end: smoke fixture passes with the JS engine", async () => {
  const summary = await runTests(fixtures("smoke.tal"));
  assert.equal(summary.ok, true);
  assert.equal(summary.assertions, 2);
});

test("byte-identical with reference uxnasm: opctest, screen, smoke", {
  skip: !hasUxnasm && "uxnasm not installed",
}, () => {
  for (const tal of [
    fixtures("opctest.tal"),
    fixtures("screen.tal"),
    fixtures("smoke.tal"),
  ]) {
    const js = assembleJs(tal);
    const ref = assembleRef(tal);
    assert.ok(ref.length > 0, `reference failed for ${tal}`);
    assert.deepEqual(
      [...js],
      [...ref],
      `ROM bytes differ from uxnasm for ${tal}`,
    );
    const symJs = fs.readFileSync(tmp("js.rom.sym"));
    const symRef = fs.readFileSync(tmp("ref.rom.sym"));
    assert.deepEqual(
      [...symJs],
      [...symRef],
      `.sym bytes differ from uxnasm for ${tal}`,
    );
  }
});

test("byte-identical with reference uxnasm: tally (real-world ROM)", {
  skip: !hasUxnasm && "uxnasm not installed",
}, () => {
  const tally = path.resolve(here, "../../uxn/calculator/src/tally.tal");
  if (!fs.existsSync(tally)) return; // external project not present
  const js = assembleJs(tally);
  const ref = assembleRef(tally);
  assert.deepEqual([...js], [...ref], "tally ROM bytes differ");
});

test("assemble() contract: engine js is the default and matches uxnasm shape", async () => {
  const result = await assemble(fixtures("smoke.tal"));
  assert.equal(result.ok, true);
  assert.equal(typeof result.romBytes, "number");
  assert.ok(result.symbols instanceof Map);
  assert.ok((result.symbols?.size ?? 0) > 10);
});
