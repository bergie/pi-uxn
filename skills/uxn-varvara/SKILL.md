---
name: uxn-varvara
description: Compact Uxn/Varvara reference for writing and testing Uxntal ROMs with the pi-uxn harness (uxn_lint, uxn_test, uxn_run, uxn_ui_sim, uxn_sprite), plus a bundled full Varvara device reference at references/varvara.md. Load when working on .tal files, Varvara ROMs, or Uxn utilities.
---

# Uxn/Varvara Quick Reference

Write ROMs in Uxntal, verify with the pi-uxn tools — never burn turns on verbose shell output or hand-simulated stacks. For full device tables and semantics, read `references/varvara.md` next to this skill (condensed from the Varvara spec, version 80K); this file stays the compact working set.

## Workflow protocol

1. **`uxn_lint`** the entry `.tal` (mode `app` for full applications, `lib` for modules) before assembling. Beyond the structural checks it also runs the vendored upstream linter ROMs on the built-in VM by default: uxnlin (redundant/unsafe token patterns, e.g. `uxnlin: -- POP POP "POP2", in main, at file.tal:2`) and uxnbal (declared stack signatures vs actual balance, e.g. `uxnbal: -- Imbalance: @main <rst>(+2) in BRK`). Fix those before assembling; pass `upstream: false` to skip them.
2. **`uxn_test`** model/parser/library code: a `*-test.tal` ROM that `~includes` `tal/tap.tal` and drives the code under test with `tap-plan` / `tap-is` / `tap-mark` / `tap-check` / `tap-done`.
3. **`uxn_ui_sim`** screens: replays key/mouse/frame events and returns a 40x30 character grid of the 320x240 screen plus an idle-redraw warning. Use it instead of screenshots. For pixel-level checks the grid can't answer, pass `ppmOutPath` to get a full-resolution binary netpbm (P6) screenshot — raw RGB after an ASCII header, decodable in a few script lines without a PNG/zlib parser.
4. **`uxn_run`** probes and non-TAP ROMs (kernel/graph ROMs, console tools): runs any `.tal` or `.rom` headlessly with scripted Console input (`stdin` bytes first, then `args` in the uxn2 CLI protocol), then dumps state on request: stacks + zero page (`dumpStacks`), the device-page table (`dumpDevices`), live RAM regions by address or `@symbol` (`dumpMemory` — memory addresses, not ROM file offsets: the image loads at 0x0100), and the File-device read/write trace (`dumpFiles` — shows exactly which sandbox paths a ROM touched). Stock-emulator semantics (no 0xd0 device).
5. **`uxn_sprite`** all sprite data: converts ASCII pixel grids (`.`/`#` for 1bpp, `.`/`-`/`+`/`#` for 2bpp) to ICN/CHR bytes and back, with a `columns` option for multi-tile sprites. Bit packing mirrors the VM's blender (2bpp = plane-separated halves: bytes 0-7 low plane, 8-15 high plane). Never hand-pack sprite bits.
6. Generate `.chr`/`.icn` glyph assets with `uxn_sprite` (encode/decode), not Node scripts.

## Varvara ports (page + offset)

| Page | Device | Key ports |
|---|---|---|
| `00` | System | `02` expansion*, `04` wst, `05` rst, `06` metadata*, `08-0d` RGB, `0e` debug, `0f` state (non-zero halts, `&0x7f` = exit code) |
| `10` | Console | `10` vector*, `12-16` read (5 bytes), `17` type, `18` write, `19` error |
| `20` | Screen | `20` vector*, `22/24` width*/height* (write=request, read=truth), `26` auto, `28/2a` x*/y* signed, `2c` addr*, `2e` pixel, `2f` sprite |
| `80` | Controller | `80` vector*, `82` button (1 A/Ctrl, 2 B/Alt, 4 Select/Shift, 8 Start/Home, 10 Up, 20 Down, 40 Left, 80 Right), `83` key (cleared after the vector) |
| `90` | Mouse | `90` vector*, `92/94` x*/y*, `96` state, `9a/9c` scrollx*/scrolly* |
| `a0/b0` | File 1/2 | `a2` success*, `a4` stat*, `a6` delete, `a7` append, `a8` name*, `aa` length*, `ac` read*, `ae` write* |
| `c0` | Datetime | `c0` year*, `c2` month (0-based!), `c3` day (1-based), `c4-c6` h/m/s, `c7` dotw, `c8` doty*, `ca` isdst |
| `d0` | AgentTest (harness only) | `d0` plan*, `d2` assert, `d3` stack_mark, `d4` stack_check (byte = signed WST delta), `d6` msg*, `d8/da` snap_addr*/snap_len*, `df` done |

Screen `auto` byte: high nibble = sprite count minus one (`0` = draw one, `f` = sixteen), bit `0x01` advances down (columns), `0x02` right (rows), `0x04` advances addr by 8 (1bpp) or 16 (2bpp).

Sprite byte: `0x80` 2bpp, `0x40` foreground layer, `0x10/0x20` flip x/y, low nibble = blend color. Blend colors divisible by 5 (`0`,`5`,`a`,`f`) make 1bpp/2bpp color-0 pixels transparent. The foreground layer treats color 0 as transparent.

## Uxntal footguns

- `?&label` (JCI) is the canonical conditional jump; `,&label JCN` works but is flagged by `uxn_lint`.
- Keep `STH`/`STHr` and `JSR`/`JMP2r` balanced: the harness traps on underflow/overflow where a vanilla emulator silently wraps.
- `DEO2` writes port then port+1; a 16-bit port's handler fires on the LOW byte write. Stack effect of `DEO2` is `( val* port^ -- )`.
- Zero-page (`|00..|ff` device layout and variables) must be declared **before** `|0100`; `uxn_lint` errors on rewinds.
- Applications register metadata as the first instruction: `;meta #06 DEO2` (assembles to `a0 hb lb 80 06 37`). Keep the `@meta` block under 256 bytes.
- Relative jump/labels are signed bytes for `_ , .` runes; `? ! ; :` are 16-bit.
- DIV by zero yields 0. `SFT` shift byte: low nibble right, high nibble left.

## Console tool ROMs (CLI protocol)

Console ROMs that take file arguments (like the vendored drifblim/uxnbal/uxnlin) follow the upstream uxn2 CLI convention: the emulator sets `Console/type` (0x17) to 1 **before** the first eval when arguments will follow (ROMs use this to skip usage/interactive modes), then sends argument characters with type `0x2`, `\n` separators with type `0x3`, and the final `\n` with type `0x4`. Tool output goes through `Console/write` (0x18) or `Console/error` (0x19) and the ROM halts itself via `System/state`. If you write a console tool ROM, follow the same convention so it works under both `uxncli` and the harness (`runCliRom` in `src/clitool.js`).

## Small-screen conventions (320x240 floor)

- Derive layout from `Screen/width` and `Screen/height` **read back**, never from the values written. 40x30 cells at 320x240.
- Keyboard-first: every action reachable from Controller; mouse optional (detect by observing real Mouse vector activity).
- Redraw only what changed: gate drawing on a dirty flag. `uxn_ui_sim` warns when idle frames still draw (`idleDrawOps > 0`).
- Themes: load `.theme` (6 bytes) into `System/r,g,b` and degrade gracefully when absent. Stay legible in two tones (colors 0,2 = black; 1,3 = white on monochrome hosts).
- Data through the File device is untrusted: bound every copy, fixed paths relative to the ROM's working directory, Maildir-style text records (see the uxn-utility spec).
- Time: local `HH:MM` without zone, or UTC with `Z`; dates `YYYY-MM-DD`. Format numbers host-side; the ROM draws strings.

## pi-uxn specifics

- `uxn_test` output on failure: exact fault, resolved `@symbol+offset`, WST/RST hex dumps, zero-page non-zero bytes. Fix the named routine, not the symptom.
- `uxn_lint` has two opt-in report blocks: `map: true` appends a memory map (zero-page cells with sizes and free ranges, regions above the program band, ROM footprint) and always surfaces layout collision findings when the source assembles — `RAM_ROM_COLLISION` (a region declared inside written ROM: the ROM grows through it and kernel writes land on ROM data, the silent-freeze class), `RESERVATION_OVERLAP`, `ZP_DEVICE_PAGE` (zero-page cells at ≥0xd0), and `[DOT_LABEL_FAR]` (`.farlabel` truncates a RAM address to one byte — use `;farlabel`). `signatures: true` appends a compact `@label ( before -- after )` API sheet grouped by file.
- `tap.tal` (in this package's `tal/`) works in both modes: under the harness via 0xd0, and under vanilla `uxncli` printing real TAP lines. `tap-init` auto-detects which.
- `uxn_ui_sim`'s grid maps 8x8 cells to characters via the ROM's font table (`fontSymbol` option, auto-discovered from `@font`/`@atkinson` labels); unknown non-blank tiles render as `▪`.
- Assembly engines (via `assemble()`, default `js`): the built-in pure-JS assembler is byte-identical with the reference `uxnasm` (verified against opctest/screen/smoke/tally) and needs no toolchain. `engine: 'uxnasm'` delegates to the external binary (`PI_UXN_UXNASM` or `PATH`). `engine: 'drifblim'` runs the vendored upstream drifblim ROM on the built-in VM — same result shape, `.sym`-compatible symbols, and it tracks upstream assembler behavior automatically.
- The upstream toolchain ROMs (drifblim, uxnbal, uxnlin) are vendored in `vendor/roms/` and refreshed with `npm run update-roms`; `PI_UXN_ROMS_DIR` overrides the lookup directory. When they are absent, `uxn_lint` degrades to structural checks only and notes it.
