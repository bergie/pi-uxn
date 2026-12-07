// SPDX-License-Identifier: EUPL-1.2
// @ts-check
/**
 * pi-uxn — Pi extension entrypoint.
 *
 * Registers four agent tools (uxn_lint, uxn_test, uxn_ui_sim,
 * uxn_inspect_rom), contributes the uxn-varvara skill, and adds a
 * file-save hook that checks *.tal modules and runs test ROMs the
 * moment they are written.
 */
import { Type } from "typebox";
import { lint } from "./src/linter.js";
import { stackLintSource } from "./src/stacklint.js";
import { runTests, uiSim, lintPass } from "./src/runner.js";
import { inspectRom } from "./src/inspector.js";
import { runUxnlin, runUxnbal } from "./src/toolchain.js";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * Minimal structural type for the Pi extension API surface we use.
 * @typedef {Object} ExtensionAPI
 * @property {(tool: {name: string, label: string, description: string, parameters: Object, execute: (toolCallId: string, params: any, signal?: AbortSignal, onUpdate?: (d: unknown) => void, ctx?: unknown) => Promise<{content: Array<{type: string, text: string}>, details?: Object}>}) => void} registerTool
 * @property {(name: string, options: Object) => void} [registerCommand]
 * @property {(event: string, handler: (event: any, ctx: any) => Promise<any> | any) => void} on
 */

/**
 * Format a lint result compactly.
 * @param {import('./src/linter.js').LintViolation[]} violations
 * @returns {string}
 */
function formatLint(violations) {
  if (violations.length === 0) return "OK";
  return violations
    .map((v) => `${v.file}:${v.line} [${v.rule}] ${v.message}`)
    .join("\n");
}

/**
 * Render the upstream (ROM-based) linter results as report lines.
 * @param {ReturnType<typeof runUxnlin>} uxnlin
 * @param {ReturnType<typeof runUxnbal>} uxnbal
 * @returns {string[]}
 */
function formatUpstream(uxnlin, uxnbal) {
  const lines = [];
  if (!uxnlin.available && !uxnbal.available) {
    lines.push(
      "upstream linters not vendored (npm run update-roms to fetch them)",
    );
    return lines;
  }
  if (!uxnlin.available) {
    lines.push("uxnlin: not vendored (npm run update-roms)");
  } else if (uxnlin.fault) {
    lines.push(
      `uxnlin: fault ${uxnlin.fault.fault}${uxnlin.fault.symbol ? ` (${uxnlin.fault.symbol})` : ""}`,
    );
  } else if (uxnlin.warnings.length === 0) {
    lines.push(
      `uxnlin: OK${uxnlin.summary ? ` (${uxnlin.summary.tokens} tokens)` : ""}`,
    );
  } else {
    for (const w of uxnlin.warnings) {
      lines.push(`uxnlin: -- ${w.text}, in ${w.scope}, at ${w.file}:${w.line}`);
    }
  }
  if (!uxnbal.available) {
    lines.push("uxnbal: not vendored (npm run update-roms)");
  } else if (uxnbal.fault) {
    lines.push(
      `uxnbal: fault ${uxnbal.fault.fault}${uxnbal.fault.symbol ? ` (${uxnbal.fault.symbol})` : ""}`,
    );
  } else if (uxnbal.issues.length === 0) {
    lines.push(
      `uxnbal: OK${uxnbal.summary ? ` (${uxnbal.summary.validated}/${uxnbal.summary.total} validated, ${uxnbal.summary.definitions} definitions)` : ""}`,
    );
  } else {
    for (const issue of uxnbal.issues) {
      lines.push(`uxnbal: -- ${issue}`);
    }
    if (uxnbal.summary) {
      lines.push(
        `uxnbal: Balanced ${uxnbal.summary.file} with ${uxnbal.summary.validated}/${uxnbal.summary.total} validated, ${uxnbal.summary.definitions} definitions, ${uxnbal.summary.warnings} warnings`,
      );
    }
  }
  return lines;
}

/** @param {ExtensionAPI} pi */
export default function (pi) {
  pi.registerTool({
    name: "uxn_lint",
    label: "Uxn Lint",
    description:
      "Statically lint a .tal file and its ~include tree: stack signatures, zero-page placement, metadata header, module size, suspicious jumps. If the source assembles, also runs whole-program stack-effect inference over the ROM (UNDERFLOW, SIGNATURE_MISMATCH, FLAG_HIGH_BYTE, INDIRECT_CALL). Also runs the vendored upstream ROM linters on the built-in VM: uxnlin (redundant/unsafe pattern rules) and uxnbal (declared stack effects vs actual routine balance). Run this before assembling.",
    parameters: Type.Object({
      entryFile: Type.String({ description: "Path to the entry .tal file" }),
      mode: Type.Optional(
        Type.Union([Type.Literal("app"), Type.Literal("lib")], {
          description:
            "'app' also checks the Varvara metadata header (default: lib)",
        }),
      ),
      upstream: Type.Optional(
        Type.Boolean({
          description:
            "Also run the vendored uxnlin/uxnbal ROMs on the VM (default true)",
        }),
      ),
    }),
    async execute(
      /** @type {string} */ _toolCallId,
      /** @type {any} */ params,
    ) {
      const result = await lint(params.entryFile, {
        mode: params.mode ?? "lib",
      });
      const violations = result.violations;
      const errors = violations.filter((v) => v.severity === "error").length;
      /** @type {{uxnlin: unknown, uxnbal: unknown} | null} */
      let upstream = null;
      /** @type {string[]} */
      let upstreamLines = [];
      if (params.upstream !== false) {
        const uxnlin = runUxnlin(params.entryFile);
        const uxnbal = runUxnbal(params.entryFile);
        upstream = { uxnlin, uxnbal };
        upstreamLines = formatUpstream(uxnlin, uxnbal);
      }
      const headerParts = [
        violations.length === 0
          ? `OK (${result.files} ${result.files === 1 ? "file" : "files"}, ${result.routines} ${result.routines === 1 ? "routine" : "routines"} checked)`
          : formatLint(violations),
      ];
      // whole-program stack-effect inference over the assembled ROM
      // (skipped when the source does not assemble — the assembler's
      // own errors are reported by uxn_test)
      /** @type {import('./src/stacklint.js').StackLintResult | null} */
      let stack = null;
      try {
        stack = await stackLintSource(params.entryFile);
      } catch {
        stack = null;
      }
      if (stack && stack.violations.length > 0) {
        const fmt = stack.violations
          .map((v) => `${v.file}:${v.line} [${v.rule}] ${v.message}`)
          .join("\n");
        headerParts.push(fmt);
      }
      return {
        content: [
          { type: "text", text: [...headerParts, ...upstreamLines].join("\n") },
        ],
        details: {
          violations,
          errorCount: errors,
          upstream,
          stack: stack ? { count: stack.violations.length } : null,
        },
      };
    },
  });

  pi.registerTool({
    name: "uxn_test",
    label: "Uxn Test",
    description:
      "Lint, assemble (uxnasm) and headlessly execute a .tal test ROM. Captures AgentTest (0xd0) TAP assertions, stack-leak checks (tap-mark/tap-check) and memory snapshots. On failure returns the exact fault with resolved symbol, stack dumps and zero page. Use with the tal tap.tal library.",
    parameters: Type.Object({
      entryFile: Type.String({ description: "Path to the test .tal file" }),
      workDir: Type.Optional(
        Type.String({
          description: "Sandbox root for the File device (default: cwd)",
        }),
      ),
      maxCycles: Type.Optional(
        Type.Number({
          description: "Cycle budget per vector (default 1000000)",
        }),
      ),
    }),
    async execute(
      /** @type {string} */ _toolCallId,
      /** @type {any} */ params,
    ) {
      const summary = await runTests(params.entryFile, {
        workDir: params.workDir,
        maxCycles: params.maxCycles,
      });
      /** @type {Record<string, unknown>} */
      const payload = {
        ok: summary.ok,
        assertions: summary.assertions ?? 0,
        stackLeaks: summary.stackLeaks ?? 0,
        cycles: summary.cycles ?? 0,
      };
      if (summary.failure) payload.failure = summary.failure;
      if (summary.stdout) payload.stdout = summary.stdout;
      if (summary.stderr) payload.stderr = summary.stderr;
      if (summary.snapshots) payload.snapshots = summary.snapshots;
      if (summary.lintBlock) payload.lint = summary.lintBlock;
      const parts = [
        `${summary.ok ? "PASS" : "FAIL"}: ${payload.assertions} assertions, ${payload.stackLeaks} stack leaks, ${Number(payload.cycles).toLocaleString("en-US")} cycles`,
      ];
      if (summary.failure) parts.push(summary.failure);
      if (summary.stdout) parts.push(`stdout:\n${summary.stdout}`);
      if (summary.stderr) parts.push(`stderr:\n${summary.stderr}`);
      for (const s of summary.snapshots ?? []) parts.push(s);
      if (summary.lintBlock) parts.push(`lint:\n${summary.lintBlock}`);
      return {
        content: [{ type: "text", text: parts.join("\n\n") }],
        details: payload,
      };
    },
  });

  pi.registerTool({
    name: "uxn_ui_sim",
    label: "Uxn UI Sim",
    description:
      "Assemble and run a screen ROM headlessly: replays key/mouse/frame events, returns the 320x240 screen as a framed 40x30 character grid (8x8 cell hashing against the ROM font), plus idle-redraw metrics. Optional PNG or full-resolution netpbm (PPM) screenshot. No vision model needed.",
    parameters: Type.Object({
      entryFile: Type.String({ description: "Path to the .tal file" }),
      width: Type.Optional(
        Type.Number({ description: "Requested screen width (default 320)" }),
      ),
      height: Type.Optional(
        Type.Number({ description: "Requested screen height (default 240)" }),
      ),
      lockSize: Type.Optional(
        Type.Boolean({
          description:
            "Treat as fixed hardware screen; refuse ROM resize writes (default true)",
        }),
      ),
      events: Type.Optional(
        Type.Array(
          Type.Union([
            Type.Object({
              type: Type.Literal("key"),
              char: Type.Optional(Type.String()),
              key: Type.Optional(Type.Number()),
              button: Type.Optional(Type.Number()),
            }),
            Type.Object({
              type: Type.Literal("mouse"),
              x: Type.Number(),
              y: Type.Number(),
              state: Type.Optional(Type.Number()),
            }),
            Type.Object({
              type: Type.Literal("resize"),
              width: Type.Number(),
              height: Type.Number(),
            }),
            Type.Object({
              type: Type.Literal("frames"),
              count: Type.Optional(Type.Number()),
            }),
          ]),
          { description: "Scripted input events replayed in order" },
        ),
      ),
      fontSymbol: Type.Optional(
        Type.String({
          description:
            ".sym label of the 8x8 font table for text grid mapping (auto-discovered when omitted)",
        }),
      ),
      themeHex: Type.Optional(
        Type.String({
          description: "12-char hex theme (6 bytes) for the screenshot export",
        }),
      ),
      monochrome: Type.Optional(
        Type.Boolean({
          description:
            "Evaluate 2-tone legibility in the screenshot export (colors 0,2 black; 1,3 white)",
        }),
      ),
      pngOutPath: Type.Optional(
        Type.String({ description: "Write a PNG screenshot here" }),
      ),
      ppmOutPath: Type.Optional(
        Type.String({
          description:
            "Write a full-resolution binary netpbm (PPM P6) screenshot here — trivially decodable raw RGB after an ASCII header",
        }),
      ),
      workDir: Type.Optional(
        Type.String({ description: "Sandbox root for the File device" }),
      ),
    }),
    async execute(
      /** @type {string} */ _toolCallId,
      /** @type {any} */ params,
    ) {
      const result = await uiSim(params.entryFile, {
        width: params.width,
        height: params.height,
        lockSize: params.lockSize,
        events: params.events,
        fontSymbol: params.fontSymbol,
        themeHex: params.themeHex,
        monochrome: params.monochrome,
        pngOutPath: params.pngOutPath,
        ppmOutPath: params.ppmOutPath,
        workDir: params.workDir,
      });
      if (!result.ok && !result.grid) {
        return {
          content: [
            { type: "text", text: result.failure ?? "simulation failed" },
          ],
          details: result,
        };
      }
      const shown = result.grid ?? [];
      const lines = [];
      if (result.meta?.name) lines.push(`name: ${result.meta.name}`);
      lines.push(
        `fields: ${result.meta?.fields ?? 0}`,
        `size: ${result.meta?.actualWidth}x${result.meta?.actualHeight} grid: ${shown[0]?.length ?? 0}x${shown.length} idleDrawOps: ${result.idleDrawOps ?? 0}${(result.idleDrawOps ?? 0) > 0 ? " (WARNING: ROM redraws while idle)" : ""}`,
      );
      for (const warning of result.metaWarnings ?? [])
        lines.push(`meta: ${warning}`);
      lines.push("+" + "-".repeat(shown[0]?.length ?? 0) + "+");
      for (const row of shown) lines.push(`|${row}|`);
      lines.push("+" + "-".repeat(shown[0]?.length ?? 0) + "+");
      if (result.failure) lines.push(result.failure);
      if (result.pngBytes)
        lines.push(`png: ${params.pngOutPath} (${result.pngBytes} bytes)`);
      if (result.ppmBytes)
        lines.push(`ppm: ${params.ppmOutPath} (${result.ppmBytes} bytes)`);
      return {
        content: [{ type: "text", text: lines.join("\n") }],
        details: { ...result, grid: undefined },
      };
    },
  });

  pi.registerTool({
    name: "uxn_inspect_rom",
    label: "Uxn Inspect ROM",
    description:
      "Parse an assembled .rom file without running it: validate the metadata header signature (a0 hb lb 80 06 37), extract the @meta text lines, version byte and field tags (56 Varvara version, 83 icon, a0 manifest, f0 muxn).",
    parameters: Type.Object({
      romPath: Type.String({ description: "Path to the .rom file" }),
    }),
    async execute(
      /** @type {string} */ _toolCallId,
      /** @type {any} */ params,
    ) {
      const result = inspectRom(params.romPath);
      const lines = [
        `meta: ${result.metaOk ? "registered" : "NOT registered"} (${result.validation.ok ? "valid" : "INVALID"}, ${result.size ?? 0} bytes)`,
        ...result.validation.errors.map((e) => `error: ${e}`),
        ...result.validation.warnings.map((w) => `warning: ${w}`),
      ];
      if (result.lines) lines.push(`text: ${result.lines.join(" / ")}`);
      if (result.fields)
        for (const f of result.fields)
          lines.push(
            `field ${f.tag.toString(16).padStart(2, "0")}${f.name ? ` (${f.name})` : ""}: 0x${f.value.toString(16).padStart(4, "0")}`,
          );
      return {
        content: [{ type: "text", text: lines.join("\n") }],
        details: result,
      };
    },
  });

  // Contribute the uxn-varvara skill
  pi.on(
    "resources_discover",
    async (/** @type {unknown} */ _event, /** @type {unknown} */ _ctx) => {
      return { skillPaths: [path.join(here, "skills")] };
    },
  );

  // File-save hook: *.tal edits get immediate lint/assembly feedback;
  // *-test.tal edits get a full headless test run.
  pi.on(
    "tool_result",
    async (
      /** @type {{toolName: string, input?: {path?: string}, content: Array<{type: string, text: string}>}} */ event,
    ) => {
      if (event.toolName !== "write" && event.toolName !== "edit") return;
      const input = /** @type {{path?: string} | undefined} */ (event.input);
      const filePath = input?.path;
      if (!filePath || !filePath.endsWith(".tal")) return;
      if (filePath.endsWith("-test.tal")) {
        try {
          const summary = await runTests(filePath);
          const text = [
            `${summary.ok ? "PASS" : "FAIL"}: ${summary.assertions ?? 0} assertions, ${summary.stackLeaks ?? 0} stack leaks, ${(summary.cycles ?? 0).toLocaleString("en-US")} cycles`,
            summary.failure ?? "",
            summary.stdout ?? "",
            summary.lintBlock ?? "",
          ]
            .filter(Boolean)
            .join("\n");
          return {
            content: [
              ...event.content,
              {
                type: "text",
                text: `\n--- uxn_test on ${path.basename(filePath)} ---\n${text}`,
              },
            ],
          };
        } catch (err) {
          return {
            content: [
              ...event.content,
              {
                type: "text",
                text: `\n--- uxn_test failed to run: ${String(err)}`,
              },
            ],
          };
        }
      }
      try {
        const lintResult = await lintPass(filePath);
        const errors = lintResult.fatal ? lintResult.report : "";
        let asmNote = "";
        if (!lintResult.fatal) {
          const { assemble } = await import("./src/assembler.js");
          const asm = await assemble(filePath);
          asmNote = asm.ok
            ? `assembles: ${asm.romBytes} bytes`
            : "assembly failed:\n" +
              (asm.errors ?? [])
                .map((e) => `${e.file}:${e.line} ${e.message}`)
                .join("\n");
        }
        const text = [
          `--- uxn check on ${path.basename(filePath)} ---`,
          errors,
          asmNote,
        ]
          .filter(Boolean)
          .join("\n");
        return { content: [...event.content, { type: "text", text }] };
      } catch (err) {
        return {
          content: [
            ...event.content,
            { type: "text", text: `\n--- uxn check failed: ${String(err)}` },
          ],
        };
      }
    },
  );
}
