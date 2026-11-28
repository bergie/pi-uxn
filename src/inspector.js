// SPDX-License-Identifier: EUPL-1.2
// @ts-check
/**
 * Static ROM inspector: parses an assembled .rom without executing it,
 * validating the metadata header signature and extracting the @meta
 * block: version byte, text lines and field tags.
 */
import * as fs from "node:fs";

/**
 * @typedef {Object} MetaField
 * @property {number} tag
 * @property {string} [name]
 * @property {number} value
 * @property {number} [width] - icon fields (0x83): width from the first payload byte
 * @property {number} [height] - icon fields (0x83): height from the second payload byte
 */

/**
 * @typedef {Object} RomInfo
 * @property {string} romPath
 * @property {number} bytes
 * @property {boolean} metaOk - first instruction is a0 hb lb 80 06 37
 * @property {number} [metaAddr]
 * @property {string[]} [lines] - metadata text lines
 * @property {number} [version]
 * @property {MetaField[]} [fields]
 * @property {string[]} [warnings]
 */

const FIELD_NAMES = new Map([
  [0x56, "varvara-version"],
  [0x83, "appicon-24x24"],
  [0xa0, "manifest"],
  [0xf0, "muxn-api"],
]);

/**
 * @param {string} romPath
 * @returns {RomInfo}
 */
export function inspectRom(romPath) {
  const rom = fs.readFileSync(romPath);
  /** @type {RomInfo} */
  const info = {
    romPath,
    bytes: rom.length,
    metaOk: false,
    warnings: [],
  };
  if (rom.length < 6) {
    info.warnings?.push("rom shorter than 6 bytes");
    return info;
  }
  if (
    rom[0] !== 0xa0 ||
    rom[3] !== 0x80 ||
    rom[4] !== 0x06 ||
    rom[5] !== 0x37
  ) {
    info.warnings?.push(
      'missing ";meta #06 DEO2" first instruction (expected a0 .. 80 06 37)',
    );
    return info;
  }
  info.metaOk = true;
  /* ";meta" writes the label's RAM address (code loads at 0x0100);
   * the same address minus 0x100 indexes the ROM file */
  const metaAddr = (rom[1] << 8) | rom[2];
  info.metaAddr = metaAddr;
  if (metaAddr < 0x100 || metaAddr - 0x100 >= rom.length) {
    info.warnings?.push("metadata address outside rom");
    return info;
  }
  const base = metaAddr - 0x0100;
  let i = base;
  const version = rom[i++];
  info.version = version;
  // Text lines until NUL, at most 256 bytes
  const start = i;
  while (i < rom.length && rom[i] !== 0 && i - start < 256) i++;
  const text = rom.subarray(start, i).toString("utf8");
  info.lines = text.split("\n").filter((l) => l.length > 0);
  if (rom[i] === 0) i++;
  if (i < rom.length) {
    const count = rom[i++];
    /** @type {MetaField[]} */
    const fields = [];
    for (let f = 0; f < count && i + 2 <= rom.length; f++) {
      const tag = rom[i++];
      const b0 = rom[i];
      const b1 = rom[i + 1];
      const value = (b0 << 8) | b1;
      i += 2;
      /** @type {MetaField} */
      const field = { tag, name: FIELD_NAMES.get(tag), value };
      if (tag === 0x83) {
        // 24x24 appicon: the two payload bytes carry width and height
        field.width = b0;
        field.height = b1;
      }
      fields.push(field);
    }
    info.fields = fields;
  }
  return info;
}
