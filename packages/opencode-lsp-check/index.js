// opencode-lsp-check -- session-start language detection + diagnostics.
//
// Detects TypeScript/Python/Rust projects from the session directory and runs
// the matching checker engines (tsc / pyright / cargo check -- the same
// engines behind the LSP servers). On the first coding-related model call of
// a session, errors are injected as a synthetic context part, so this works
// with ANY model (local or cloud) and needs no built-in LSP tool. Also
// registers an on-demand `lsp_check` tool.
//
// OpenCode V2 only (Promise-API plugin): `setup` registers the tool via
// ctx.tool.transform and the injection via ctx.session.hook("context").
// No V1 support: V1 plugins are no longer developed in this repo.
//
// Turn off:
//   - env var:        OPENCODE_LSPCHECK=off|0  (whole plugin)
//   - per session:    "[lsp-check off]" in a message ("[lsp-check on]" re-enables)
//   - permanently:    remove the package, or add "-lsp-check" to the config plugin array
//
// All hooks fail open: diagnostics are advisory and must never block a turn.
import { exec } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, parse, resolve } from "node:path";

const TIMEOUTS = { ts: 90000, py: 90000, rs: 240000 };
const MAX_OUTPUT = 4000;

function run(command, cwd, timeoutMs) {
  return new Promise((res) => {
    exec(command, { cwd, timeout: timeoutMs, maxBuffer: 1024 * 1024, shell: true, windowsHide: true }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
      const cleaned = `${stdout ?? ""}${stderr ?? ""}`
        .split(/\r?\n/)
        .filter((l) => !/^npm notice/.test(l))
        .join("\n")
        .trim();
      res({ out: cleaned, code });
    });
  });
}

function isClean(code, out) {
  if (code !== 0) return false;
  if (!out) return true;
  if (/0 errors, 0 warnings/.test(out)) return true;
  if (/^\s*Finished\b/m.test(out) && !/error(\[|:)/.test(out)) return true;
  return false;
}

function truncate(s) {
  return s.length > MAX_OUTPUT ? s.slice(0, MAX_OUTPUT) + `\n… (truncated, ${s.length} chars total)` : s;
}

function quote(p) {
  return `"${p.replace(/"/g, "")}"`;
}

// Nearest ancestor (incl. dir itself, max 6 levels up) containing `marker`.
function findMarker(start, marker) {
  let cur = resolve(start);
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(cur, marker))) return cur;
    const parent = dirname(cur);
    if (parent === cur || parse(cur).root === cur) break;
    cur = parent;
  }
  return null;
}

function topLevelFiles(dir, exts) {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && exts.some((x) => e.name.toLowerCase().endsWith(x)))
      .map((e) => join(dir, e.name));
  } catch {
    return [];
  }
}

function cargoCommand() {
  const exe = join(homedir(), ".cargo", "bin", process.platform === "win32" ? "cargo.exe" : "cargo");
  return existsSync(exe) ? `${quote(exe)} check --message-format short` : "cargo check --message-format short";
}

async function diagnose(startDir, errorsOnly = false) {
  const found = {};
  const jobs = [];

  const tsRoot = findMarker(startDir, "tsconfig.json");
  if (tsRoot) {
    jobs.push(
      (async () => {
        const { out, code } = await run("npx tsc --noEmit", tsRoot, TIMEOUTS.ts);
        if (!errorsOnly || !isClean(code, out))
          found.ts = `[lsp-check:typescript] ${tsRoot}\ncommand: npx tsc --noEmit\nexit: ${code}\n${truncate(out || "(no output)")}`;
      })(),
    );
  } else if (existsSync(join(startDir, "package.json")) && topLevelFiles(startDir, [".ts", ".tsx", ".js", ".jsx", ".mts", ".cts"]).length > 0) {
    found.ts = `[lsp-check:typescript] JS/TS project at ${startDir} but no tsconfig.json found in ancestors — skipped. Add a tsconfig.json to enable checks.`;
  }

  const pyMarkerRoot = findMarker(startDir, "pyrightconfig.json") ?? findMarker(startDir, "pyproject.toml");
  const pyFiles = topLevelFiles(startDir, [".py", ".pyi"]);
  if (pyMarkerRoot) {
    jobs.push(
      (async () => {
        const { out, code } = await run("pyright", pyMarkerRoot, TIMEOUTS.py);
        if (!errorsOnly || !isClean(code, out))
          found.py = `[lsp-check:python] ${pyMarkerRoot}\ncommand: pyright\nexit: ${code}\n${truncate(out || "(no output)")}`;
      })(),
    );
  } else if (pyFiles.length > 0) {
    // Bounded fallback: only top-level files, not a recursive tree crawl.
    jobs.push(
      (async () => {
        const cmd = `pyright ${pyFiles.map(quote).join(" ")}`;
        const { out, code } = await run(cmd, startDir, TIMEOUTS.py);
        if (!errorsOnly || !isClean(code, out))
          found.py = `[lsp-check:python] ${startDir} (top-level files; no pyproject/pyrightconfig found)\ncommand: pyright <files>\nexit: ${code}\n${truncate(out || "(no output)")}`;
      })(),
    );
  }

  const rsRoot = findMarker(startDir, "Cargo.toml");
  if (rsRoot) {
    jobs.push(
      (async () => {
        const { out, code } = await run(cargoCommand(), rsRoot, TIMEOUTS.rs);
        if (!errorsOnly || !isClean(code, out))
          found.rs = `[lsp-check:rust] ${rsRoot}\ncommand: cargo check --message-format short\nexit: ${code}\n${truncate(out || "(no output)")}`;
      })(),
    );
  }

  await Promise.all(jobs);
  const sections = [found.ts, found.py, found.rs].filter(Boolean);
  if (sections.length === 0) return "";
  return [
    "[DIAGNOSTICS — auto-generated by lsp-check plugin from tsc/pyright/cargo check]",
    "Treat any errors below as current compiler/type diagnostics for this project.",
    "Fix reported errors before finishing coding work; re-check with the lsp_check tool or an [lsp-check] message.",
    "",
    sections.join("\n\n"),
  ].join("\n");
}

function pluginDisabled() {
  const v = process.env.OPENCODE_LSPCHECK;
  return v === "off" || v === "0";
}

const CODING_SIGNAL =
  /\b\w+\.(ts|tsx|js|jsx|mjs|cjs|mts|cts|py|pyi|rs|toml|go|java|cpp|cs|rb|php|sh)\b|`[^`]+`|\b(fix|debug|refactor|implement|build|compile|lint|typecheck|type-check|test|tests|bug|error|errors|code|coding|program|function|class|method|variable|module|package|project|repo|repository|server|api|database|frontend|backend|script|git|commit|deploy)\b/i;

function isClearlyNonCoding(text) {
  const t = text.trim();
  if (!t || t.length > 400) return false;
  if (/^((hi|hello|hey|good morning|good afternoon|good evening)(\s+there)?|thanks|thank you|thx|bye|goodbye)\s*[!.]*$/i.test(t)) return true;
  if (/\b(write|draft|compose|create)\b[^\n]{0,50}\b(e-?mail|letter|essay|poem|story|article|blog post|speech|message to)\b/i.test(t)) return true;
  if (/\b(translate|summarize|summarise)\b/i.test(t)) return true;
  if (/^(what|who|when|where|why|how|can you|could you|tell me|give me)\b/i.test(t)) return true;
  return false;
}

const TOOL_DESCRIPTION =
  "Detect languages in the current project (TypeScript via tsconfig.json, Python via pyproject/pyrightconfig or .py files, Rust via Cargo.toml) and run their type/checker engines (tsc --noEmit, pyright, cargo check). Returns current diagnostics. Call after edits to verify, or at session start.";

function makeSyntheticPart(text) {
  return { type: "text", text, metadata: { "lsp-check": "context" } };
}

// Shared gate: returns a report to inject, or "" for no injection.
// `state` = { injectedSessions:Set, disabledSessions:Set }.
async function gatedReport(state, directory, sessionID, userText) {
  if (pluginDisabled()) return "";
  if (/\[lsp-check off\]/i.test(userText)) {
    state.disabledSessions.add(sessionID);
    return "";
  }
  if (/\[lsp-check on\]/i.test(userText)) {
    state.disabledSessions.delete(sessionID);
    state.injectedSessions.delete(sessionID);
  }
  if (state.disabledSessions.has(sessionID)) return "";

  const manualTrigger =
    /\[lsp-check( run)?\]/i.test(userText) ||
    /\b(check|run)\b[^\n]{0,60}\b(types?|diagnostics|tsc|pyright|cargo)\b/i.test(userText);
  const firstMessage = !state.injectedSessions.has(sessionID);
  if (!firstMessage && !manualTrigger) return "";
  // Intent gate: skip clearly non-coding prompts without consuming the
  // first-message injection, so a later coding prompt still triggers it.
  if (!manualTrigger && !CODING_SIGNAL.test(userText) && isClearlyNonCoding(userText)) return "";
  state.injectedSessions.add(sessionID);

  return diagnose(directory, true);
}

async function runTool(directory, input) {
  if (pluginDisabled()) return "lsp-check is disabled (OPENCODE_LSPCHECK=off).";
  const dir = typeof input?.directory === "string" && input.directory ? input.directory : directory;
  const report = await diagnose(dir);
  return report || `No TypeScript/Python/Rust project markers found under ${dir}.`;
}

export default {
  id: "lsp-check",

  // OpenCode V2 (Promise-API plugin): ctx.tool.transform + ctx.session.hook("context").
  async setup(ctx) {
    const directory = ctx?.location?.directory ?? ctx?.directory ?? process.cwd();
    const state = { injectedSessions: new Set(), disabledSessions: new Set() };
    const registrations = [];

    async function log(message, extra) {
      try {
        await ctx?.client?.app?.log?.({ body: { service: "lsp-check", level: "info", message, extra } });
      } catch {}
    }

    try {
      const reg = await ctx.tool.transform((editor) => {
        editor.add({
          name: "lsp_check",
          description: TOOL_DESCRIPTION,
          input: {
            type: "object",
            additionalProperties: false,
            properties: {
              directory: { type: "string", description: "Optional directory to check instead of the session directory." },
            },
          },
          options: { codemode: false, permission: "lsp_check" },
          execute: async (input) => ({ content: await runTool(directory, input) }),
        });
      });
      if (reg) registrations.push(reg);
    } catch (err) {
      await log("tool registration failed (continuing with hook only)", { error: String(err) });
    }

    try {
      const reg = await ctx.session.hook("context", async (event) => {
        try {
          const messages = event?.messages ?? [];
          const sessionID = event?.sessionID ?? "default";
          const latestUser = [...messages].reverse().find((m) => m?.role === "user");
          if (!latestUser || !Array.isArray(latestUser.content)) return;
          const userText = latestUser.content
            .filter((p) => p?.type === "text" && typeof p.text === "string" && !p?.metadata?.["lsp-check"])
            .map((p) => p.text)
            .join("\n");

          const report = await gatedReport(state, directory, sessionID, userText);
          if (!report) return;
          latestUser.content.unshift(makeSyntheticPart(report));
          await log("diagnostics injected", { directory, sessionID, chars: report.length });
        } catch (err) {
          // Fail open: diagnostics are advisory, never block the session.
          await log("context hook error (ignored)", { error: String(err) });
        }
      });
      if (reg) registrations.push(reg);
    } catch (err) {
      await log("context hook registration failed", { error: String(err) });
    }

    await log("loaded", { directory });
    return () => {
      for (const r of registrations) {
        try { r?.dispose?.() } catch {}
      }
    };
  },
};
