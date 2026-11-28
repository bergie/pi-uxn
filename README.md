# pi-uxn

[Pi](https://github.com/badlogic/pi-mono) extension for developing Uxn/Varvara ROMs: it gives the coding agent structured, single-turn tools to assemble, lint, headlessly test and visually verify `.tal` sources — no shell parsing, no vision model, no external emulator needed at runtime.

## What it does

The extension registers four agent tools:

- **uxn_lint** — statically lints a `.tal` file and its `~include` tree: stack signatures, zero-page placement, metadata header, module size, suspicious jumps.
- **uxn_test** — lints, assembles and headlessly executes a test ROM. Captures TAP assertions, stack-leak checks and memory snapshots from the reserved AgentTest device (0xd0); on failure returns the exact fault with resolved symbol, stack dumps and zero page.
- **uxn_ui_sim** — runs a screen ROM headlessly, replays scripted key/mouse/frame events, and returns the screen as a compact 40x30 character grid (8x8 cell hashing against the ROM font), with idle-redraw metrics and optional PNG screenshot.
- **uxn_inspect_rom** — parses an assembled `.rom` without running it: validates the Varvara metadata header and extracts the manifest text, version and field tags.

It also contributes the `uxn-varvara` skill (a compact opcode/port reference for the agent) and hooks file saves: every written `.tal` is linted and assembled immediately, and `*-test.tal` files get a full headless test run.

## How it works

Everything is implemented in vanilla JavaScript with zero runtime npm dependencies:

- `src/cpu.js` — complete Uxn VM (all 256 opcode forms) with deterministic cycle accounting and trap capture
- `src/devices.js`, `src/screen.js`, `src/file.js`, `src/agent-device.js` — Varvara device bus with System, Console, Screen (dual-layer framebuffer, sprite blender, PNG encoder), Controller, Mouse, File (sandboxed) and Datetime devices, plus the reserved AgentTest device for TAP instrumentation
- `src/uxntal.js` — zero-dependency two-pass Uxntal assembler, byte-identical with the reference `uxnasm` (an `engine: 'uxnasm'` wrapper remains available)
- `src/linter.js` — static Uxntal linter
- `tal/` — reusable TAP library (`tap.tal`) and manifest template for your own ROM projects

See `SPEC.md` for the full design and implementation details.

## Installation

Install it as a Pi package from npm, git or a local path:

```sh
pi install npm:@meri-imperiumi/pi-uxn
pi install git:github.com/meri-imperiumi/pi-uxn
pi install ./pi-uxn
```

Pi discovers the extension and the bundled skill via the `pi.extensions` field in `package.json`.

## Development

```sh
npm test      # node:test suites (CPU, devices, integration, assembler)
npm run check # TypeScript checking of JSDoc-annotated sources
npm run format
```

## License

EUPL-1.2
