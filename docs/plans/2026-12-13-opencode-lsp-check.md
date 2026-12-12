# Plan: add `opencode-lsp-check` (session-start LSP autorun) to this monorepo

Status: plan + local package (2026-12-13). Committed locally (`dd45f7e`, ahead 1); not yet pushed or published.
Origin: the live loose plugin at `~/.config/opencode/plugins/lsp-check.ts`
(V2 setup/context-hook shape), proven end-to-end in a restarted GUI server,
incl. the intent-gate and error-only refinements described below.

## 1. Name (decision)

| Candidate | Verdict |
|---|---|
| **`opencode-lsp-check`** (id/tool: `lsp-check` / `lsp_check`) | **Chosen.** Keeps the already-deployed plugin id and tool name (no config breakage for the local loose install), short, searchable ("lsp" + "check" is what users type). |
| `opencode-lsp-autorun` | Rejected: "autorun" says nothing about *what* runs; reads like auto-execution in general. |
| `opencode-lsp-diagnostics` | Rejected: accurate but long, and would force a rename of the live id/tool. |

- npm package: `@motiondevlab/opencode-lsp-check`
- Directory: `packages/opencode-lsp-check/`
- Plugin id: `lsp-check` · Tool name: `lsp_check` · Env toggle: `OPENCODE_LSPCHECK=off|0`

Description (package.json / manifest / README, keep in sync):

> Session-start language detection and diagnostics for OpenCode V2: runs
> tsc/pyright/cargo check automatically and injects errors into context.

## 2. Why a plugin here (and not an MCP server)

Built-in OpenCode LSP is opt-in/lazy and, in the V2 GUI surface, exposes no
`lsp_*` tool to the model and did not spawn servers on read/edit in testing.
An MCP server can only *offer* a tool the model must choose to call — it
cannot hook session start or inject context. A plugin can do both, model-
agnostically (local Ollama included), which is the entire point.

Tradeoff accepted: no GUI toggle for plugins (MCP's one advantage). Off
switches are: `OPENCODE_LSPCHECK=off`, `[lsp-check off]` per session,
`-lsp-check` in the config plugin array, or removing the package.

## 3. Package shape (repo conventions, V2-native)

**V2 only** — V1 plugin development is discontinued in this repo (2026-12-13
decision); the V1 packages remain as-is, no new V1 ports. Plain-object
definition, exactly the shape proven live (the loader rejects a bare
function export: *"must export a default definition with an id and an
effect or setup function"*) and no SDK import / zero dependencies:

```js
export default {
  id: "lsp-check",
  async setup(ctx) { /* ctx.tool.transform + ctx.session.hook("context") */ },
}
```

- Plain ESM `index.js`, no build step (repo convention; the live TS loose
  file is ported by stripping types, logic unchanged).
- `package.json`: `@motiondevlab/opencode-lsp-check@0.1.0`, `type: module`,
  `main: ./index.js`, `files` allowlist (`index.js`,
  `.opencode-plugin/plugin.json`, `README.md`, `LICENSE`),
  no dependencies, `engines.node >=18`, MIT.
- `.opencode-plugin/plugin.json`: `{name, version, description}` like siblings.
- `LICENSE`: copy of repo-root MIT (MotionDevLab).
- No commands to self-install (unlike session-autosave): behaviour is
  hook-driven; the tool registers itself.

## 4. Behaviour spec (port as-is from the proven loose plugin)

Detection (from session dir, ancestors up to 6 levels):

| Language | Marker | Checker | Timeout |
|---|---|---|---|
| TypeScript/JS | `tsconfig.json` | `npx tsc --noEmit` | 90s |
| Python | `pyrightconfig.json` / `pyproject.toml`, else top-level `*.py` files only | `pyright` (bounded file list for fallback) | 90s |
| Rust | `Cargo.toml` | `cargo check --message-format short` (absolute `cargo.exe` fallback) | 240s |

Gating, in order:

1. Env `OPENCODE_LSPCHECK=off|0` → off everywhere.
2. `[lsp-check off]` / `[lsp-check on]` in a message → per-session toggle.
3. Intent gate (auto-inject only): explicit `[lsp-check]`/check-types
   triggers and coding signals (code filenames, backticks, coding verbs)
   pass; clearly non-coding prompts (pure greetings, write-an-email,
   translate/summarize, general questions) skip **without consuming** the
   first-message injection; ambiguous prompts inject (reliable > clever).
4. Error-only injection: clean results (`exit 0`, "0 errors", cargo
   `Finished`) inject nothing — zero prefill cost on clean projects. The
   `lsp_check` tool always reports full status when called explicitly.

Output is capped (4,000 chars/language), npm-notice lines stripped, all
hooks fail-open (try/catch; diagnostics are advisory, never block a turn).

## 5. Steps

1. [x] Draft `packages/opencode-lsp-check/` locally (this change): `index.js`
   (JS port, V2 `setup` export), `package.json`, `README.md`, `LICENSE`,
   `.opencode-plugin/plugin.json`.
2. [x] Root `README.md`: table row + publish list entry.
3. [x] Verify locally (see §6). Fix anything it surfaces.
   (Done 2026-12-13: bun build, mock harness 6/6, `npm pack --dry-run`
   allowlist, Laya validation — see git history / session notes.)
4. [x] Migrate the live loose install: move `~/.config/opencode/plugins/lsp-check.ts`
   aside (backed up as `.bak-20261213-pre-migration`), add the package path
   entry (below; npm spec after publish), `opencode reload` + touch the plugin
   file (or `opencode service restart`), re-run the two fixture prompts (§6.3).
   Do **not** run loose file + package at once (duplicate id/tool registration).
   (Done 2026-12-13: single `lsp-check` entry from the package dir, 0 load
   failures, live Test 1 passed on packaged JS; Test 2 unchanged from loose run.)
5. [x] Commit locally (`feat(plugins): add opencode-lsp-check (V2 session-start
   diagnostics)`, secret scan clean) — done 2026-12-13.
   [ ] Push to `origin/main` (awaiting explicit go). Rollback for step 4 if
   needed: remove the package entry, restore the `.bak` loose file, reload.
6. [ ] Publish: `npm publish -w @motiondevlab/opencode-lsp-check --access public`
   from repo root (existing `~/.npmrc` token). Record version/date in root
   README like the 0.1.0 entry.
7. [ ] Fresh-machine check: install from npm in a clean profile; confirm
   auto-inject on a TS fixture and silence on a clean/non-coding session.

Install snippet (V2 config key is `plugins`, plural):

```jsonc
// OpenCode V2 (opencode.jsonc)
{ "plugins": ["@motiondevlab/opencode-lsp-check@0.1.0"] }
```

Then reload/restart (plugins load once at startup; in the GUI also
`opencode reload` + touch, since the background service outlives the app).

Dev loop without publishing: point a scratch config at the local dir,
e.g. `"plugins": ["./packages/opencode-lsp-check"]` from a config beside the
clone, or copy `index.js` into `~/.config/opencode/plugins/lsp-check.js`.
Note: a loose `.ts` dir copy must export the same default object.

## 6. Verification matrix

1. **Static:** `node --check`/`bun build` on `index.js`; `npm pack --dry-run`
   shows only allowlisted files.
2. **Mock harness** (bun, mock V2 ctx): broken TS injects `TS2322`; clean
   TS/Python silent on hook but tool reports `exit: 0`; Python fallback
   finds a type error; empty dir silent; intent sequence
   `hello → write an email → fix the build` = skip, skip, inject;
   `[lsp-check off/on]`; env-off.
3. **Live (V2, local model):** fixture session in a `tsconfig.json` project
   with an intentional error — Test 1: model quotes injected diagnostics
   with no tool calls. Test 2: model fixes from diagnostics, checker passes.
   Non-coding first message in the same dir: no injection, no delay beyond
   marker scan. (All three passed against the loose TS original; Test 1
   re-passed against the packaged JS after migration, step 4 — Test 2's
   fix loop was not re-run packaged, only re-verified by harness.)
4. **Regression:** server log shows `loading plugin …lsp-check` with zero
   `failed to load plugin` lines after `opencode reload`.

## 7. Risks / open questions

- **V2 definition shape:** the loader requires a default-export *object*
  with `id` + `setup` (a bare function export is rejected — observed in
  testing). Keep the plain-object form; if OpenCode later requires
  `Plugin.define` from `@opencode/plugin`, that's a one-line export change
  plus a dependency.
- **Checker availability:** `tsc` comes via project/`npx` (needs a real
  `typescript` install in the project or globally — `npx tsc` alone does not
  provide one), `pyright` and `cargo` must exist on PATH (or rustup's default
  cargo location). Missing checkers surface as captured command errors in
  the report, never throws.
- **Cargo cold builds** can hold the first reply for minutes (240s cap).
  Acceptable for a diagnostics plugin; revisit with `--offline`/target-dir
  caching only if users complain.
- **Intent heuristic:** false-negatives are covered by ambiguous→inject, and
  `[lsp-check]` always overrides. False positives cost one skipped
  injection, recoverable via the tool.
- **Versioning:** start `0.1.0` like siblings; bump minor for behaviour
  changes (intent heuristics, new languages), patch for fixes.
