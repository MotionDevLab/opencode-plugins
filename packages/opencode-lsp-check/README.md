# opencode-lsp-check

> **Status:** `0.1.0` pre-release — committed in this repo, npm publish
> pending. Until published, install via the local path below. Background and
> rollout plan: [`docs/plans/2026-12-13-opencode-lsp-check.md`](../../docs/plans/2026-12-13-opencode-lsp-check.md).

Session-start language detection and diagnostics for OpenCode V2. Detects the
project languages in the session directory, runs the matching checker
engines, and injects any errors into the conversation **before the model
replies** — with any model (local or cloud), no `lsp_*` tool required.

Why not the built-in LSP? OpenCode's LSP integration is opt-in/lazy and, in
the V2 surface, exposes no diagnostics tool to the model. This plugin uses
the same checker engines directly (`tsc` / `pyright` / `cargo check`), which
is the feedback loop that actually lands.

## What it does

| Language | Detected via | Checker | Timeout |
|---|---|---|---|
| TypeScript/JS | `tsconfig.json` (ancestors, ≤6 levels) | `npx tsc --noEmit` | 90s |
| Python | `pyrightconfig.json` / `pyproject.toml`, else top-level `*.py` | `pyright` | 90s |
| Rust | `Cargo.toml` | `cargo check --message-format short` | 240s |

Triggers (auto-injection is **error-only** — clean projects inject nothing):

- First coding-related message of a session (intent gate, see below).
- Any message containing `[lsp-check]`, or asking to check types/diagnostics.
- The `lsp_check` tool, callable by the model at any time (full report,
  including clean results).

Intent gate: prompts with coding signals (code filenames, backticks,
fix/build/test/error…) inject; clearly non-coding prompts (greetings,
"write an email…", translate/summarize, general questions) skip **without
consuming** the first-message injection; ambiguous prompts inject.

## Install

```jsonc
// OpenCode V2 (opencode.jsonc) — this package targets V2 only
{ "plugins": ["@motiondevlab/opencode-lsp-check@0.1.0"] }

// Until published (or for local development), point at a clone instead:
// { "plugins": ["C:/path/to/opencode-plugins/packages/opencode-lsp-check"] }
```

Do not load this plugin twice: remove any loose copy in
`~/.config/opencode/plugins/` (e.g. `lsp-check.js`) when using the package
entry (or vice versa) — duplicate id/tool registrations conflict.

Then reload/restart OpenCode (plugins load once at startup; in the GUI the
background service also needs `opencode reload` + touching the plugin file,
or `opencode service restart`, since the service outlives the app).

Requirements per language (missing checkers are reported, never fatal):

- TypeScript: `typescript` installed in the project (`npm i -D typescript`)
  or globally — `npx tsc` needs a real `tsc` binary to resolve.
- Python: `pyright` on PATH (`npm i -g pyright` or `pip install pyright`).
- Rust: `cargo` on PATH (rustup's `~/.cargo/bin` is used as fallback).

## Controls (no restart needed)

- `[lsp-check off]` in a message — disable for this session
  (`[lsp-check on]` re-enables).
- `OPENCODE_LSPCHECK=off` (or `0`) — disable everywhere.
- Remove the package entry, or add `-lsp-check` to the config plugin array.

## Verify

In a TS project with a deliberate type error, start a new session and send:

```
Answer ONLY this: were any DIAGNOSTICS injected into this conversation at the start? If yes, quote the exact error lines. If no injections, reply exactly NO DIAGNOSTICS INJECTED. Do not use any tools. Do not edit files.
```

Expected: the model quotes the error (e.g. `TS2322`) with zero tool calls.
Then: "Now fix the error from those injected diagnostics…" — the model fixes
it and re-runs the checker clean.

## Troubleshooting

- **Plugin not loading:** `opencode plugin list` should show `lsp-check`.
  After install/update run `opencode reload`, touch `index.js`, or
  `opencode service restart` (the GUI background service outlives the app),
  then check the log for `loading plugin …lsp-check` and zero
  `failed to load plugin` lines.
- **No diagnostics injected:** by design when (a) the project is clean
  (error-only injection), (b) your prompts so far were clearly non-coding
  (intent gate — any coding-related message or `[lsp-check]` triggers it),
  (c) no markers exist in the session directory or its ancestors (≤6 levels
  up; projects *below* a broad session dir are not found), or
  (d) `OPENCODE_LSPCHECK=off` is set / `[lsp-check off]` was used.
  The `lsp_check` tool always reports full status regardless.
- **Checker errors in the report** (e.g. command not found): install the
  checker per Requirements above; the plugin itself never throws.

## Notes

- Diagnostics only — no hover/definition/references. Results are a snapshot
  at injection time; re-trigger with `[lsp-check]` after large edits.
- Detection searches the session directory and its ancestors only. Open
  sessions in the project root (or a subfolder of it); a session opened in a
  parent folder with many projects beneath it will not find their markers.
- Rollback (local-path installs): remove the package entry from the config,
  restore any loose copy you set aside, then reload as above.
- First message in a Rust project may wait for a cold `cargo check`
  (240s cap). Clean projects still pay the checker run, but inject nothing,
  so there is no extra prefill/context cost.
- All hooks fail open: any internal error is swallowed and logged, never
  blocks a turn.
- OpenCode V2 only: plain-object definition `{ id, setup }` — `setup`
  registers the tool (`ctx.tool.transform`) and the context hook
  (`ctx.session.hook("context")`). No SDK import, no dependencies.
