# Crickazz engineering roadmap

[Setup and current behavior](README.md) · [Live application](https://crickazz.vercel.app/) · [API health](https://crickazz.vercel.app/api/health)

The public board reads real match data from the Node API. Only authenticated scorers can change scores. The production PostgreSQL adapter and local SQLite store need equivalent behavior. Streamlit exercises are independent.

The tasks below are proposed work. Complete each phase’s checks before expanding the release.

## Phase 1 · Immediate hardening and technical debt

Make concurrent edits and provider imports predictable.

- [x] In `postgres.ts` and `scores.ts`, add a monotonic revision for scorer edits and deletes. Preserve the last server version so a stale client can display a conflict and reload.
- [x] Validate each Cricbuzz payload in `server.ts` before the batch write. Deduplicate match IDs, preserve scorer-owned rows and distinguish an empty schedule from a failed import. Keep the existing feed cooldown.
- [x] Add cursor pagination with a stable ID tie-breaker to `GET /api/matches`. Show recent-page size separately from the full competition totals.

**Acceptance check** — With 105 matches and two scorers editing one revision, exactly one edit wins. A malformed feed changes no rows. Paging returns all 105 distinct matches under a fixed snapshot.

**Phase 1 verification** — Run `npm run lint`, `npm run build` and `npm test` with a disposable PostgreSQL test URL. Six tests passed, covering duplicate feed entries, malformed schedules, scorer ownership, 105 tied match timestamps and two concurrent edits on both stores.

## Phase 2 · Production infrastructure and CI/CD

Verify database parity before releasing the scoreboard.

- [x] Reuse the Node builder and runner in `Dockerfile`. Add Docker Compose with a PostgreSQL health check and an optional local SQLite volume. Keep the Streamlit target out of the scorer deployment.
- [x] Add GitHub Actions for Node 24 with `npm ci`, `npm run lint`, `npm test` and `npm run build`. Extend `tests/score-store.test.ts` with the PostgreSQL store and a concurrency suite.
- [ ] Use isolated Vercel and Neon preview settings. Exercise the `api/index.mjs` handler from a narrow mobile viewport, then restore the prior client against the expanded schema before promoting.

**Acceptance check** — Both storage profiles agree on matches, totals and conflict status. Unauthenticated writes fail, while a second browser sees a committed score after reload.

**Phase 2 implementation** — The release workflow checks both database engines and waits for service readiness. Hosted rollback is a separate operational check.

## Phase 3 · Observability and benchmarking

Measure score freshness separately from provider availability.

- [ ] Emit structured JSON logs with request IDs, storage engine, operation, source, status, row count and elapsed time. Never capture scorer credentials, recordings or transcripts.
- [ ] Measure feed requests, valid imports, empty schedules, throttling, last successful sync and update-to-display lag. For transcription, track latency and token counts only when returned by the provider.
- [ ] Replay a recorded public schedule fixture against the API and benchmark concurrent reads during updates. Publish p50 and p95 response times and conflict counts alongside test results.

**Acceptance check** — A provider timeout creates a failed-import event and leaves the last successful timestamp unchanged. Slow reads and stale data can be diagnosed separately.

## Phase 4 · Advanced features

Add a replayable scoring timeline and live spectator updates.

- [ ] Store ordered match events with revision, source and correction reason. Derive the displayed total from replay and reconcile it with the current score before enabling the timeline.
- [ ] Use revision-aware polling for serverless deployments. Show the last confirmed score and time when offline and resume from the last seen event after reconnection.

**Acceptance check** — Two spectators converge on the same score after a correction, duplicate delivery and a disconnect. A replay produces the same totals as the public board.
