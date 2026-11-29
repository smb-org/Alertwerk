# Slice 12-02 Evaluate Review Fixes Implementation Plan

> **For agentic workers:** This is a native inline implementation plan. Execute each task with RED → GREEN tests. Do not commit: the user explicitly requires preserving the existing uncommitted work and prohibits Git commands except `status`, `diff`, and `log`.

**Goal:** Resolve every finding in the Fable and Sol review reports for slice 12-02 while keeping behavior within alertwerk-spec Rev. 3 and the user’s scope decisions.

**Architecture:** Keep `evaluate()` pure and make the catalog the source for field/operator validation. Keep rule persistence, ingest snapshots, chat counters, and subscription state in `ChannelObject`; make Directory capacity claims explicit at rule transitions. Keep the current small rules form, but make edits lossless and prevent stale async responses from changing the active draft.

**Tech Stack:** TypeScript, Cloudflare Workers/Durable Objects, SQLite, Vitest Worker pool, inline HTML/JavaScript rules page.

**Spec:** `docs/designs/alertwerk-spec.md` Rev. 3.

## Global Constraints

- Preserve all uncommitted work already present in this worktree; no commits, branch changes, deploys, or other Git commands.
- `ctx.is_live` is local from `kv.channel_state.live`; reject and hide every other remote condition with a clear field-path error saying it is available in a later version.
- Expire any legacy `pending_eval` rows so they cannot remain active or grow without bound.
- Accept executable `alert` and `ignore` actions only; reject actions without an executor with a clear later-version error.
- Keep the rules UI small for this slice. Preserve the full rule document on edits, prevent delayed saves from changing the current draft, and keep reserved layout space stable.
- Count all accepted chat messages for `event_rate` and `combo` using bounded in-memory aggregation; unmatched chat writes no SQL row. Enforce Directory’s two-channel chat limit.
- Reconcile EventSub only when its desired type set changes; preserve an in-flight retry/backoff generation and continue creating independent subscriptions after an individual failure.
- Position changes do not bump untouched revisions. A record identity accompanies a per-record monotonic revision so stale tabs cannot target replacements.
- Reject unknown keys and cap action, choice, and `in`/`nin` list sizes. Enforce JSON limits while streaming bodies.
- Finish with `pnpm test`, `pnpm typecheck`, `pnpm lint`, the required digit gate, and `git diff --check`. Never deploy.

## Review Focus

- Unsupported or stale remote predicates must not swallow an event or strand a pending row; cover API rejection, local `is_live`, and TTL cleanup.
- Chat must count silent messages without SQL writes, remain bounded, avoid charging a retry twice, and subscribe only when an alert can fire; cover fallback alert and Directory capacity transitions.
- Concurrent subscription reconciliation must preserve newer desired types and backoff; cover with mocked Helix in TEST_MODE.
- A stale editor request must not overwrite fields, change a replacement record, or switch the draft after an asynchronous response; cover via API and DOM tests.
- Malformed known EventSub payloads and oversized streamed JSON must fail without selecting fallback behavior or buffering beyond the limit.

---

### Task 1: Pure rule engine, condition boundaries, and validation

**Files:** `src/rules.ts`, `src/shared/catalog.ts`, `tests/worker/rules.test.ts`, create `tests/worker/conditions.test.ts`.

- [ ] Add failing tests for rule order and tie-by-id, disabled rules/fallback, forced disabled rule behavior, fallback protections, anonymous list semantics, array `not_in_list`, blocklist ID/name normalization, cooldown key/deadline and queue rejection, weighted pick zero/invalid sums/non-integers, forced choice/rule behavior, and each action validation error.
- [ ] Add failing condition tests for both sides of overnight windows and inclusive boundaries; timezone and DST; first-sub/sub-seen and test bypass; raid count before bump; session count/amount/reset/outside-session; event-rate/combo scopes/windows/memoization; local `is_live`; type-specific message text; plan snapshot; local-before-remote seam.
- [ ] Make `ctx.is_live` local, remote fields unavailable to validation with `conditions.all[i].field` and a later-version code, and hide those fields from editor data.
- [ ] Fix overnight day attribution, timezone fallback, combo minute/event count caps, and `ctx.command` frequent grouping.
- [ ] Enforce strict rule/condition/action/choice schemas, action/choice/list caps, action-specific bounds and rebuilt allowlisted action objects; reject unsupported action kinds and non-null `ignore.count_as` until a counter executor exists.
- [ ] Reject `stream.online`/`stream.offline` as rule types. Ensure `force_rule_id` selects the requested stored rule independent of `enabled`, while API preview/test validates event type and maps invalid forced choices to a 400.
- [ ] Run focused rules/conditions tests after each RED→GREEN group.

### Task 2: Event parsing, independent fixtures, and catalog coverage

**Files:** `src/events.ts`, `src/fixtures.ts`, `src/shared/catalog.ts`, create `tests/worker/catalog.test.ts`, create `tests/fixtures/eventsub/*.json`.

- [ ] Add independent realistic fixture JSON for every rule event type and version (16 fixtures), plus pinned variants for empty resub text/emote offsets, Bits emote formats, redemption `unknown`, Hype Train v2 `other` and absent `all_time_high_*`, chat without `user_intro`, and anonymous gifts.
- [ ] Test every fixture parses and each payload leaf is catalogued or has a reason in `uncoveredLeaves`; test operators, non-empty German labels, and the `Häufig` field set.
- [ ] Validate required fields and value types per known event. Malformed known payloads return a field-path parse result and ingest stores a failed row with the raw payload instead of running a fallback.
- [ ] Normalize synthetic follow-wave timestamps to the same ISO time representation as catalog time fields.
- [ ] Add one `evaluate()` case per each of the 16 rule event types using a type-specific field and independent fixture.

### Task 3: Ingest history, chat budgets, dedupe, and pending-row TTL

**Files:** `src/channel.ts`, `tests/worker/channel.test.ts`, `tests/worker/index.test.ts`, create `tests/worker/write-budget.test.ts`.

- [ ] Count unmatched chat in a bounded in-memory event ring (including current event in snapshots); leave unmatched chat without SQL writes. Query only combo windows reached during ordered rule evaluation and memoize each window.
- [ ] Apply the global chat cap to every chat decision that would write; test silent unmatched chat, cooldown, ignore-only fallback, one-second per-chatter rate, map eviction, allowed `message_type`, and no enabled actionable rule.
- [ ] Check durable chat message dedupe before mutating the chatter throttle; test a delayed retry does not throttle the next new message.
- [ ] Do not include gift recipients in `recent`; include tests as +1 in context but never persist their history.
- [ ] Expire legacy `pending_eval` rows on TTL, mark them terminal for the existing trim, and verify no expired pending row is retained or re-enriched.
- [ ] Cover write budgets for event categories, unmatched chat, and cooldown chat.
- [ ] Cover dedupe redelivery after >500 events, transaction atomicity, retained-active-row trim constraints, sub-merge both orders/output-only/exact 60 seconds, and duplicate outcomes for cooldown/ignore.

### Task 4: API CRUD, preview/test path, lists, and stable revisions

**Files:** `src/channel.ts`, `src/index.ts`, `src/twitch.ts`, `src/directory.ts`, create `tests/worker/settings.test.ts`, extend `tests/worker/index.test.ts` and `tests/worker/twitch.test.ts`.

- [ ] Add `POST /rules/:id/preview`: use the event fixture plus bounded field overrides, evaluate only the requested rule, return per-condition results and a plan/text preview, and write no event row.
- [ ] Extend `POST /test` to accept `force_choice`, `force_rule_id`, and `run_fx`; persist options and map range/type errors to 400.
- [ ] Add bounded Helix Get Users-by-login batching (maximum 100), accept list member `{logins[]}` or `{user_ids[]}`, resolve logins with the app token, and upsert valid users while reporting unresolved logins.
- [ ] Add per-record immutable identities for rules, alerts, and lists; require identity with revision on mutation; ensure delete/recreate cannot make a stale mutation succeed. Keep each record revision monotonic.
- [ ] Position shifts on create/delete do not update untouched record revision/timestamp. Explicit reorder updates only records whose position changes. Fallback remains last and protected.
- [ ] Cover 100-rule cap; strict unknown keys; 12-condition cap; action/choice/in-list caps; referential integrity across variants/topfi/active events; blocklist protection; list member validation/upsert and duplicate names; reorder dense positions and stale identity/revision; create/delete positions.
- [ ] Cover role/CSRF/body-size/invalid-JSON cases for rule, list, and preview/test write routes; streaming bodies without `Content-Length` return 413 as soon as their limit is crossed.

### Task 5: EventSub desired set, retry generation, and D15 chat capacity

**Files:** `src/channel.ts`, `src/index.ts`, `src/directory.ts`, `src/twitch.ts`, `tests/worker/channel.test.ts`, `tests/worker/index.test.ts`, `tests/worker/twitch.test.ts`.

- [ ] Derive desired subscriptions from rules that can actually produce output; use the same chat predicate in `eventSubTypes()` and chat ingest, including an actionable chat fallback.
- [ ] Only queue reconcile if the desired type set changes. Keep a persisted attempt generation so an in-flight old reconcile cannot clear or replace a newer marker or retry/backoff.
- [ ] Reserve/release the Directory chat slot only on false↔true desired-chat transitions. Return `409 chat_capacity` with a rule field path if no slot is available; compensate failed mutations.
- [ ] Remove TEST_MODE short-circuiting that hides rule-triggered reconciliation behavior from tests; run with mocked Helix. Cover desired add/remove/unchanged, fallback action, chat fallback firing, D15 full capacity, retry continuity, in-flight race, and OAuth partial failure reaching Helix.
- [ ] Create each desired subscription independently and continue after per-type failures; keep stream status subscriptions first and verify stream subscriptions are not starved.

### Task 6: Rules page round-trip and delayed-save safety

**Files:** `src/settings.ts`, create `tests/worker/settings-page.test.ts` (or extend `tests/worker/settings.test.ts`).

- [ ] Add a DOM-level test that executes the rendered inline script and proves an operator selection survives rebuilding and saving.
- [ ] Select operator/value input shape together; support numeric `between`/`in`/`nin`, time `between`, empty numeric validation, local-time object, combo `{n, minutes, scope}`, and list IDs without treating values as scalars.
- [ ] Keep the fetched rule document as the draft base; patch only fields exposed by this form so enabled/text override/choices/variants/unknown-to-form action data round-trip intact.
- [ ] Ignore stale responses unless the same draft token is still active; protect navigation/new/edit while a save is pending without layout movement.
- [ ] Exclude stream lifecycle event types and unavailable remote fields from editor selections; reserve fixed status space and keep no-jump behavior.
- [ ] Keep full §8.2 tabs, generated sentences, reorder, variants editor, and list picker deferred to 12-05.

### Task 7: Full regression sweep and independent review

**Files:** all changed source/tests.

- [ ] Map every Fable finding and all 38 listed missing test cases to an assertion; map all 16 Sol comments to a regression assertion (duplicates may share tests).
- [ ] Run `pnpm test`, `pnpm typecheck`, `pnpm lint`, `grep -rnE '[0-9]{6,}' src tests wrangler.jsonc .dev.vars.example`, and `git diff --check`.
- [ ] Review the complete permitted `git diff` and have a fresh reviewer inspect the diff against the reports/spec without changing files. Fix any critical/important finding with RED→GREEN coverage, then rerun the complete checks.
