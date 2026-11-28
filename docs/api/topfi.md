# Topfi integration guide

## Purpose

Alertwerk is a self-hosted Twitch alert service; Topfi is a separate AI overlay that can take over selected alerts.
Topfi hosts this HTTPS API; Alertwerk calls it as a client.
When Topfi accepts an event, it queues and renders it itself; Alertwerk's own queue does not wait for Topfi.

## Flow

```text
Alertwerk (client)                         Topfi (API host)
      |                                           |
      |-- GET /v1/status + signed headers ------>|
      |<-- 200 {active, accepts, ...} ------------|
      |   Cache status for 30 s; timeout: 1.5 s   |
      |                                           |
      |-- if active + type accepted + streamer   |
      |   enabled delegation: POST /v1/events --->|
      |<-- 202 Accepted --------------------------|
      |                                           |-- queue and render in Topfi
      |                                           |
      |-- otherwise, or POST error / timeout:     |
      |   render alert locally                    |
```

The status request times out after 1.5 seconds. A status error, timeout, or non-200 response means inactive. The event request has a 3 second deadline. Any non-2xx response, network error, or missing response by that deadline makes Alertwerk render locally; Alertwerk does not retry the event.

## What Topfi must implement

- [ ] Serve `GET /v1/status` and `POST /v1/events` over HTTPS at `/v1`.
- [ ] Require all three headers on every request: `Alertwerk-Event-Id`, `Alertwerk-Timestamp`, and `Alertwerk-Signature`.
- [ ] On status, return `200` JSON with `active`, `accepts`, `api_version: "1"`, and `topfi_version`; `message` is optional. List only event types Topfi will render.
- [ ] On status, accept a fresh request UUID in `Alertwerk-Event-Id`; the GET body is empty.
- [ ] On events, accept exactly one JSON envelope and require its `id` to match `Alertwerk-Event-Id`. Enforce the 64 KB raw body limit and return `413` if exceeded.
- [ ] Return `202` when Topfi takes over rendering. The body can be empty or `{"accepted":true}`. Queue the event before replying; do AI and TTS asynchronously.
- [ ] Return `400` for malformed JSON or an invalid envelope, `401` for an invalid signature or stale timestamp, and `5xx` for server failures.
- [ ] Apply the rules below for idempotency, signatures, timestamps, blocklisted names, and `alertwerk.test`.
- [ ] Keep the raw Twitch EventSub object unchanged in `twitch`. It contains the Twitch fields documented in `topfi-openapi.yaml`; Alertwerk adds no AI text or TTS audio because Topfi has its own AI.

## Signature verification

Alertwerk and Topfi use the same configured shared secret. The signature is `sha256=` followed by lowercase hex HMAC-SHA256. Construct the signed bytes by UTF-8 encoding the exact concatenation below; add no separators. For GET, the raw body is empty. For POST, use the exact raw request body bytes, not parsed or re-serialized JSON. Verify the timestamp is RFC 3339 UTC and no more than 10 minutes old. Compare signatures in constant time.

```text
message = UTF8(event_id + timestamp + UPPERCASE_METHOD + path) + raw_body
expected = "sha256=" + lowercase_hex(HMAC_SHA256(shared_secret, message))
constant_time_equal(expected, Alertwerk-Signature)
```

Fixed test vector (test-only secret; freeze the verifier clock at the timestamp below):

```text
secret:    test-secret
id:        11111111-1111-4111-8111-111111111111
timestamp: 2026-01-02T03:04:05Z
method:    GET
path:      /v1/status
body:      <empty>
hex:       3a32966a04c69c5766c41e07ee998e1f818b7d9847c80928d97df50bdc86deb0
header:    sha256=3a32966a04c69c5766c41e07ee998e1f818b7d9847c80928d97df50bdc86deb0
```

## Idempotency and timing rules

- Treat the POST event `id` as the idempotency key. The first accepted delivery enters Topfi's render queue; a duplicate ID returns `202` without rendering again.
- Acknowledge an accepted POST within 3 seconds. `202` means Topfi has taken responsibility for rendering, not that AI, TTS, or display work is complete.
- Alertwerk sends no POST retries. If Topfi responds non-2xx, the network fails, or the 3 second deadline expires, Alertwerk renders locally.
- Alertwerk caches a successful status response for 30 seconds and uses a 1.5 second status timeout. Any status error, timeout, or non-200 response is inactive.
- Alertwerk delegates a type only when the cached status is active, `accepts` contains that type, and the streamer enabled delegation for it in Alertwerk settings.
- Keep the shared secret private. Reject timestamps older than 10 minutes and verify the HMAC before processing a request.

## Blocklist rule

If `enrichment.blocked` is `true`, Topfi must not display or speak the user's name. Keep that rule in effect for all rendering and AI/TTS prompts; other safe event details may still be used.

## Testing with `alertwerk.test`

Alertwerk's settings page can send a synthetic `alertwerk.test` event. To support this, include `alertwerk.test` in `accepts`; it uses version `1`, has `enrichment.is_test: true`, and may have a small `twitch` object such as `{"message":"Test alert from Alertwerk settings."}`. Topfi should show that the test goes through the same signed request, queue, and rendering path without requiring a Twitch event.

## Open points

- Rate limits and how Topfi will communicate them.
- Whether a later API version should include a callback for “alert finished.”
- Multi-channel support in a later version.
