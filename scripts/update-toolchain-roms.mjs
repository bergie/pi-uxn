#!/usr/bin/env node
// SPDX-License-Identifier: EUPL-1.2
// @ts-check
/**
 * Refresh the vendored upstream toolchain ROMs from the 100r prebuilt
 * archive at rabbits.srht.site:
 *
 *   npm run update-roms
 *
 * Downloads drifblim, uxnbal and uxnlin, validates the Varvara metadata
 * header signature on each, and atomically replaces vendor/roms/*.rom.
 * Exits non-zero when any download or validation fails, leaving the
 * previously vendored copies untouched.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { toolchainRomUrl, hasMetadataHeader } from "../src/roms.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(here, "..", "vendor", "roms");
const TOOLS = ["drifblim", "uxnbal", "uxnlin"];

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {string} name
 * @param {string} url
 * @returns {Promise<Uint8Array>}
 */
async function download(name, url) {
  let lastError = "unknown error";
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { redirect: "follow" });
      if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
      const body = new Uint8Array(await res.arrayBuffer());
      if (body.length === 0) throw new Error("empty response body");
      return body;
    } catch (err) {
      lastError = /** @type {Error} */ (err).message;
      if (attempt < 3) await sleep(attempt * 1000);
    }
  }
  throw new Error(`${lastError}`);
}

let failures = 0;
fs.mkdirSync(outDir, { recursive: true });
for (const name of TOOLS) {
  const url = toolchainRomUrl(name);
  if (!url) {
    console.error(`${name}: no known upstream URL, skipping`);
    failures++;
    continue;
  }
  process.stdout.write(`${name}: downloading ${url}... `);
  try {
    const rom = await download(name, url);
    if (!hasMetadataHeader(rom)) {
      throw new Error("downloaded file has no Varvara metadata header");
    }
    const target = path.join(outDir, `${name}.rom`);
    const tmp = `${target}.tmp`;
    fs.writeFileSync(tmp, rom);
    fs.renameSync(tmp, target);
    console.log(`${rom.length} bytes, metadata header OK`);
  } catch (err) {
    failures++;
    console.log(`FAILED: ${/** @type {Error} */ (err).message}`);
  }
}

if (failures > 0) {
  console.error(`${failures} of ${TOOLS.length} ROM updates failed`);
  process.exit(1);
}
console.log(`all ${TOOLS.length} toolchain ROMs updated in ${outDir}`);
