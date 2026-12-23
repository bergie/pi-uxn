import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";

import { stackLintSource, parseSignature } from "../src/stacklint.js";
import { lint } from "../src/linter.js";

/** @param {string} dir @param {Record<string, string>} files */
const writeRom = (dir, files) => {
  for (const [name, src] of Object.entries(files)) {
    const p = path.join(dir, name);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, src);
  }
  /** @param {string} name */
  return (name) => path.join(dir, name);
};

test("parseSignature: explicit star/caret tokens are counted", () => {
  assert.deepEqual(parseSignature("( a* b* -- c* )"), { in: 4, out: 2 });
  assert.deepEqual(parseSignature("( x^ -- y^ )"), { in: 1, out: 1 });
});

test("parseSignature: bare tokens are ambiguous and return null", () => {
  assert.equal(parseSignature("( ip -- addr len )"), null);
  assert.equal(parseSignature("( -- addr )"), null);
});

test("stackLintSource: a clean routine produces no violations", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "uxn-stacklint-"));
  writeRom(dir, {
    "main.tal": "( clean )\n\n|0100 @main ( -- )\n\t#01 #02 ADD POP\n\tJMP2r\n",
  });
  const r = await stackLintSource(path.join(dir, "main.tal"));
  assert.ok(r);
  const real = r.violations.filter((v) => v.rule !== "INDIRECT_CALL");
  assert.deepEqual(real, []);
});

test("stackLintSource: a missing POP is flagged", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "uxn-stacklint-"));
  writeRom(dir, {
    "main.tal": "( leaky )\n\n|0100 @main ( -- )\n\t#01 #02 ADD\n\tJMP2r\n",
  });
  const r = await stackLintSource(path.join(dir, "main.tal"));
  assert.ok(r);
  const real = r.violations.filter((v) => v.rule !== "INDIRECT_CALL");
  assert.ok(
    real.some(
      (v) => v.rule === "SIGNATURE_MISMATCH" || v.rule === "EXIT_DIVERGENCE",
    ),
    "expected the leaked byte to surface: " + JSON.stringify(real),
  );
});

test("stackLintSource: a callee's leak propagates to the caller", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "uxn-stacklint-"));
  writeRom(dir, {
    "main.tal": [
      "( leak-propagation )",
      "",
      "|0100 @helper ( x* -- x* )",
      "\tDUP",
      "\tJMP2r",
      "",
      "@main ( -- )",
      "\t#01 #02 ;helper JSR2",
      "\tPOP2",
      "\tJMP2r",
    ].join("\n"),
  });
  const r = await stackLintSource(path.join(dir, "main.tal"));
  assert.ok(r);
  const real = r.violations.filter((v) => v.rule !== "INDIRECT_CALL");
  // the helper pushes a duplicate the caller never consumes
  assert.ok(
    real.some((v) =>
      [
        "EXIT_DIVERGENCE",
        "UNDERFLOW",
        "SIGNATURE_MISMATCH",
        "PATH_DIVERGENCE",
      ].includes(v.rule),
    ),
    "expected the helper's leak to surface: " + JSON.stringify(real),
  );
});

test("linter: bare label before a store rune is flagged", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "uxn-stacklint-"));
  writeRom(dir, {
    "main.tal": "( bare )\n\n|0100 @main\n\tcursor STZ\n\tJMP2r\n",
  });
  const r = await lint(path.join(dir, "main.tal"), { mode: "lib" });
  const bare = r.violations.filter((v) => v.rule === "BARE_LABEL_STORE");
  assert.equal(bare.length, 1);
  assert.match(bare[0].message, /did you mean \.cursor/);
});

test("linter: dotted label before a store rune is fine", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "uxn-stacklint-"));
  writeRom(dir, {
    "main.tal": "( dotted )\n\n|0100 @main\n\t.cursor STZ\n\tJMP2r\n",
  });
  const r = await lint(path.join(dir, "main.tal"), { mode: "lib" });
  const bare = r.violations.filter((v) => v.rule === "BARE_LABEL_STORE");
  assert.equal(bare.length, 0);
});

test("stackLintSource: byte-accounting of loads, stores and shifts is exact", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "uxn-stacklint-net-"));
  writeRom(dir, {
    "main.tal": [
      "|00 @System &vector $2 &expansion $2 &wst $1 &rst $1 &metadata $2 &r $2 &g $2 &b $2 &debug $1 &state $1",
      "|a0 @File1 &vector $2 &success $2 &stat $2 &delete $1 &append $1 &name $2 &length $2 &read $2 &write $2",
      "|0100",
      "( dst* src* len* -- : the mem-cpy shape plus one balanced idiom",
      "  per opcode whose accounting regressed: STH STHr, STH2 STH2r,",
      "  STR2, SFT2, LDR2. Every addition nets zero, so the routine must",
      "  lint clean. )",
      "@t1 ( dst* src* len* -- )",
      "\t;cell/b STA2",
      "\t;cell/d STA2",
      "\t;cell/e STA2",
      "\t&loop",
      "\t\t;cell/a LDA2 #0000 EQU2 ?&done",
      "\t\t;cell/d LDA2 LDA",
      "\t\t;cell/e LDA2 STA",
      "\t\t;cell/e LDA2 INC2 ;cell/e STA2",
      "\t\t;cell/d LDA2 INC2 ;cell/d STA2",
      "\t\t;cell/a LDA2 #0001 SUB2 ;cell/a STA2",
      "\t\t( the balanced opcode idioms )",
      "\t\t;cell/b LDA #01 EQU POP",
      "\t\t;cell/b LDA #01 NEQ POP",
      "\t\t;cell/a LDA2 #03 SFT2 POP2",
      "\t\t;cell/a LDA2 #02 STR2",
      "\t\tSTH STHr",
      "\t\tSTH2 STH2r",
      "\t\t#01 LDR2 POP2",
      "\t\t!&loop",
      "\t&done",
      "\tJMP2r",
      "|0200",
      "@cell &a $2 &b $2 &d $2 &e $2",
    ].join("\n"),
  });
  const r = await stackLintSource(path.join(dir, "main.tal"));
  assert.ok(r);
  const real = r.violations.filter(
    (v) => v.rule === "SIGNATURE_MISMATCH" || v.rule === "PATH_DIVERGENCE",
  );
  assert.deepEqual(real, [], "a balanced routine must not be flagged: " + JSON.stringify(real));
});
