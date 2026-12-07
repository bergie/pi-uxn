import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";

import { stackLintSource, parseSignature } from "../src/stacklint.js";
import { lint } from "../src/linter.js";

const writeRom = (dir, files) => {
  for (const [name, src] of Object.entries(files)) {
    const p = path.join(dir, name);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, src);
  }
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
