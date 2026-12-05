# Changelog

All notable changes to this project are documented in this file.

## [Unreleased]
- `~include` paths now resolve with a fallback: including-file-relative first (the JS assembler convention), then process-CWD-relative (the Drifblim convention — Volvelle-style trees are written root-relative and drifblim runs from the project root, so their nested modules only exist relative to the CWD). The linter's include walk got the same fallback. This lets one source tree assemble identically under both engines without a flattening step.
## [0.3.1] - 2026-12-05
- `assembleTal`/`assemble` accept `allowRewind: true` for deliberate multi-region layouts where pads rewind the write pointer to lower addresses (e.g. an editor ROM emitting code into the 0x0100 band, data into 0x9400, then rewinding to fill 0x3100): the rewind guard is skipped and the tracked ROM length only grows, so the output file covers the highest written address. Also raised the assembler's label and reference tables to 0x1000 labels / 0x2000 references — a large multi-module flat (an editor with ~1,355 labels plus ~1,000 lambdas) overflowed the 0x400/0x1000 caps. Rewind still faults by default. New tests: multi-region rewind round-trip, the label-limit fit.
- `ConsoleDevice.sendInput(bytes, type, maxCycles = 16_000_000)` takes a per-byte vector cycle budget: real ROM work like a lines-rebuild over a 40 KB buffer legitimately exceeds the default 1M-cycle eval budget, and a swallowed cycle-limit trap leaves the machine mid-routine, masquerading as a stack leak. Test covers a tight budget on an infinite-loop vector.
- `test/fixtures/toolchain/clean.tal` updated for the vendored uxnlin's current rule set (sublabel jumps flag as `Mismatch`; the print loop uses a plain label now) — the toolchain test had been failing at HEAD since the ROM update.

## [0.3.0] - 2026-12-02

- Upstream toolchain ROMs (drifblim, uxnbal, uxnlin by Devine Lu Linvega, MIT) are now vendored under `vendor/roms/` and run on the built-in VM, keeping linting and assembly current with upstream via ROM swaps instead of JS ports: `npm run update-roms` (new `scripts/update-toolchain-roms.mjs`) re-downloads and metadata-validates them; `PI_UXN_ROMS_DIR` overrides the lookup directory.
- `uxn_lint` now also runs the vendored uxnlin (pattern linter) and uxnbal (stack effect validator) ROMs by default and reports their findings (`uxnlin: -- POP POP "POP2", in main, at file.tal:2`, `uxnbal: -- Imbalance: @main <rst>(+2) in BRK`); pass `upstream: false` to skip, and it degrades gracefully to structural checks when the ROMs are absent. New `src/toolchain.js` (runners + output parsers), `src/clitool.js` (headless console-tool driver implementing the upstream uxn2 CLI protocol: `Console/type = has_args` before boot, argument chars with type 0x2, `\n` separators 0x3, final `\n` 0x4).
- `assemble()` gains `engine: 'drifblim'`: assembles via the vendored drifblim ROM on the built-in VM with the same result shape (ROM + `.sym` symbols parse with the existing parser). Includes resolve relative to the entry file's directory (drifblim's working-directory behavior), and drifblim's `.drifblim` project file in the source directory takes precedence over the console arguments, matching upstream.
- The full Varvara device reference (formerly `~/.pi/agent/context/varvara.md`) is now bundled with the extension at `skills/uxn-varvara/references/varvara.md`, and the `uxn-varvara` skill documents the upstream toolchain workflow, the console CLI protocol, and the drifblim engine.
- File device (0xa0/0xb0) spec conformance fixes, verified against upstream toolchain ROMs (drifblim, uxnbal, uxnlin) running on the built-in VM: `stat` now writes exactly `File/length` bytes (it previously misread the length port pair, spraying up to 256 bytes over ROM code), and `write` keeps a single open stream per opened name — first write truncates (or appends when the append byte is 0x01), subsequent writes continue sequentially until the name changes or the device resets, instead of truncating on every call.

## [0.2.1] - 2026-11-28

## [0.2.0] - 2026-11-28

- `uxn_test` now also counts TAP lines a ROM prints to Console/write (0x18) (`1..N`, `ok`, `not ok`, `# diag`), merged with the AgentTest (0xd0) event log, so plain-TAP ROMs report assertions without the AgentTest device.
- The File device (0xa0/0xb0) now fires its `vector*` after a completed stat, delete, read or write operation (with re-entrancy guarding), per the Varvara device spec.
- The linter flags `@meta` blocks exceeding 256 bytes in app mode, and `lint()` now returns `{ violations, files, routines }` so `uxn_lint` reports the spec's `OK (N files, M routines checked)` summary.
- `uxn_ui_sim` metadata summary now includes the ROM name (first `@meta` line) and the metadata field count, plus metadata validation issues as `metaWarnings`.
- `uxn_inspect_rom` now fully validates ROM metadata per the Varvara metadata spec (wiki.xxiivv.com/site/metadata): header signature, metadata address bounds, version byte (warns when non-zero), NUL-terminated text, field count vs truncated field records, pointer fields (0x83 appicon, 0xa0 manifest, 0xf0 muxn) referencing rom-embedded data, and the 256-byte size limit — returning a structured `{ ok, errors, warnings }` validation report.
- `dumpCellGrid` normalizes inverted (selected) 8x8 cells to their non-inverted glyph so selection highlighting does not obscure text mapping.
- `skills/uxn-varvara/SKILL.md` now describes the built-in pure-JS assembler as the default engine instead of the external `uxnasm`.
- Integration tests that run on the built-in pure-JS assembler no longer skip when the external `uxnasm` toolchain is absent; the vendored opctest conformance suite (all 256 opcodes, lenient and strict modes) now runs in every default environment. Only the byte-identical uxnasm comparison tests still require the external toolchain.

## [0.1.0] - 2026-11-28

- Initial implementation of the pi-uxn harness: pure-JS Uxn CPU core (all 256 opcode forms with fault capture for stack underflow/overflow and cycle exhaustion), pluggable 16-port Varvara device bus with System, Console, Screen, Controller, Mouse, File, Datetime and the reserved AgentTest (0xd0) device.
- Screen device: dual-layer framebuffer, 1bpp/2bpp sprite blender with auto-advance, dirty/draw metrics, 8x8 cell grid extraction via 64-bit FNV-1a glyph hashing, and a zero-dependency indexed PNG encoder.
- File device: sandboxed to a configured workDir with chunked reads, Varvara-format directory listings and stat detail characters.
- AgentTest device (0xd0): TAP plan/assert events, stack mark/check leak detection, memory snapshots, and a probe port for dual-mode `tal/tap.tal`.
- Stage 1 assembler wrapper around external `uxnasm` with `.sym` symbol parsing; static Uxntal linter (stack signatures, zero-page rewinds, metadata header, module size, suspect jumps).
- Pi extension `index.js` registering `uxn_lint`, `uxn_test`, `uxn_ui_sim` and `uxn_inspect_rom` tools, the `uxn-varvara` skill, and a `*.tal` file-save hook that runs lint/assembly checks (and full tests for `*-test.tal`) automatically.
- Reusable `tal/tap.tal` TAP library (classic Uxntal, dual-mode) and `tal/manifest.tal` metadata template.
- node:test suites for the CPU core, devices and end-to-end integration; verified against the reference uxncli toolchain with the tally calculator ROM (byte-identical console output).
- Corrections after cross-checking against the live Varvara wiki, the vendored uxn2 core and tally's own expansion record: System/expansion bank fields are 16-bit page numbers (not single bytes), and Screen/auto in pixel mode advances x on bit 0 and y on bit 1 (swapped relative to sprite mode, matching uxnemu/uxn5).
- Zero-page addressing (LDZ/STZ) wraps at the 8-bit page boundary, matching the official opctest suite; a lenient CPU mode (`strict: false`) reproduces the reference core's silent circular stack wrap so the vendored 54K opctest.tal conformance fixture passes in full (all 256 opcodes, sentinel, stack/RAM/PC/zero-page/device/literal/jump wrap tests) with output identical to the reference uxncli. Strict mode still traps on stack faults and is the default for agent tooling; the assembler error parser now reads diagnostics from stdout as well as stderr (the newer uxnasm prints errors there).
- Stage 2: zero-dependency two-pass Uxntal assembler (`src/uxntal.js`) faithful to the reference uxnasm semantics — stream tokenization, macro bodies with C-compatible brace depth, `{}` lambda blocks, `/`-scoped sublabels, two-pass reference resolution with signed-byte range checks, trailing-zero ROM trimming, and the addr+NUL .sym layout. It is now the default `assemble()` engine (no external toolchain needed; `engine: 'uxnasm'` remains available), producing byte-identical ROM and .sym output with the reference binary on opctest.tal, screen.tal, smoke.tal and tally.tal, with a dedicated test suite (test/uxntal.test.js).
