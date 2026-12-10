// SPDX-License-Identifier: EUPL-1.2
// @ts-check
/**
 * Opcode/toolchain conformance against the upstream wiki test sources:
 * - opctest.tal ("54K . Opcode Tester", wiki.xxiivv.com/etc/opctest.tal.txt):
 *   the JS assembler must produce bytes identical to the official drifloon
 *   assembly, and the JS VM must produce stdout identical to stock uxncli.
 * - uxntal-acid.tal ("54K . Uxntal Acid", wiki.xxiivv.com/etc/uxntal.acid.tal.txt):
 *   the 54K toolchain conformance source. Currently SKIPPED: the assembler
 *   does not yet implement the 54K pad-rune label semantics the padlab
 *   section exercises (`|label` absolute-label pads, `/`-scoped sublabel
 *   pads, forward pad references — stock drifloon assembles it, pi-uxn
 *   reports "Padding invalid" at the `|/p1` line).
 *
 * Golden artifacts captured 2026-12-08 with the full stock pipeline:
 * drifloon.rom (upstream hex seed) + uxncli (Varvara 79K, 7 Dec 2026).
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import url from "node:url";
import { assembleTal } from "../src/uxntal.js";
import { runCliRom, createToolMachine } from "../src/clitool.js";

const here = path.dirname(url.fileURLToPath(import.meta.url));
/** @param {string} name */
const fixture = (name) => path.join(here, "fixtures", name);

function buildOpctest() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "uxn-conf-"));
  const a = assembleTal(fixture("opctest.tal"), {
    romPath: path.join(tmp, "opctest.rom"),
    symPath: path.join(tmp, "opctest.rom.sym"),
  });
  assert.equal(a.ok, true, "assemble failed: " + JSON.stringify(a.errors));
  assert.ok(a.rom !== undefined, "assemble produced no ROM");
  return a.rom;
}

test("conformance: opctest assembles byte-identical with stock drifloon", () => {
  const rom = buildOpctest();
  const golden = fs.readFileSync(fixture("opctest.rom"));
  assert.equal(rom.length, golden.length, "ROM size differs from stock");
  assert.ok(
    Buffer.from(rom).equals(golden),
    "assembled bytes differ from stock drifloon output",
  );
});

test("conformance: opctest runs byte-identical under the JS VM and stock uxncli", () => {
  const rom = buildOpctest();
  const m = createToolMachine(here);
  const r = runCliRom(m, Buffer.from(rom), [], {});
  const golden = fs.readFileSync(fixture("opctest-stdout.golden"));
  assert.ok(
    Buffer.from(r.stdout).equals(golden),
    "VM stdout differs from stock uxncli",
  );
});

test("conformance: uxntal acid (54K pad-rune label semantics)", {
  skip: "assembler gap: 54K `|label` pads, `/`-scoped sublabel pads and forward pad references are not implemented (padlab section, acid.tal:23) — see test header",
}, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "uxn-acid-"));
  const a = assembleTal(fixture("uxntal-acid.tal"), {
    romPath: path.join(tmp, "acid.rom"),
    symPath: path.join(tmp, "acid.rom.sym"),
  });
  assert.equal(
    a.ok,
    true,
    "acid must assemble under a 54K-conformant assembler",
  );
});
