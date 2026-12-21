// SPDX-License-Identifier: EUPL-1.2
// @ts-check
/**
 * Performance budgets for a Varvara ROM, measured on the built-in VM.
 *
 *   node scripts/perf.mjs <rom> <workdir> <scenario> [budget...]
 *
 * Scenarios drive the ROM through real work (console argv, key events,
 * frame vectors) and report the cycles each vector evaluation took.
 * Each `budget` argument is `name=cycles`: when a measured phase
 * exceeds its budget the script fails with exit 1 — the T-Deck class
 * of hosts cannot afford silent regressions. Dev-time only: needs
 * Node, never runs on the build path.
 */
import { createMachine } from "../src/devices.js";
import * as fs from "node:fs";

const [romPath, workDir, scenario, ...budgetArgs] = process.argv.slice(2);
if (!romPath || !workDir || !scenario) {
  console.error("usage: node scripts/perf.mjs <rom> <workdir> <scenario> [name=cycles...]");
  process.exit(1);
}

/** @type {Record<string, number>} */
const budgets = {};
for (const b of budgetArgs) {
  const eq = b.indexOf("=");
  budgets[b.slice(0, eq)] = Number(b.slice(eq + 1));
}

const machine = createMachine({ workDir, width: 320, height: 240, lockSize: true, agent: false });
machine.loadRom(new Uint8Array(fs.readFileSync(romPath)));

/** @type {[string, number][]} */
const phases = [];


// the console argv feed: one byte per vector call, uxncli's protocol.
// The final delimiter's vector carries the finalize (the load, the
// line-index rebuild, the journal) — that one lands in acc when
// tracked, so the caller can price the load separately.
const feedArgs = (/** @type {string[]} */ argv, /** @type {boolean} */ track = false) => {
  machine.uxn.dev[0x17] = 1;
  for (let i = 0; i < argv.length; i++) {
    const text = `${argv[i]}\n`;
    const final = i === argv.length - 1;
    for (let j = 0; j < text.length; j++) {
      const isDelim = j === text.length - 1;
      const tracked = track && isDelim && final;
      machine.uxn.dev[0x12] = text.charCodeAt(j) & 0xff;
      machine.uxn.dev[0x17] = isDelim ? (final ? 0x4 : 0x3) : 0x2;
      const r = machine.uxn.evalVector(machine.console.vector, 50_000_000);
      if (tracked) acc += r.cycleCount;
    }
  }
};

/** accumulate the per-eval cycle counts; the run wrappers add to it */
let acc = 0;
const timed = (/** @type {string} */ name, /** @type {() => number} */ run) => {
  acc = 0;
  const ok = run();
  phases.push([name, acc]);
  return ok;
};
const ev = (/** @type {number} */ vec, /** @type {number} */ max = 50_000_000) => {
  const r = machine.uxn.evalVector(vec, max, { ignoreHalt: true });
  acc += r.cycleCount;
  return r.ok;
};

const boot = machine.uxn.evalVector(0x0100, 50_000_000);
if (!boot.ok) {
  console.error(`boot fault: ${JSON.stringify(boot.fault)}`);
  process.exit(1);
}
phases.push(["boot", boot.cycleCount]);

if (scenario === "edit-load") {
  // a document load: the argv bytes, the finalize's load + line index
  // rebuild, and one full repaint
  acc = 0;
  feedArgs(["big.txt"], true);
  phases.push(["load", acc]);
  const sv = (machine.uxn.dev[0x20] << 8) | machine.uxn.dev[0x21];
  // navigation: 40 downward motions through the wrapped viewport
  timed("nav40", () => {
    for (let i = 0; i < 40; i++) {
      machine.uxn.dev[0x83] = 0x6a; // j
      machine.uxn.dev[0x82] = 0;
      if (!ev(machine.controller.vector).ok) return false;
    }
    return true;
  });
} else {
  console.error(`unknown scenario: ${scenario}`);
  process.exit(1);
}

let failed = 0;
for (const [name, cycles] of phases) {
  const budget = budgets[name];
  const verdict = budget === undefined ? "" : cycles <= budget ? ` (ok, budget ${budget})` : ` (OVER budget ${budget})`;
  if (budget !== undefined && cycles > budget) failed += 1;
  console.log(`${name}: ${cycles} cycles${verdict}`);
}
process.exit(failed ? 1 : 0);
