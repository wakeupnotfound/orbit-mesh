---
id: "lesson-sidecar-stdout-purity"
title: "Sidecar stdio protocol channels: logger vs diagnostics, and why 'logger: true' is wrong"
category: "workflow"
tags: ["tauri","sidecar","ready-json","stdout","review","verdict-pass"]
verified: true
created_at: "2026-11-03T11:42:53.052Z"
updated_at: "2026-11-03T11:42:53.053Z"
---
# Preconditions
- A long-lived server process that speaks a stdio/JSON protocol to a parent (Tauri sidecar, editor extension, MCP stdio server, LSP).
- The parent parses ONE machine-readable line from stdout (e.g. {"orbitReady":true,"port":...,"token":...}).

# Proven Rule
1. **stdout is a protocol channel; stderr is the diagnostic channel.** Never gate stderr diagnostics on the same flag that silences human-readable output.
2. **A single boolean like `logger: !readyJson` silences too much.** Split into two knobs: `logger` (framework output: pino/fastify/winston, usually stdout) and `diagnostics` (console.warn: degraded-state warnings, probe failures, reclamation). Sidecar mode = `logger: false, diagnostics: true`.
3. **Do not "fix" missing diagnostics by setting `logger: true`.** Frameworks like pino write JSON to **stdout**, which pollutes the protocol line even though console.warn does not. Verify where the framework writes before proposing the change.
4. **Prove purity with bytes, not vibes:** `wc -l` == 1, `od -c` tail has exactly one newline, `JSON.parse` succeeds, and the process still logs its warning to stderr in the same run. Hold stdin open (`(sleep 25) | node ...`) so the sidecar's EOF watchdog does not kill the test early.
5. **Make success and failure logs symmetric.** If failures use `diagnostics` (stderr) but successes use `logger` (silenced in sidecar), the log shows only what broke and never what worked — the exact question you need answered during triage.

# Pitfalls
- Testing stdout purity with **zero configured resources** hides the bug: probe failure lines may be console.warn (stderr) while probe *success* lines are console.log (stdout). Re-run with a **real config that actually probes**.
- `pkill -f "port"` in a verification script can kill unrelated processes; use a background job id or a unique marker.
- A verification task spec can itself be wrong (e.g. filename missing a leading dot). A verifier that "helpfully" fixes the spec in its report is not verifying; a correct verifier reports the mismatch and still returns PASS with an explicit `DOUBTS: None` only after the intent is confirmed.

# Evidence
- orbit-mesh commit 3295769: index.ts `logger: !readyJson, diagnostics: true`; E2E with a 3-harness config: STDOUT_LINES=1 (143 bytes), stderr carried probe failures.
- Counter-example captured during review: setting `logger: true` produced pino JSON + journal lines on stdout ahead of the ready line — the parent could no longer parse the handshake.
