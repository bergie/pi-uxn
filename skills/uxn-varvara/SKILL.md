---
name: uxn-varvara
description: Compact Uxn/Varvara reference for writing and testing Uxntal ROMs with the pi-uxn harness (uxn_lint, uxn_test, uxn_ui_sim). Load when working on .tal files, Varvara ROMs, or Uxn utilities.
---

# Uxn/Varvara Quick Reference

Write ROMs in Uxntal, verify with the pi-uxn tools — never burn turns on verbose shell output or hand-simulated stacks.

## Workflow protocol

1. **`uxn_lint`** the entry `.tal` (mode `app` for full applications, `lib` for modules) before assembling.
2. **`uxn_test`** model/parser/library code: a `*-test.tal` ROM that `~includes` `tal/tap.tal` and drives the code under test with `tap-plan` / `tap-is` / `tap-mark` / `tap-check` / `tap-done`.
3. **`uxn_ui_sim`** screens: replays key/mouse/frame events and returns a 40x30 character grid of the 320x240 screen plus an idle-redraw warning. Use it instead of screenshots.
4. Generate `.chr`/`.icn` glyph assets with small Node scripts when needed.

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

## Small-screen conventions (320x240 floor)

- Derive layout from `Screen/width` and `Screen/height` **read back**, never from the values written. 40x30 cells at 320x240.
- Keyboard-first: every action reachable from Controller; mouse optional (detect by observing real Mouse vector activity).
- Redraw only what changed: gate drawing on a dirty flag. `uxn_ui_sim` warns when idle frames still draw (`idleDrawOps > 0`).
- Themes: load `.theme` (6 bytes) into `System/r,g,b` and degrade gracefully when absent. Stay legible in two tones (colors 0,2 = black; 1,3 = white on monochrome hosts).
- Data through the File device is untrusted: bound every copy, fixed paths relative to the ROM's working directory, Maildir-style text records (see the uxn-utility spec).
- Time: local `HH:MM` without zone, or UTC with `Z`; dates `YYYY-MM-DD`. Format numbers host-side; the ROM draws strings.

## pi-uxn specifics

- `uxn_test` output on failure: exact fault, resolved `@symbol+offset`, WST/RST hex dumps, zero-page non-zero bytes. Fix the named routine, not the symptom.
- `tap.tal` (in this package's `tal/`) works in both modes: under the harness via 0xd0, and under vanilla `uxncli` printing real TAP lines. `tap-init` auto-detects which.
- `uxn_ui_sim`'s grid maps 8x8 cells to characters via the ROM's font table (`fontSymbol` option, auto-discovered from `@font`/`@atkinson` labels); unknown non-blank tiles render as `▪`.
- Assembly uses the built-in pure-JS assembler (byte-identical ROM and `.sym` output with the reference `uxnasm`, verified against opctest/screen/smoke/tally); no toolchain install is needed. The external `uxnasm` binary (`engine: 'uxnasm'`, located via `PI_UXN_UXNASM` or `PATH`) remains available for byte-for-byte parity checks against a specific uxnasm build.
