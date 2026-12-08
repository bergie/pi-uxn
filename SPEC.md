pi-uxn — Agent-Native Uxn/Varvara Harness & Skill Specification
Status: Implementation Specification v1.1
Package: @meri-imperiumi/pi-uxn (pi-uxn)
License: EUPL-1.2
Language & Runtime: Vanilla ES Modules (JavaScript + JSDoc @ts-check), Node.js >= 22, zero runtime npm dependencies (excluding Pi host peer APIs)
1. Overview & Goals
pi-uxn is a Pi coding-harness extension and companion agent skill designed to make developing, linting, testing, and visually verifying Uxn/Varvara ROMs token-efficient and deterministic for LLM coding agents.
1.1 Core Design Objectives
 * Single-Turn Verification: Collapse assembling (.tal -> .rom + .sym), static linting, headless TAP testing, and UI simulation into structured Pi tool calls so the agent never burns turns parsing verbose shell output or simulating stacks in chain-of-thought.
 * Symbol-Aware Diagnostics: Map runtime faults (Working-stack underflow, Return-stack overflow, cycle budget exhaustion) directly to .sym routine names and source offsets, returning exact stack and zero-page snapshots.
 * Headless 8x8 Grid & Framebuffer Inspection: Simulate Varvara's Screen (0x20), Controller (0x80), Mouse (0x90), File (0xa0/0xb0), and Datetime (0xc0) devices headlessly. Return compact 40x30 ASCII/Unicode cell grids (at 320x240) by hashing drawn 8x8 tiles against glyph tables, avoiding vision-model round-trips while supporting optional 2-tone/4-color PNG or full-resolution netpbm export.
 * Reserved Device Instrumentation: Use Varvara's reserved device page 0xd0 (AgentTest) for zero-overhead TAP event logging, automatic subroutine stack-leak detection, and memory snapshots without polluting Console (0x10) streams.
 * Extensible Device Bus: Isolate Varvara device handlers behind a clean 16-byte page registration interface (0x00–0xf0) so Volvelle host bridges (e.g., /sys virtual filesystem or NoFlo/MicroFlo sidecar ports on 0xe0) can be mounted in Stage 2 without modifying the Uxn CPU core.
2. Package Architecture & File Layout
pi-uxn/
├── package.json              # EUPL-1.2, type: "module", pi extension manifest
├── tsconfig.json             # checkJs: true, noEmit: true, target: ES2023
├── index.js                  # Pi extension entrypoint (registers tools + file hooks)
├── src/
│   ├── cpu.js                # Pure Uxn 16-bit/8-bit stack VM (256 opcodes, 64KB RAM, WST/RST)
│   ├── devices.js            # Pluggable 16-port Varvara device bus & base device implementations
│   ├── screen.js             # Dual-layer (bg/fg) pixel framebuffer, sprite blender, 8x8 cell hash & PNG/netpbm encoders
│   ├── file.js               # Sandboxed Varvara File device (0xa0 & 0xb0) mapped to temp/project dir
│   ├── agent-device.js       # Reserved 0xd0 AgentTest device (TAP, stack-depth assertions, mem dump)
│   ├── uxntal.js             # Zero-dependency two-pass Uxntal assembler (default assemble() engine)
│   ├── assembler.js          # assemble() engine dispatch: built-in JS, external uxnasm, vendored drifblim ROM
│   ├── memmap.js             # Memory-map analysis over the assembler layout table (zp cells, regions, collisions)
│   ├── icn.js                # ASCII pixel grid <-> Uxn sprite bytes (ICN/CHR encode/decode)
│   ├── roms.js               # Toolchain ROM discovery (vendor/roms, PI_UXN_ROMS_DIR) + metadata validation
│   ├── clitool.js            # runCliRom: upstream uxn2 console CLI protocol driver
│   ├── toolchain.js          # uxnlin/uxnbal ROM runners + plain-text output parsers
│   └── linter.js             # Static Uxntal linter (stack signatures, zero-page rewinds, metadata header, file size)
├── scripts/
│   └── update-toolchain-roms.mjs  # npm run update-roms: refresh vendored ROMs from rabbits.srht.site
├── vendor/
│   └── roms/                 # Vendored upstream toolchain ROMs (drifblim, uxnbal, uxnlin)
├── tal/
│   ├── tap.tal               # Reusable TAP + 0xd0 instrumentation library (~include target)
│   └── manifest.tal          # Reference Varvara application manifest template
├── skills/
│   └── uxn-varvara/
│       ├── SKILL.md          # Compact LLM reference (opcodes, ports, 320x240 keyboard-first rules)
│       └── references/
│           └── varvara.md    # Full Varvara device reference (80K), condensed from the wiki spec
└── test/
    ├── cpu.test.js           # node:test opcode & stack edge-case suite
    ├── devices.test.js       # Screen, File, Controller, and 0xd0 AgentTest suite
    └── integration.test.js   # End-to-end assemble -> lint -> TAP -> UI grid simulation tests

3. Uxn CPU Core (src/cpu.js)
The CPU core implements the complete Uxn virtual machine specification with deterministic cycle accounting and trap capture.
3.1 Memory & Registers
 * Main Memory (ram): 16 banks of Uint8Array(65536) (1 MB total, matching the Varvara 80K+ bank model). ROMs load at 0x0100; ordinary opcodes address bank 0 (addresses wrap at 0x10000), while System/expansion and the File device may reach the other banks.
 * Device Memory (dev): Uint8Array(256) (0x00–0xff), partitioned into 16 devices of 16 bytes each.
 * Working Stack (wst): Uint8Array(256) + uint8 pointer; holds at most 255 bytes, a push beyond that raises WST_OVERFLOW instead of wrapping.
 * Return Stack (rst): same shape and overflow rule; pushes raise RST_OVERFLOW.
 * Program Counter (pc): uint16, initialized to 0x0100 on reset.
3.2 Instruction Execution & Traps
 * Implements all 32 base instructions (BRK, INC, POP, NIP, SWP, ROT, DUP, OVR, EQU, NEQ, GTH, LTH, JMP, JCN, JSR, STH, LDZ, STZ, LDR, STR, LDA, STA, DEI, DEO, ADD, SUB, MUL, DIV, AND, ORA, EOR, SFT) across all mode flag combinations:
   * Bit 5 (0x20): Short mode (2) — 16-bit big-endian operands.
   * Bit 6 (0x40): Return mode (r) — swaps active stack (wst <-> rst).
   * Bit 7 (0x80): Keep mode (k) — reads operands without decrementing stack pointer; results push on top.
   * Special literal opcodes: LIT (0x80), LIT2 (0xa0), LITr (0xc0), LIT2r (0xe0), JCI (0x20), JMI (0x40), JSI (0x60).
 * Arithmetic semantics: unsigned operands; results masked to operand width; DIV by zero yields 0 (matching the current Uxn core, not a fault).
 * Zero-page wrapping: LDZ/STZ (and LDR/STR relative to pc, and DEI/DEO across the device page) wrap their address arithmetic at the page boundary — STZ2 at 0xff writes hi to 0xff and lo to 0x00. This is what the official opctest suite (wiki.xxiivv.com/etc/opctest.tal.txt) verifies; the suite is vendored as test/fixtures/opctest.tal and run in lenient mode as a conformance test.
 * Vector Invocation (evalVector(addr, maxCycles)):
   * Executes from addr until BRK (0x00), System/state (0x0f) non-zero exit, stack fault, or maxCycles exhaustion (default 1_000_000 cycles per vector call). On a clean BRK the stack pointers are restored to their entry values, matching the reference Uxn core, so vectors are stack-balanced by construction; leaks within a vector are caught by the AgentTest stack mark/check instead.
   * Trap Object: On fault (WST_UNDERFLOW, WST_OVERFLOW, RST_UNDERFLOW, RST_OVERFLOW, CYCLE_LIMIT), execution halts immediately and returns { ok: false, fault, pc, opcode, wst, rst, cycleCount } without throwing an unhandled JS exception.
   * Benign-idiom carve-out: a top-level vector entered directly (no JSI return address) may end in JMP2r; the reference VM wraps the empty-rst pop to stack[0xfe..ff] and jumps there. When the landing byte is a BRK this is reproduced as a clean halt instead of an RST_UNDERFLOW fault; any other landing address faults.
4. Varvara Device Bus & Implementations (src/devices.js)
4.1 Pluggable Device Bus Interface
Each 16-byte device page (0x00, 0x10, ..., 0xf0) binds a handler object implementing:
/**
 * @typedef {Object} VarvaraDevice
 * @property {string} name
 * @property {(port: number, val: number) => void} [deo] - Called after byte is written to dev[base + port]
 * @property {(port: number) => number} [dei] - Called before byte is read from dev[base + port]; returns value
 * @property {() => void} [reset] - Called on VM reset
 */

 * Stage 1 Allocations: 0x00 System, 0x10 Console, 0x20 Screen, 0x80 Controller, 0x90 Mouse, 0xa0 File1, 0xb0 File2, 0xc0 Datetime, 0xd0 AgentTest.
 * Stage 2 / Volvelle Reservation: Pages 0x30–0x70 and 0xe0–0xf0 default to passive memory-backed ports with an attachDevice(pageBase, handler) registration method so Volvelle's /sys namespace or NoFlo/MicroFlo bridge can be attached later without altering cpu.js.
4.2 Standard Varvara Devices (Stage 1)
 * System (0x00–0x0f) (real Varvara layout, not the SPEC draft's shifted one):
   * 0x02/0x03: expansion* — points at an operation record: op byte, then fill 0x00 (length*, bank*, addr*, value*) or cpyl 0x01 / cpyr 0x02 (length*, src bank*, src addr*, dst bank*, dst addr*); bank fields are 16-bit page numbers, copies are clamped to the 64 KB bank end, cpyr copies last byte first for overlapping regions.
   * 0x04/0x05: wst / rst port view (Varvara 79K stock: DEI reports the vector-entry depth — the core runs stack ops on an internal pointer copy and restores them at BRK, so the live in-vector depth is never exposed; a rewind DEO updates only this port view, never the running stacks). The harness's strict-mode faults, AgentTest leak checks and debug snapshots read the live pointers directly — tooling views, not ROM-visible behavior.
   * 0x06/0x07: metadata* address storage (verified against ROM header convention ;meta #06 DEO2 at 0x0100).
   * 0x08–0x0d: System RGB color nibbles (r*, g*, b*).
   * 0x0e: debug — writing non-zero captures an immediate stack + zero-page snapshot into the diagnostic trace log.
   * 0x0f: state — writing non-zero halts VM execution and sets exit code (val & 0x7f).
 * Console (0x10–0x1f):
   * 0x10/0x11: vector*.
   * 0x12: read (fed via sendConsoleInput(bytes, type)).
   * 0x17: type (0x01 stdin, 0x02 argument, 0x03 spacer, 0x04 arg-end).
   * 0x18/0x19: write (stdout) / error (stderr) buffered as UTF-8/byte arrays.
 * Screen (0x20–0x2f) (src/screen.js):
   * 0x20/0x21: vector*.
   * 0x22/0x23: width* (default 320, writable unless lockSize: true is passed to simulate fixed hardware like the T-Deck Max).
   * 0x24/0x25: height* (default 240, writable unless lockSize: true).
   * 0x26: auto byte — bits 7-4 are the sprite count minus one (0 = draw one, 0xf = sixteen); bit 0x01 advances y by 8 per sprite during the run and x by 8 afterwards (column mode), bit 0x02 advances x per sprite and y afterwards (row mode), bit 0x04 advances addr* by 8 (1bpp) or 16 (2bpp) per sprite. This matches the uxnemu/uxn5 implementations; note the wiki text swaps the downward/addr bit positions, so ROMs must be verified against implementations, not the wiki table.
   * 0x28/0x29: x* (signed 16-bit).
   * 0x2a/0x2b: y* (signed 16-bit).
   * 0x2c/0x2d: addr*.
   * 0x2e: pixel — plots single pixel or fills quadrant on background (bit 6 = 0) or foreground (bit 6 = 1) layer with color 0..3.
   * 0x2f: sprite — blits 1bpp (bit 7 = 0) or 2bpp (bit 7 = 1) 8x8 tile from addr* with flip X (bit 4), flip Y (bit 5), layer (bit 6), and 16-entry color blending lookup table (val & 0x0f). Blend colors divisible by 5 (0, 5, a, f) leave color-0 pixels transparent; the foreground layer treats color 0 as transparent.
   * Dirty & Frame Metrics: Tracks dirtyPixelCount and drawOpsCount per Screen/vector* invocation so the harness can assert that idle frames perform zero redundant drawing.
   * 8x8 Cell Grid Extraction (dumpCellGrid(glyphMap)): Divides the composited width x height framebuffer into (width / 8) x (height / 8) cells (40x30 at 320x240). Computes a 64-bit FNV-1a hash of each 8x8 cell's 2-bit pixel pattern (normalizing inverted selection cells by mapping (c ^ 1) or background/foreground contrast) and maps known glyph hashes to UTF-8 characters, unknown non-blank tiles to ▪, and blank cells to spaces.
   * 2-Tone / 4-Color PNG Export (toPngBuffer(mode)): Zero-dependency uncompressed/zlib (node:zlib deflateSync) PNG encoder supporting 'theme' (4-color RGB from System 0x08–0x0d or .theme file) and 'monochrome' (colors 0,2 -> #000000, 1,3 -> #ffffff). A 12-char hex themeHex overrides the palette in either mode.
   * Full-Resolution netpbm Export (toPpmBuffer(mode)): Binary PPM (P6, maxval 255) of the composited screen — an ASCII header followed by raw RGB bytes, trivially decodable by agent scripts without a zlib/chunk parser; shares resolvePalette() (themeHex / monochrome / device palette) with the PNG encoder.
 * Controller (0x80–0x8f):
   * 0x80/0x81: vector*.
   * 0x82: button bitmask (0x01 Ctrl/A, 0x02 Alt/B, 0x04 Shift/Select, 0x08 Home/Start, 0x10 Up, 0x20 Down, 0x40 Left, 0x80 Right).
   * 0x83: key ASCII byte (automatically cleared to 0x00 after Controller/vector* returns, matching Varvara spec).
 * Mouse (0x90–0x9f):
   * 0x90/0x91: vector*, 0x92/0x93: x*, 0x94/0x95: y*, 0x96: state button bitmask, 0x9a/0x9b: scrollx*, 0x9c/0x9d: scrolly*.
 * File1 (0xa0–0xaf) & File2 (0xb0–0xbf) (src/file.js):
   * Implements vector*, success*, stat*, delete, append, name*, read*, write*.
   * Strictly sandboxed to a configured workDir (rejecting .. path traversal outside workDir by returning success* = 0). Supports directory listing in Varvara format (<4-char-size-or-----> \t <name>[/] \n).
   * stat writes exactly File/length detail characters (hex size, `----` for directories, `!!!!` for missing entries).
   * write keeps one open stream per opened name: the first write truncates (`wb`) or appends (`ab`) depending on the append byte, and subsequent writes continue sequentially until the name changes or the device resets — verified against the upstream drifblim/uxnbal/uxnlin console ROMs.
 * Datetime (0xc0–0xcf):
   * Exposes year*, month, day, hour, minute, second, dotw, doty*, isdst from a deterministic injectable clock (fixedTimestamp option or Date.now()).
4.3 Reserved AgentTest Device (0xd0–0xdf) (src/agent-device.js)
Provides structured, zero-boilerplate testing and stack-hygiene verification for ROMs and tap.tal:
| Port | Name | Size | Direction | Semantics |
|---|---|---|---|---|
| 0xd0 | plan | 2 (*) | Write | Declares expected TAP test count N (1..N). |
| 0xd2 | assert | 1 | Write | The written byte is the flag (DEO pops its operands before handlers run, so it cannot pop the WST top; ROMs write `flag #d2 DEO`): non-zero logs ok with message at msg*; zero logs not ok with current pc, resolved symbol, and WST/RST dump. |
| 0xd3 | stack_mark | 1 | Write | Pushes current (wst.ptr, rst.ptr) onto an internal shadow expectation stack. |
| 0xd4 | stack_check | 1 | Write | Pops shadow expectation (expWst, expRst) and verifies wst.ptr === expWst + signedDelta and rst.ptr === expRst (where written byte val is signed int8 net WST delta). Logs a STACK_LEAK failure if mismatched. |
| 0xd6 | msg | 2 (*) | Write | Sets RAM address of null-terminated diagnostic/test label string used by assert and stack_check. |
| 0xd8 | snap_addr | 2 (*) | Write | Start RAM address for memory snapshot. |
| 0xda | snap_len | 2 (*) | Write | Byte length (1..256); writing triggers a hex + ASCII memory snapshot entry in the tool output. |
| 0xdf | done | 1 | Write | Finalizes TAP run: checks executed count against plan, halts VM cleanly with exit code 0 if all assertions & stack checks passed, or 1 if any failed. |
5. Assembler & Static Linter (src/assembler.js, src/linter.js)
5.1 Assembler Interface (src/assembler.js)
 * `assemble(entryPath, options)` dispatches between three engines returning the same structured { ok, romPath, romBytes, symbols, errors } shape:
   * `engine: 'js'` (default): the built-in pure-JS assembler (src/uxntal.js, byte-identical to the reference tool on the opctest conformance suite).
   * `engine: 'uxnasm'`: the external uxnasm binary via node:child_process (execFile), located via the explicit option, then the PI_UXN_UXNASM environment variable, then `uxnasm` on PATH.
   * `engine: 'drifblim'`: the vendored upstream drifblim ROM run on the built-in VM through runCliRom (see 5.3), reading the source and writing the .rom/.sym pair through the File device sandbox rooted at the entry file's directory (drifblim's working-directory include resolution), then moving the outputs to the requested romPath. A `.drifblim` project file in the source directory takes precedence over the console arguments, matching upstream.
 * Automatically reads the companion <out.rom>.sym symbol file generated by uxnasm/drifblim into a sorted Map<number, string> (address -> label) for runtime fault symbolication and dumpCellGrid glyph extraction (e.g., auto-discovering @font or @atkinson sprite tables when present). Sym format: for each label, a big-endian 16-bit address followed by the NUL-terminated label name (drifblim emits the same format).
 * Returns structured { ok: boolean, romPath, romBytes, symbols, errors: Array<{ file, line, message }> }.
5.2 Static Pre-Assembly Linter (src/linter.js)
Walks the entry .tal file and all transitively ~included files before invoking the assembler, returning structured warnings and errors:
 * MISSING_STACK_SIGNATURE (error/warn): Every top-level @routine label (excluding pure data labels followed immediately by literal bytes/strings/raw hex without instructions) must declare a stack comment containing -- (or -> for vector-style routines). The comment may sit on the label line, on up to two preceding lines, or on the following lines before the first instruction.
 * ZERO_PAGE_REWIND (error): Flags any |00 or |00xx padding directive appearing after |0100 has been entered.
 * MISSING_METADATA_HEADER (warn, when mode: 'app'): Verifies that the first instruction at |0100 is ;meta #06 DEO2 (producing byte sequence a0 hb lb 80 06 37) and that @meta is <= 256 bytes.
 * MODULE_TOO_LARGE (warn): Flags any single .tal file exceeding 200 non-blank lines, encouraging ~include modularization.
 * SUSPECT_REL_JUMP (warn): Flags ,&label JCN patterns where ?&label is the canonical Uxntal relative conditional jump.

5.3 Upstream Toolchain ROMs (src/roms.js, src/clitool.js, src/toolchain.js)
The upstream toolchain builds by Devine Lu Linvega (drifblim assembler, uxnbal stack validator, uxnlin pattern linter, MIT) are vendored under vendor/roms/ and executed on the built-in VM instead of being ported to JavaScript, so staying current with upstream is a ROM swap:
 * src/roms.js: findToolchainRom(name) resolves an explicit path, then the PI_UXN_ROMS_DIR environment variable, then vendor/roms/; hasMetadataHeader validates the a0 hb lb 80 06 37 header. `npm run update-roms` re-downloads all three from rabbits.srht.site and atomically replaces validated copies.
 * src/clitool.js: runCliRom(machine, romBytes, args) boots a console tool ROM following the upstream uxn2 CLI protocol — Console/type (0x17) is set to 1 before the first eval when arguments follow (tool ROMs use it to skip usage/interactive modes), argument characters arrive with type 0x2, `\n` separators with type 0x3 and the final `\n` with type 0x4, and the tool halts itself through System/state.
 * src/toolchain.js: runUxnlin/runUxnbal run the ROMs against an entry file (File device rooted at the entry file's directory) and parse their plain-text output into structured results. uxnlin reports through Console/write: `-- {pattern} "{suggestion}", in {scope}, at {file}:{line}` plus a `Linted {file} with {N} tokens, {M} warnings.` summary when there are warnings. uxnbal reports through Console/error: `-- {issue}` lines (e.g. `Imbalance: @main <rst>(+2) in BRK`) and/or `Balanced {file} with {P}/{T} validated, {D} definitions, {W} warnings.` Both results carry an available flag so callers degrade gracefully when the ROMs are not vendored.
6. Pi Extension Tools & Lifecycle Hooks (index.js)
When loaded by Pi, pi-uxn registers six tools and an optional auto-check hook.
6.1 Registered Tools
1. uxn_lint
 * Input: { entryFile: string, mode?: 'app' | 'lib', upstream?: boolean, map?: boolean, signatures?: boolean }
 * Behavior: Runs static analysis across entryFile and its ~include tree. Unless upstream: false, additionally runs the vendored uxnlin and uxnbal ROMs on the built-in VM (see 5.3). When the source assembles, runs whole-program stack-effect inference over the ROM and memory-layout analysis over the assembler's layout table; layout findings are always reported (RAM_ROM_COLLISION, RESERVATION_OVERLAP, ZP_DEVICE_PAGE, DOT_LABEL_FAR warnings), the full map and the signature sheet are opt-in.
 * Output: Compact JSON/text report of violations (file:line [RULE] message) or "OK (N files, M routines checked)", followed by one `uxnlin: ...` / `uxnbal: ...` line per upstream finding (or `uxnlin: OK` / `uxnbal: OK (... validated ...)` summaries, or a not-vendored note); with map: true, a memory-map block (zero-page cells with sizes, free ranges below 0xd0, regions above the program band, ROM footprint of 65280); with signatures: true, an `@label ( before -- after )` sheet grouped by file.
2. uxn_test
 * Input: { entryFile: string, workDir?: string, maxCycles?: number }
 * Behavior:
   * Runs uxn_lint (halts early if fatal lint errors exist).
   * Assembles entryFile via uxnasm and loads .sym.
   * Executes 0x0100 in the headless Uxn VM with AgentTest (0xd0) active.
   * Captures both 0xd0 structured events and standard Console/write (0x18) TAP lines (1..N, ok, not ok, # diag).
 * Output:
   * On pass: Minimal summary (PASS: N assertions, M stack leaks, C cycles) + any explicit 0xda memory snapshots.
   * On failure: Exact failing assertion/fault, resolved symbol (@routine+&sub +0x04), WST hex bytes, RST hex bytes, and zero-page (0x00–0x3f) non-zero dump.
3. uxn_ui_sim
 * Input:
   /**
 * @typedef {Object} UiSimInput
 * @property {string} entryFile
 * @property {number} [width=320]
 * @property {number} [height=240]
 * @property {boolean} [lockSize=true] - Simulates fixed hardware screen (e.g., T-Deck Max)
 * @property {boolean} [monochrome=false] - Evaluates 2-tone legibility (colors 0,2=black; 1,3=white)
 * @property {string} [themeHex] - Optional 12-char hex string (6 bytes) overriding .theme
 * @property {Array<
 *   | { type: 'key', char?: string, key?: number, button?: number }
 *   | { type: 'mouse', x: number, y: number, state?: number }
 *   | { type: 'resize', width: number, height: number }
 *   | { type: 'frames', count: number }
 * >} [events=[]]
 * @property {string} [fontSymbol] - Optional .sym label of 8x8 1bpp font table for ASCII grid mapping
 * @property {string} [pngOutPath] - Optional path to write PNG screenshot
 * @property {string} [ppmOutPath] - Optional path to write a full-resolution binary netpbm (PPM P6) screenshot
 * @property {string} [workDir]
 */

 * Behavior:
   * Boots the ROM at 0x0100, verifies ;meta #06 DEO2 registration, and runs initial Screen/vector*.
   * Replays events sequentially, invoking Controller/vector*, Mouse/vector*, and Screen/vector* per step.
   * Runs 3 idle Screen/vector* ticks after the last event and records idleDrawOps (flagging a warning if idleDrawOps > 0, enforcing battery/e-ink no-redraw-when-idle discipline).
   * Renders the (width/8) x (height/8) character grid (40x30 at 320x240) and optional PNG/netpbm screenshots.
 * Output:
   * Metadata summary (name, fields, actualSize, idleDrawOps).
   * Framed 40x30 ASCII/Unicode screen grid (only ~1.3 KB / ~350 tokens).
   * Optional PNG/PPM path confirmation.
4. uxn_run
 * Input: { entryFile: string, args?: string[], stdin?: string, workDir?: string, maxCycles?: number, dumpStacks?: boolean, dumpDevices?: boolean, dumpFiles?: boolean, dumpMemory?: string[] }
 * Behavior: Assembles entryFile (or loads a `.rom` directly, reading a sibling `.sym` when present) and runs it headlessly with stock-emulator semantics (no AgentTest device). Console input follows the uxn2 CLI convention — Console/type = has_args before boot, stdin bytes as type 1, then arguments as types 2/3/4 delivered unconditionally — and dumps state at halt/fault.
 * Output: Status line (OK/FAIL + HALT exit=N or FAULT or RUNNING, cycles), fault with resolved symbol, stdout/stderr, and the requested dumps: WST/RST hex + zero page (dumpStacks), non-zero device ports per page (dumpDevices), live RAM regions as `0xADDR (symbol): bytes` — entries are `0xADDR[:len]` or `@name[:len]`, memory addresses not ROM file offsets (dumpMemory), and the File-device operation trace op/ok/bytes/path (dumpFiles).
5. uxn_sprite
 * Input: { mode: 'encode' | 'decode', pixels?: string[], data?: string, file?: string, bpp?: 1 | 2, columns?: number }
 * Behavior: Mirrors the VM's sprite blender bit-for-bit: 1bpp tiles are 8 row bytes (bit 7 leftmost); 2bpp tiles are 16 bytes as plane-separated halves (bytes 0-7 low plane, 8-15 high plane). Encode validates pixel chars (`.`/`#` for 1bpp, `.`/`-`/`+`/`#` for 2bpp) and widths as multiples of 8; grids taller/wider than a tile split into row-major tiles. Decode takes a hex string (separators tolerated) or a raw .icn/.chr file and renders ASCII grids.
 * Output: Per-tile hex with coordinates, a paste-ready byte block (encode), or ASCII grids plus per-tile hex (decode).
6. uxn_inspect_rom
 * Input: { romPath: string }
 * Behavior: Parses the static ROM binary without executing it, validating the a0 hb lb 80 06 37 header signature, extracting the @meta text lines, version byte, field tags (0x56 Varvara version, 0x83 24x24 icon, 0xa0 manifest, 0xf0 muxn), and icon dimensions.
6.2 Automatic File-Save Feedback Hook
 * Subscribes to Pi's file-write/edit lifecycle event for *.tal files.
 * When a *-test.tal file is edited, automatically runs uxn_test and appends failures directly to the tool result so the agent fixes stack or syntax errors without spending an extra turn deciding to run tests.
 * When a non-test *.tal module is edited, automatically runs uxn_lint + uxnasm assembly check and injects any error line immediately.
7. Reusable tal/tap.tal & Companion Skill (skills/uxn-varvara/SKILL.md)
7.1 tal/tap.tal Contract
Ships a Uxntal library providing zero-boilerplate wrappers over 0xd0 (AgentTest) with fallback to standard Console/write (0x18) when run under vanilla uxncli. Mode is auto-detected by tap-init via a probe port (DEI 0xd1 returns 0xd0 when the harness is attached). The library pads itself to |2000 and uses absolute addressing, so it can be ~included after the rom's own code; labels are tap/* prefixed and helpers are tap-put* / tap-puts:
 * @tap-init ( -- ) — detect mode, zero counters
 * @tap-plan ( count* -- )
 * @tap-ok ( flag^ msg* -- ) — msg* is the top short, flag the byte under it (call as `flag ;msg tap-ok`)
 * @tap-is ( actual* expected* msg* -- )
 * @tap-diag ( msg* -- )
 * @tap-mark ( -- ) & @tap-check ( delta^ -- ) (wraps 0xd3/0xd4 stack-depth verification; console mode is a no-op)
 * @tap-done ( -- ) — AgentTest mode writes 0xdf; console mode prints 1..N when unplaned and exits via System/state 0x80/0x81
7.2 skills/uxn-varvara/ Contents
Loaded into Pi context when working with .tal files (kept under 1,800 tokens):
 * Varvara Port Quick-Reference Table: Exact byte offsets for 0x00 System, 0x10 Console, 0x20 Screen, 0x80 Controller, 0x90 Mouse, 0xa0/0xb0 File, 0xc0 Datetime, and 0xd0 AgentTest.
 * Uxntal Footgun Guardrails: ?&label vs ,&label, STH/STHr symmetry before JMP2r, DEO2 vs DEO port widths, zero-page placement before |0100, and ;meta #06 DEO2 first-instruction requirement.
 * Console Tool ROM Protocol: the upstream uxn2 CLI conventions (Console/type = has_args before boot; argument types 0x2/0x3/0x4) so agent-written console tools work under both uxncli and the harness.
 * Small-Screen & E-Ink Conventions: 320x240 (40x30 grid) floor, runtime Screen/width & Screen/height readback, dirty-flag redraw gating, 2-tone legibility (0,2 vs 1,3), and Maildir-style plain-text storage under File.
 * Workflow Protocol: Use uxn_test for model/parser modules via tap.tal, uxn_run for probes and non-TAP ROMs (console/graph/kernel), uxn_ui_sim for 320x240 keyboard-first layout verification, and uxn_sprite for all .chr/.icn glyph generation and inspection; fix uxnlin/uxnbal findings from uxn_lint before assembling.
 * Bundled Reference: references/varvara.md holds the full Varvara device reference (80K, condensed from the wiki spec) for when the compact table is not enough.
8. Implementation Milestones & Verification (node:test)
 * Milestone 1 — CPU & Core Devices (src/cpu.js, src/devices.js, src/file.js):
   * Verify all 256 opcode variants, keep/short/return stack semantics, wrap-around behavior, and System/expansion (fill/cpyl/cpyr) using node:test against reference Uxn opcode test vectors.
 * Milestone 2 — Screen Renderer & Grid Hasher (src/screen.js):
   * Verify 1bpp/2bpp sprite blitting, flipping, 16-entry color blending, two-layer compositing, monochrome fallback mapping, 40x30 cell grid extraction, and PNG/PPM output.
 * Milestone 3 — Assembler, Linter & 0xd0 AgentTest (src/assembler.js, src/linter.js, src/agent-device.js, tal/tap.tal):
   * Verify uxnasm + .sym symbolication, stack-leak detection via 0xd3/0xd4, and static lint rules.
 * Milestone 4 — Pi Extension & Skill Integration (index.js, skills/uxn-varvara/SKILL.md):
   * Wire Pi tool schemas, *.tal post-edit hook, and verify end-to-end agent workflow against a reference 320x240 keyboard-first sample ROM.
 * Milestone 5 — Upstream Toolchain ROMs (src/roms.js, src/clitool.js, src/toolchain.js, vendor/roms):
   * Verify the vendored drifblim/uxnbal/uxnlin ROMs run on the built-in VM (console CLI protocol, File streaming), produce structured findings, and that the drifblim engine's ROM output is byte-identical with the built-in JS assembler on shared fixtures.
 * Stage 2 Roadmap — Pure-JS Assembler & Volvelle Host Bridge:
   * [done] Zero-dependency two-pass Uxntal assembler shipped in src/uxntal.js and wired as the default assemble() engine; byte-identical ROM and .sym output with the reference uxnasm on opctest.tal, screen.tal, smoke.tal and tally.tal.
   * [done] Upstream toolchain ROMs (drifblim, uxnbal, uxnlin) vendored and wired into uxn_lint and the assemble() engines, refreshed via npm run update-roms.
   * [open] Mount Volvelle host devices (/sys virtual FS + MicroFlo/NoFlo sidecar ports on 0xe0).
