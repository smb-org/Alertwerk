# Review Findings Implementation Plan

> **For agentic workers:** Execute inline in this worktree. This plan omits commits because the user requested no commit or push.

**Goal:** Resolve review findings A and B while preserving the L0 spec and keeping `pnpm test`, `pnpm typecheck`, `pnpm lint`, and the digit gate green.

**Architecture:** Keep the Durable Object as the schema and scheduler boundary, move shared contracts to `src/shared/`, and verify worker and DO behavior through the existing Cloudflare Vitest harness. Update the spec and README where the implementation contract changed.

**Tech Stack:** TypeScript, Cloudflare Workers/Durable Objects, SQLite, Vitest, pnpm.

**Spec:** `docs/designs/alertwerk-spec.md`

## Global Constraints

- The database uses numbered migrations and `kv.schema_version`.
- Shared types, catalog, and composition live under `src/shared/`.
- The WebSocket protocol is role-separated and requires a valid hello before ownership.
- `TOPFI_BASE_URL` is the HTTPS origin; API paths use `/api/v1/...`, the widget uses `/widget`.
- The alert scene shape follows §7.6 and viewers' text never leaks into neutral renders.
- No commit, push, or deploy.

## Review Focus

- Malformed enum arrays can pass string membership checks; composition validation must reject them.
- A due alarm can schedule itself at `now`; alarm tests must show the next alarm is future or absent.
- A socket can become owner without a valid hello; tests must inspect overlay and stage ownership.
- Neutral event phrases can carry private placeholders indirectly; tests must inspect serialized scene output.
- Topfi can return an incomplete or non-200 status response; the probe must not report success.

---

### Task 1: Shared composition and seeded assets

**Files:** `src/types.ts`, `src/catalog.ts`, `src/compose.ts`, `src/shared/*`, `src/channel.ts`, `assets/default/standard.mp3`, `tests/worker/compose.test.ts`, `tests/worker/channel.test.ts`.

- [ ] Write regression tests for seed text geometry, neutral indirect placeholders, string-only enums, subscribe tiers, resolved scene shape, and seeded audio metadata.
- [ ] Run those tests and confirm they fail for the reported behaviors.
- [ ] Move shared modules to `src/shared/`, align `ResolvedScene` with §7.6, fix the renderer and seeded rectangles, and generate a short audible default sound.
- [ ] Run the worker tests.

### Task 2: Numbered migrations and schema checks

**Files:** `src/channel.ts`, `tests/worker/channel.test.ts`.

- [ ] Add tests for rerunning versioned migrations, a simulated v4 column migration running once, and the exact `event`/`rule` column lists.
- [ ] Confirm the migration idempotence test fails against the unconditional version stamp.
- [ ] Implement migrations 1–3 with a reserved version-4 slot and per-step version writes.
- [ ] Run the worker tests.

### Task 3: Durable Object scheduler and WebSocket roles

**Files:** `src/channel.ts`, `tests/worker/channel.test.ts`.

- [ ] Add a `runDurableObjectAlarm` fixture test for expired queue work, expired holders, and due retry rows.
- [ ] Add WebSocket tests for valid hello ownership, pre-hello exclusion, incomplete stage handshake, and closing foreign-role messages.
- [ ] Confirm the tests fail before implementation.
- [ ] Advance due transitions, avoid scheduling work the L0 handler cannot advance, call `nextWake()` on every close, and enforce socket role/handshake validation.
- [ ] Run the worker tests.

### Task 4: Worker routes and Topfi probe

**Files:** `src/index.ts`, `src/stage.ts`, `tests/worker/index.test.ts`.

- [ ] Test overlay embedding CSP, unset broadcaster behavior, Topfi API URL, HTTP 200 requirement, and status payload validation.
- [ ] Confirm the tests fail before implementation.
- [ ] Update the route guard, remove only overlay `frame-ancestors`, and validate the Topfi status contract.
- [ ] Run the worker tests.

### Task 5: Spec, README gate, and final verification

**Files:** `docs/designs/alertwerk-spec.md`, `.dev.vars.example`, `README.md`, `tests/worker/crypto.test.ts`.

- [ ] Split the expected HMAC digest into short string parts and run the digit gate.
- [ ] Document `cleanup_next_at`, health/admin probe routes, origin semantics, and the revised implementation order.
- [ ] Run `pnpm test`, `pnpm typecheck`, `pnpm lint`, and `git grep -nE '[0-9]{6,}' -- src/ tests/ wrangler.jsonc .dev.vars.example ':(exclude)**/*.snap'`.
- [ ] Review the worktree diff and report each fix with file and line references.
