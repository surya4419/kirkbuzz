# Implementation Plan: Krikbuzz Live

## Overview

The plan follows the phased build in Requirement 20.1 and the Phased Build Mapping in the design: Phase 0 (skeleton and deploy), Phase 1 (engine), Phase 2 (models, simulator, replay, WS), Phase 3 (auth), Phase 4 (match screen), Phase 5 (predictions), Phase 6 (chat), Phase 7 in steps a, b and c (AI), Phase 8 (polish), Phase 9 (PWA, push, extras) and Phase 10 (README and final check).

The implementation language is JavaScript (ES modules) on Node.js for the server and React (Vite, Tailwind, React Router) for the web client, as stated in the design. Tests use Vitest, Supertest and Playwright.

Each phase is one top-level task, followed by a checkpoint task that ends the phase. Phase 7 has three steps (7a, 7b, 7c), and each step has its own checkpoint.

Every checkpoint means the following, in order:

1. Run the full test suite and show the real, unedited console output with the passed and failed counts (Req 19.8).
2. Do not continue while any test fails. Fix the code under test and keep every existing assertion, test case and test ID (Req 19.9, 19.10).
3. Deploy and test the phase on the live link.
4. After the user has tested on the live link, commit with the unedited test output in the commit record and push to the public GitHub repository (Req 20.5).

## Tasks

- [x] 1. Phase 0: Skeleton and deploy
  - [x] 1.1 Create the project scaffold
    - Create the root `package.json` (ES modules) with scripts for `build`, `start`, `test` (Vitest with `--run`) and `test:e2e`, the `web/` Vite + React + Tailwind + React Router app shell, the `server/src` and `tests/` folders from the design's Folder Layout, and the Vitest config
    - Add `.gitignore` that excludes `.env`, `node_modules` and build output
    - Add `.env.example` listing every Config variable name (`PORT`, `MONGODB_URI`, `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `AI_DAILY_CAP`, `COMMENTARY_BATCH`, `BALL_INTERVAL_MS`, VAPID keys, `REDIS_URL`) with placeholder values only
    - Use only stack libraries: Express, Zod, Mongoose, bcryptjs, jsonwebtoken, ws, Vitest, Supertest, Playwright. Do not add fast-check, web-push, a Redis client or axe-core here
    - _Requirements: 1.4, 1.5, 20.10_

  - [x] 1.2 Implement the config validator
    - Write `server/src/config.js` with a Zod env schema, `validateConfig(env)` returning `{ ok, config }` or `{ ok: false, missing, invalid }`, and `parseBallInterval(raw)` returning `{ value, warning? }` (integer 500 to 3000, else 2500 with a warning)
    - Required variables: `MONGODB_URI`, `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`. Apply defaults for `PORT`, `AI_DAILY_CAP` (500), `COMMENTARY_BATCH` (6, integer 1 to 50) and `BALL_INTERVAL_MS`
    - _Requirements: 1.1, 1.4, 1.6, 3.2, 3.3_

  - [x] 1.3 Write property test for startup configuration validation
    - **Property 35: Startup configuration validation**
    - **Validates: Requirements 1.6**
    - Requires fast-check. Ask the user for approval before adding it (Req 20.4). If approval is not given, write the same cases as table-driven Vitest tests

  - [x] 1.4 Implement the Express app factory, error handling and bootstrap
    - Write `lib/errors.js` (`AppError(code, status, message, fields?)`), `middleware/errorHandler.js` (maps `AppError`, `ZodError` and Mongo `E11000` to the Error_Envelope, and unexpected errors to `INTERNAL` 500 with no stack trace), `middleware/notFoundApi.js` and `routes/health.js` (`200 { status: "ok" }`, no AI provider call)
    - Write `app.js` as a factory with injected dependencies: serve the Vite build, `/api` routes, `/api/*` unknown route returns 404 NOT_FOUND JSON, and any other GET without a static match returns `index.html`
    - Write `index.js`: on a failed `validateConfig`, log every missing name, do not listen, and `process.exit(1)` within 5 seconds. Otherwise listen on one port from Config. Log the `BALL_INTERVAL_MS` warning when present
    - _Requirements: 1.1, 1.2, 1.3, 1.6, 1.7, 1.8, 5.3, 5.4, 5.5, 5.7, 5.8_

  - [x] 1.5 Write tests F1-F2 and skeleton unit tests
    - F1: GET `/api/health` returns 200 `{ status: "ok" }` and is served without any AI provider call. F2: non-`/api` GET returns `index.html`, while an unknown `/api` path returns 404 JSON and never `index.html`
    - Add unit tests for the Error_Envelope shapes, the 500 body without a stack trace, the missing-config exit path and the `BALL_INTERVAL_MS` warning
    - Include the test ID in each test case name
    - _Requirements: 1.2, 1.3, 1.6, 1.7, 1.8, 5.8, 19.1_

  - [x] 1.6 Add deployment configuration
    - Add a `render.yaml` (or equivalent committed config) with build and start commands for one Render free web service, and make the `start` script run the built server
    - Document the external ping of `/api/health` in `.env.example` comments and a short deploy note in the README stub, with no secret values
    - _Requirements: 1.1, 1.4, 20.10_

- [x] 2. Checkpoint - Phase 0 complete
  - Run the full test suite and show the real console output with pass and fail counts. Deploy to Render and check `/api/health` and the SPA fallback on the live link. After the user has tested, commit with the test output and push. Ensure all tests pass, ask the user if questions arise.

- [x] 3. Phase 1: Cricket engine
  - [x] 3.1 Define engine state and format helpers
    - Write `engine/state.js` with the `InningsState` factory (batters, bowlers, extras, `overBalls`, `target`) and the Outcome validation (run range 0 to 6, bye 1 to 6, known types and dismissals)
    - Write `engine/format.js` with `formatOvers(legalBalls)` and `runRate(runs, legalBalls)` (`'0.00'` when no legal balls)
    - _Requirements: 2.6, 2.7, 2.14_

  - [x] 3.2 Implement bowler selection
    - Write `engine/bowlerSelect.js` with `selectBowler(state)`: eligible bowlers have fewer than 24 legal balls and are not `prevOverBowler`, using a deterministic rotation. Return `{ ok: false, reason: 'NO_BOWLER_AVAILABLE' }` when none is eligible
    - _Requirements: 2.10, 2.11, 2.15_

  - [x] 3.3 Implement `applyBall`
    - Write `engine/applyBall.js` as a pure function that deep-clones with `structuredClone` and validates before computing. Implement runs, wide and no-ball (`1 + r` to total and extras, no legal ball), bye, wicket and run out (bowler tally unchanged), strike swaps (odd runs, plus the end-of-over swap), over end bowler selection, and innings end on 10 wickets, 120 legal balls or a chase above target
    - Return the ball record `{ innings, over, ball, delivery, legal, batter, nonStriker, bowler, runs, extras, extraType, totalRuns, wicket, dismissal, score }` with a 0-based `over`
    - Return `{ ok: false, error: { reason }, state }` with the original state for invalid outcomes, outcomes after the innings has ended, and no available bowler
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.8, 2.9, 2.12, 2.13, 2.14, 2.15_

  - [x] 3.4 Write property test for purity and determinism
    - **Property 1: applyBall is pure and deterministic**
    - **Validates: Requirements 2.1**
    - Build the `arbOutcome` and `arbValidState` generators (states built by folding generated outcomes through the engine) in `tests/properties/generators.js`

  - [x] 3.5 Write property test for the team total invariant
    - **Property 2: Team total equals batter runs plus extras**
    - **Validates: Requirements 2.13, 2.2, 2.3**

  - [x] 3.6 Write property test for ball accounting by outcome type
    - **Property 3: Ball accounting by outcome type**
    - **Validates: Requirements 2.2, 2.3, 2.4, 2.5**

  - [x] 3.7 Write property test for strike rotation
    - **Property 4: Strike rotation**
    - **Validates: Requirements 2.8, 2.9**

  - [x] 3.8 Write property test for bowler selection constraints
    - **Property 5: Bowler selection constraints**
    - **Validates: Requirements 2.10, 2.11**

  - [x] 3.9 Write property test for innings end conditions
    - **Property 6: Innings ends exactly on its terminal conditions**
    - **Validates: Requirements 2.12, 2.14**

  - [x] 3.10 Write property test for invalid outcomes
    - **Property 7: Invalid outcomes leave state unchanged**
    - **Validates: Requirements 2.14, 2.15**

  - [x] 3.11 Write property test for overs and run-rate formatting
    - **Property 8: Overs and run-rate formatting**
    - **Validates: Requirements 2.6, 2.7**

  - [x] 3.12 Write engine unit tests E1-E10
    - One or more Vitest cases per ID in `tests/engine/`, with the ID in each test name: wide, no-ball, bye, wicket, run out, overs format and run rate, strike swaps, end-of-over swap and bowler change, 4-over bowler cap and no consecutive overs, innings end and chase end, invalid outcome and no-bowler errors
    - If the original test sheet defines specific cases for E1-E10, map those cases instead
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 2.10, 2.11, 2.12, 2.13, 2.14, 2.15, 19.1_

- [x] 4. Checkpoint - Phase 1 complete
  - Run the full test suite and show the real console output with pass and fail counts. Check that the live link still serves after the deploy. After the user has tested, commit with the test output and push. Ensure all tests pass, ask the user if questions arise.

- [x] 5. Phase 2: Models, simulator, replay and WebSocket
  - [x] 5.1 Implement models, indexes and seeding
    - Write `lib/rng.js` and `lib/clock.js` (injectable), the nine Mongoose models (`users`, `matches`, `players`, `balls`, `predictions`, `chats`, `commentary`, `aiUsage`, `pushSubs`) and `models/indexes.js` with every index in the design (ball TTL 604,800 s, chat TTL 86,400 s, unique `(matchId, seq)`, unique `users.email`, unique prediction key, and the other listed indexes). Use `maxPoolSize` 10
    - Write `models/seed.js`: seed only when all nine collections are empty or absent (one `demo` match, two teams, 11 players each, the Admin user with a bcryptjs hash). Abort startup when `ADMIN_EMAIL` or `ADMIN_PASSWORD` is empty or index creation fails
    - Map `E11000` to `DUPLICATE` and leave the existing document unchanged
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 4.9, 4.10, 3.12_

  - [x] 5.2 Implement the Ball_Store and Ring_Buffer
    - Write `store.insertBall`, `store.ballsSince(matchId, since, limit?)` and `store.maxSeq(matchId)` in `models/Ball.js`
    - Write `ws/ringBuffer.js` with capacity 500, `push`, `latestSeq`, `oldestSeq` and `since(n)` (returns `null` when the buffer cannot cover `n + 1`). Fill it from the last 500 stored balls at startup
    - _Requirements: 7.4, 7.11, 7.17, 3.7, 3.8_

  - [x] 5.3 Write property test for the ring buffer
    - **Property 11: Ring buffer keeps the last 500**
    - **Validates: Requirements 7.17**

  - [x] 5.4 Implement the Match_Queue, sampler and Simulator
    - Write `sim/matchQueue.js` (per-match promise chain where a rejected task never blocks the chain), `sim/sampler.js` (`sampleOutcome(rng)` with weights dot 33, single 34, two 8, three 1, four 11, six 5, wicket 4.5, extras 3.5) and `sim/roster.js` (Hyderabad Falcons `f1`-`f11` bat first, Coastal Chargers `c1`-`c11` bowl, 4 overs each)
    - Write `sim/simulator.js` with `start`, `stop` and `simulate(matchId, action)` for `ball`, `wicket`, `boundary` and `reset`. Run every delivery through the queue with the pipeline: `applyBall`, persist, ring push, broadcast. Commit engine state and Seq only after the insert succeeds. On insert failure broadcast nothing and keep state and Seq unchanged
    - Resume from `maxSeq + 1` (or 1), rebuild state by folding the current cycle's stored balls, retry every 5 seconds when the store is unreadable, schedule ticks against a target time, start the first tick within 5 seconds, and roll over to a new Cycle in the same tick with a gap of 3 seconds or less. Seq never resets
    - Return `NOT_FOUND` for an unknown match and `VALIDATION` for an unsupported action, with state and Seq unchanged
    - _Requirements: 3.1, 3.2, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 3.10, 3.11, 3.12, 3.13, 3.14, 7.4, 7.5_

  - [x] 5.5 Write property test for persist before broadcast
    - **Property 12: Persist before broadcast**
    - **Validates: Requirements 7.4, 7.5, 3.6**

  - [x] 5.6 Write property test for Seq continuity
    - **Property 15: Seq continuity across cycles and restarts**
    - **Validates: Requirements 3.5, 3.6, 3.7, 3.8**

  - [x] 5.7 Write property test for ball interval parsing
    - **Property 16: Ball interval parsing**
    - **Validates: Requirements 3.2, 3.3**

  - [x] 5.8 Implement the hub, replay and presence
    - Write `ws/messages.js` (ball message builder with every required field and `commentarySource` of `library`, `gemini` or `template`), `ws/presence.js` (`someoneWatching()`, new sockets start visible, disconnect removes the entry) and `ws/replay.js` (`normaliseSince(raw, latest)` and `replayPlan`)
    - Write `ws/hub.js`: attach to the HTTP server with `noServer` and accept only the `/ws` upgrade path. Close with 1008 for a missing or unknown `matchId`. Subscribe first, read the backlog from the ring buffer or Mongo, send it ascending, then flush buffered live balls while skipping already sent Seq. Close with 1011 when the backlog fails. Serialise each broadcast once. Terminate sockets with `bufferedAmount` above 1,048,576. Send an application `ping` every 25 seconds. Handle the client `visibility` message and ignore malformed messages. No per-IP cap
    - _Requirements: 7.1, 7.2, 7.3, 7.6, 7.7, 7.8, 7.9, 7.11, 7.12, 7.13, 7.14, 7.15, 7.16, 8.11_

  - [x] 5.9 Write property test for gapless replay
    - **Property 9: Gapless replay for any since**
    - **Validates: Requirements 7.11, 7.12, 7.14, 19.7**
    - Use `arbSince(latest)` over 0 to latest + 10 and at least 100 generated cases

  - [x] 5.10 Write property test for since normalisation
    - **Property 10: since normalisation**
    - **Validates: Requirements 7.15**

  - [x] 5.11 Write property test for ball message completeness
    - **Property 13: Ball message completeness**
    - **Validates: Requirements 7.2, 12.9**

  - [x] 5.12 Write property test for presence
    - **Property 19: Presence**
    - **Validates: Requirements 8.11**

  - [x] 5.13 Implement the match REST routes
    - Add `routes/matches.js` and `routes/balls.js`: GET `/api/matches`, GET `/api/matches/:id` (`{ match, state, squads }`, 404 for unknown), GET `/api/matches/:id/balls?since=N` (integer 0 to 2,147,483,647, ascending, empty list when none, 400 VALIDATION for a bad value, 404 for an unknown match), with a `validate` middleware using Zod
    - _Requirements: 5.1, 5.2, 5.5, 5.6, 5.7, 5.9, 5.10_

  - [x] 5.14 Write property test for the balls-since query
    - **Property 14: Balls-since query**
    - **Validates: Requirements 5.6, 5.9**

  - [x] 5.15 Wire the bootstrap
    - Update `index.js` to connect to Mongo, create indexes, seed, create the HTTP server, attach the hub, fill the ring buffer, and start the Simulator. Abort on index or seed failure before accepting requests. The `demo` match starts bowling within 5 seconds
    - _Requirements: 1.1, 3.1, 4.8, 4.10, 7.1_

  - [x] 5.16 Implement the client store, backoff and WebSocket client
    - Write `web/src/store/matchStore.js` (`lastSeq`, `balls`, `ingest`, `merge`, `missing`: discard `seq <= lastSeq`, append `lastSeq + 1`, flag a gap otherwise), `web/src/store/backoff.js` (`backoffDelay(attempt, rand)`: 0.5 s doubling to a 10 s cap, jitter ±20%) and `web/src/api/ws.js`
    - The WS client connects with `since=lastSeq`, fetches `GET /balls?since=lastSeq` on a gap and merges ascending, retries a failed gap fetch with backoff for at most 5 attempts while keeping stored balls unchanged, reconnects with backoff and resets the delay after a successful connection, starts an attempt within 100 ms on `online` and on `visibilitychange` to visible while down, sends `visibility` within 1 second, exposes connection state (connected, reconnecting, disconnected) and shows reconnecting within 1 second and caught-up after the merge
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7, 8.8, 8.9, 8.10_

  - [x] 5.17 Write property test for the client store merge
    - **Property 17: Client store merge**
    - **Validates: Requirements 8.1, 8.3, 8.5**

  - [x] 5.18 Write property test for reconnect backoff
    - **Property 18: Reconnect backoff**
    - **Validates: Requirements 8.6**

  - [x] 5.19 Write the 50-client fan-out test
    - Write `tests/realtime.mjs`: connect 50 concurrent `ws` clients, broadcast a sequence of balls, and exit 0 only if every client receives every ball within 1000 ms of publication with consecutive Seq, no gaps and no duplicates. On any late, missing or duplicate ball, print the client identifier and the Seq and exit non-zero
    - _Requirements: 7.10, 19.5, 19.6_

  - [x] 5.20 Write tests R1-R7
    - Vitest tests with the ID in each name, using real `ws` clients on an ephemeral port and fakes for clock and rng: close code 1008, close 1011 on backlog failure, `terminate()` of a slow socket while others continue, 25-second ping with a fake timer, single serialisation (spy on `JSON.stringify`), simulator weights total 100, cycle rollover, resume from `max(seq) + 1`, unreadable store retry, indexes and seed idempotence, and the balls-since route
    - If the original test sheet defines specific cases for R1-R7, map those cases instead
    - _Requirements: 3.4, 3.5, 3.7, 3.9, 4.2, 4.3, 4.4, 4.8, 5.6, 7.6, 7.7, 7.8, 7.13, 7.16, 19.2_

- [x] 6. Checkpoint - Phase 2 complete
  - Run the full test suite and `node tests/realtime.mjs`, and show the real console output with pass and fail counts. Check the stream and a reconnect on the live link, and confirm the TTL and unique indexes in Atlas. After the user has tested, commit with the test output and push. Ensure all tests pass, ask the user if questions arise.

- [x] 7. Phase 3: Authentication and roles
  - [x] 7.1 Implement the limiter and auth middleware
    - Write `lib/limiter.js` with `createSlidingLimiter({ limit, windowMs, clock })` returning `{ allowed, retryAfterSec }`, where rejected requests are not counted
    - Write `middleware/requireAuth.js` (missing, malformed, tampered or expired JWT returns 401 UNAUTHORIZED), `middleware/requireRole.js` (403 FORBIDDEN) and `middleware/rateLimit.js` (429 with `Retry-After`)
    - _Requirements: 6.8, 6.9, 6.10, 6.11_

  - [x] 7.2 Implement signup and login
    - Write `routes/auth.js` and the Auth service: Zod validation (email 3 to 254 characters in valid format, password 8 to 72), role always `fan` and taken only from the stored record, bcryptjs hash, case-insensitive duplicate check returning 409 EMAIL_TAKEN, JWT with a 7-day expiry, identical 401 body and message for wrong password and unknown email, failed-login limiter of 5 per 15 minutes per IP and email (successful logins not counted, 429 RATE_LIMITED)
    - Write `toPublicUser` and use it in every route so no response contains `passwordHash`
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.11, 6.12_

  - [x] 7.3 Implement the admin simulate route
    - Write `routes/simulate.js`: POST `/api/matches/:id/simulate` with `requireAuth` then `requireRole('admin')`, Zod-checked `action`, calling `simulator.simulate` through the Match_Queue and returning `200 { ok: true, seq }`. Unknown match returns 404 and an unsupported action returns 400, with state and Seq unchanged
    - _Requirements: 3.13, 3.14, 6.8, 6.10_

  - [x] 7.4 Write property test for signup, role and public user shape
    - **Property 34: Signup, role and public user shape**
    - **Validates: Requirements 6.1, 6.2, 6.3, 6.7, 6.12**

  - [x] 7.5 Write tests A1-A7
    - Supertest tests with the ID in each name: signup and login success, `EMAIL_TAKEN` case-insensitively, validation errors with the field list, identical login failure bodies, JWT expiry of 7 days, login limiter with 5 failures per 15 minutes, admin 401 versus 403, simulate success, unknown match and unsupported action, and no `passwordHash` in any response
    - If the original test sheet defines specific cases for A1-A7, map those cases instead
    - _Requirements: 3.13, 3.14, 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 6.9, 6.10, 6.11, 6.12, 19.2_

- [x] 8. Checkpoint - Phase 3 complete
  - Run the full test suite and show the real console output with pass and fail counts. Sign up, log in and call the simulate route as Admin and as a Fan on the live link. After the user has tested, commit with the test output and push. Ensure all tests pass, ask the user if questions arise.

- [x] 9. Phase 4: Match screen
  - [x] 9.1 Set up design tokens, fonts and themes
    - Write `styles/tokens.css` with the light and dark tokens from the design (`--bg`, `--surface`, `--ink`, `--ink-muted`, `--accent`, `--four`, `--six`, `--wicket`, `--extra`, `--border`) set by `[data-theme]` and defaulting to `prefers-color-scheme`, and map Tailwind colours to the variables
    - Self-host Barlow Condensed (600, 700, tabular numerals) and Figtree in `web/public/fonts` with `font-display: swap`. Apply a 44 by 44 px minimum size to interactive controls and a 3 px focus ring using `--accent`
    - _Requirements: 15.5, 16.7, 16.8_

  - [x] 9.2 Build the app shell, routing and screens
    - Write `App.jsx` and `routes.jsx` with the header, nav, `<main id="main" tabindex="-1">` and footer landmarks, and a skip link as the first focusable element that moves focus to `#main`
    - Build the seven screens: match list, match centre, sign in, sign up (inline field errors from `error.fields`), profile, admin and 404 (with a control to the match list). Add an auth context and `api/client.js`. Omit the admin link unless the role is `admin`, show the blocked state for a non-admin who opens the admin route, and let Guests view matches, scorecards and balls
    - _Requirements: 6.13, 15.1, 15.6, 15.7, 15.8, 16.1, 16.2_

  - [x] 9.3 Build the score block, Over_Tape, ball chips and state views
    - Write `ScoreBlock` (sticky at the top above the tab content), `BallChip` (visible text label `0`, `1` to `3`, `4`, `6`, `W`, `Wd`, `Nb`, `B` and an `aria-label` such as "Over 6.2, four runs", with shape cues as well as colour), `OverTape` (exactly one chip per delivery of the current over, in order, cleared when a new over starts) and `StateView` with the eight distinct states: loading, empty, error, reconnecting, caught-up, locked, rate-limited and blocked
    - _Requirements: 15.2, 15.3, 15.9, 16.6_

  - [x] 9.4 Build the tabs and the announcer
    - Write `Tabs` following the WAI-ARIA tabs pattern (`role="tablist"`, `role="tab"` with `aria-selected`, roving `tabindex`, one visible `role="tabpanel"`) in the order Live, Scorecard, Predict, Chat, Ask, with a pure `nextTabIndex(current, key, count)` for Right, Left, Home, End and wrap-around
    - Write `store/announcer.js` (`createAnnouncer()`): queue messages only for wickets, fours, sixes and over ends, flush in arrival order to one `aria-live="polite"` region at one message per 1-second slot, and drop none
    - _Requirements: 15.4, 16.3, 16.4, 16.5_

  - [x] 9.5 Build the Live and Scorecard tabs
    - Live tab: ball list with commentary and an "AI" label only when `commentarySource` is `gemini`, stop auto-scroll when the user is more than 80 px above the newest ball and show a "N new balls" control that scrolls to the newest ball within 500 ms and hides itself, and show the "Catch me up" banner (balls missed and current score) after 60 seconds or more away with at least one missed ball
    - Scorecard tab: batters, bowlers, extras and fall of wickets from the match state
    - Stub the Predict, Chat and Ask tab panels with the empty state until their phases
    - _Requirements: 15.10, 15.11, 15.13, 8.8, 8.9_

  - [x] 9.6 Write property test for tab keyboard navigation
    - **Property 36: Tab keyboard navigation**
    - **Validates: Requirements 16.3**

  - [x] 9.7 Write property test for announcement filtering and order
    - **Property 37: Announcement filtering and order**
    - **Validates: Requirements 16.4, 16.5**

  - [x] 9.8 Write property test for ball chip labelling
    - **Property 38: Ball chip labelling**
    - **Validates: Requirements 16.6, 15.3**

  - [x] 9.9 Write the contrast unit test
    - Compute the WCAG contrast ratio for every text and background token pair in both themes (4.5:1 for small text, 3:1 for large text and chip borders) and treat the test as the source of truth for the hex values
    - _Requirements: 16.7_

  - [x] 9.10 Write Playwright tests U1-U5 (Phase 4 part)
    - Include the ID in each test name. Cover the sticky score block, the Over_Tape chips, tab keyboard use, the skip link focus move, the "N new balls" control and the "Catch me up" banner, guest viewing and the 404 and blocked screens
    - If the original test sheet defines specific cases for U1-U5, map those cases instead
    - _Requirements: 6.13, 15.2, 15.3, 15.4, 15.7, 15.8, 15.10, 15.11, 15.13, 16.1, 16.2, 16.3, 19.4_

- [x] 10. Checkpoint - Phase 4 complete
  - Run the full test suite including the Playwright tests and show the real console output with pass and fail counts. Check the match screen on a phone-sized viewport on the live link, in both themes. After the user has tested, commit with the test output and push. Ensure all tests pass, ask the user if questions arise.

- [x] 11. Phase 5: Predictions and leaderboard
  - [x] 11.1 Implement scoring helpers
    - Write `services/scoring.js` with `bucketOf(runs)`, `overRuns(deliveries)` (sum of runs plus extras of every delivery, wides included) and `scoreOver(predictedBucket, overRuns)` (10 for the containing bucket, 3 for an adjacent one, 0 otherwise, with `0-5` and `11+` not adjacent)
    - _Requirements: 9.7_

  - [x] 11.2 Implement the Prediction_Service
    - Write `services/predictions.js` and `routes/predictions.js`: POST `/api/matches/:id/predictions` (fan only, Zod bucket check returning 400 VALIDATION, 401 for a Guest). Track `openOver` in the Match_Queue context: accept only `over === openOver` of the current innings, else 409 LOCKED. A second prediction by the same user for the same over returns 409 DUPLICATE and keeps the first (the unique index is the final guard)
    - Lock inside the queue when the first delivery of an over is processed, then move `openOver` to `n + 1` and broadcast `prediction_window { matchId, innings, over }`
    - Settle when the sixth legal ball is applied with `updateOne({ _id, scored: false }, ...)` and `$inc` on `users.points` only when the modified count is 1, so a repeated settlement changes nothing
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.7, 9.8, 9.9_

  - [x] 11.3 Implement the Leaderboard_Service
    - Write `services/leaderboard.js` and `routes/leaderboard.js`: `rank(entries)` sorted by points descending, then `createdAt` ascending, then `userId` ascending, with ties sharing the lowest rank, at most 100 entries. All-time uses `users.points`. The `match` scope aggregates `predictions` (`$group`, `$match points > 0`, `$lookup` for display names) and returns 404 NOT_FOUND for an unknown match. An empty result returns success with an empty list
    - Broadcast a `leaderboard` message within 2 seconds when scoring changes points, coalesced to at most one per second
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5, 10.6_

  - [x] 11.4 Build the Predict tab
    - Three bucket buttons, status text ("Open for over N", "Locked"), the user's current prediction, the locked state on `LOCKED` or a closed window, the rate-limited state, and a leaderboard with an All-time and This match toggle that updates from `leaderboard` messages. Guests see a prompt to sign in
    - _Requirements: 9.1, 9.4, 9.9, 10.1, 10.2, 10.4, 15.9_

  - [x] 11.5 Write property test for over scoring
    - **Property 21: Over scoring**
    - **Validates: Requirements 9.7**

  - [x] 11.6 Write property test for idempotent scoring
    - **Property 22: Scoring is idempotent**
    - **Validates: Requirements 9.8**

  - [x] 11.7 Write property test for prediction acceptance and locking
    - **Property 20: Prediction acceptance and locking**
    - **Validates: Requirements 9.1, 9.2, 9.3, 9.4, 9.5**

  - [x] 11.8 Write property test for leaderboard ordering and ranking
    - **Property 23: Leaderboard ordering and ranking**
    - **Validates: Requirements 10.1, 10.2, 10.3**

  - [x] 11.9 Write tests P1-P8
    - Vitest and Supertest tests with the ID in each name: valid and invalid bucket, window open and lock on the first delivery, `LOCKED` for current, past and far-future overs, `DUPLICATE`, Guest 401, scoring 10, 3 and 0, repeated settlement, `prediction_window` broadcast, leaderboard scopes, tie order and the 2-second leaderboard broadcast
    - If the original test sheet defines specific cases for P1-P8, map those cases instead
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.7, 9.8, 9.9, 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 19.3_

- [x] 12. Checkpoint - Phase 5 complete
  - Run the full test suite and show the real console output with pass and fail counts. Make a prediction, watch it lock and score, and check the leaderboard on the live link with two accounts. After the user has tested, commit with the test output and push. Ensure all tests pass, ask the user if questions arise.

- [ ] 13. Phase 6: Chat and moderation
  - [ ] 13.1 Implement normalisation and the local blocklist
    - Write `ai/normalise.js` (`normalise(text)`: lower-case, strip accents with NFD and mark removal, map `@`->`a`, `0`->`o`, `$`->`s`, `1`->`i`, `3`->`e`, `5`->`s`, `7`->`t`, collapse runs of 3 or more identical characters to 2, idempotent) and `ai/blocklist.json` with English, Hindi/Hinglish (Latin and Devanagari) and Telugu (Telugu script and Latin transliteration) terms
    - Write `ai/moderation.js` with `isBlocked(normalised, blocklist)` and `moderate(text)` returning `{ abusive, source }`
    - _Requirements: 11.5, 11.6, 11.7_

  - [ ] 13.2 Implement the Chat_Service, abuse check and routes
    - Write a minimal `ai/geminiClient.js` with `generate({ purpose, prompt, timeoutMs })` returning `{ ok: true, text }` or `{ ok: false, reason }`, using an `AbortController` timeout and an injectable transport. The daily budget is added in Phase 7b
    - Write `services/chat.js` and `routes/chat.js`: POST `/api/matches/:id/chat` in the order auth (401 for Guests), Zod length check (1 to 200 after trim, 400 VALIDATION), per-user limiter (5 per rolling 10 seconds, the 6th gets 429 with `Retry-After`), local blocklist (422 ABUSE with no Gemini call), Gemini abuse check with a 1.5-second timeout, then store and broadcast a `chat` message within 1 second. Cache an abuse result by normalised text in an LRU of 1000 entries. A timeout or error uses the local result, is not cached and the message is accepted
    - GET `/api/matches/:id/chat` returns the 50 newest messages in ascending creation order. Without a Gemini key the abuse check is skipped
    - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.7, 11.8, 11.9, 11.10, 11.11, 11.13_

  - [ ] 13.3 Build the Chat tab
    - Render messages as React text nodes only (no `dangerouslySetInnerHTML`), an input with a 200-character counter, the empty state, the rate-limited state using `Retry-After`, and a sign-in prompt for Guests. Update from `chat` messages
    - _Requirements: 11.1, 11.12, 11.13, 15.9_

  - [ ] 13.4 Write property test for normalisation and blocklist matching
    - **Property 24: Moderation normalisation and blocklist matching**
    - **Validates: Requirements 11.5, 11.6, 11.7**

  - [ ] 13.5 Write property test for the sliding-window rate limit
    - **Property 26: Sliding-window rate limit**
    - **Validates: Requirements 11.3, 13.10**

  - [ ] 13.6 Write property test for chat and ask input validation
    - **Property 25: Chat and ask input validation**
    - **Validates: Requirements 11.2, 13.2**
    - Cover the chat length rule here. Extend the same test with the ask length rule when the Ask route is built in Phase 7c

  - [ ] 13.7 Write property test for the recent chat query
    - **Property 27: Recent chat query**
    - **Validates: Requirements 11.13**

  - [ ] 13.8 Write tests C1-C7
    - Supertest and Vitest tests with the ID in each name, using a fake Gemini client: store and broadcast, validation lengths, 6th message rate limit with `Retry-After`, Guest 401, blocklist hit without a Gemini call, cached abuse result reuse, Gemini abuse verdict, Gemini timeout falling back to the local result and not cached, the 50-message query, and a Playwright case that `<img onerror>` input renders as literal text
    - If the original test sheet defines specific cases for C1-C7, map those cases instead
    - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.5, 11.7, 11.8, 11.9, 11.10, 11.11, 11.12, 11.13, 19.3_

- [ ] 14. Checkpoint - Phase 6 complete
  - Run the full test suite and show the real console output with pass and fail counts. Chat between two accounts on the live link and check that obfuscated abuse is blocked. After the user has tested, commit with the test output and push. Ensure all tests pass, ask the user if questions arise.

- [ ] 15. Phase 7a: Commentary library, templates and validator
  - [ ] 15.1 Implement the Commentary_Validator and templates
    - Write `ai/validator.js` with `validateLine(line, { squadNames, maxLen = 120 })` that rejects any digit, any number word (zero to twenty, thirty to ninety, hundred, thousand, ordinals, case-insensitive on word boundaries), a person-name-like token not in the current squads (sentence-start capitals ignored through a lower-cased known-names set and a small allow-list), and length above the maximum
    - Write `ai/templates.js` with `templateLine(ball, names, rng)` that never contains digits or number words
    - _Requirements: 12.2, 12.5_

  - [ ] 15.2 Implement the library and line selection
    - Write `ai/library.json` keyed `batterId:bowlerId:outcome`, a build-time script that checks every library line with the validator, the seeding of the `commentary` collection, and `ai/commentary.js` with `selectLine({ ball, library, pendingLines, templates, rng })` returning `{ text, source }` (a Gemini pending line, else a library line, else a template line)
    - _Requirements: 12.1, 12.2, 12.9_

  - [ ] 15.3 Wire commentary into the ball pipeline
    - Attach the selected line and `commentarySource` to each ball inside the Match_Queue before persisting, with no network wait, so the ball is broadcast within 200 ms
    - _Requirements: 12.1, 12.2, 12.8, 12.9_

  - [ ] 15.4 Write property test for the commentary validator
    - **Property 28: Commentary validator rejects invented content**
    - **Validates: Requirements 12.5**

  - [ ] 15.5 Write property test for commentary fallback and source labelling
    - **Property 29: Commentary fallback and source labelling**
    - **Validates: Requirements 12.1, 12.2, 12.6, 12.7, 12.9**
    - Use the `arbGeminiBatch` generator with a fake pending-lines map. The Gemini-batch part is exercised again in Phase 7b

  - [ ] 15.6 Write tests I (Phase 7a part)
    - Vitest tests with the IDs from the I1-I10 set that cover the library hit, template fallback, validator rejections, the 120-character limit, source labelling and the broadcast-within-200-ms check
    - Map the I IDs to cases from the original test sheet when it defines them, and keep each ID in the test name
    - _Requirements: 12.1, 12.2, 12.5, 12.8, 12.9, 19.3_

- [ ] 16. Checkpoint - Phase 7a complete
  - Run the full test suite and show the real console output with pass and fail counts. Check on the live link that every ball has a commentary line and a source. After the user has tested, commit with the test output and push. Ensure all tests pass, ask the user if questions arise.

- [ ] 17. Phase 7b: Gemini client, budget, batching and presence gating
  - [ ] 17.1 Add the AI_Budget to the Gemini_Client
    - Write `ai/budget.js` with `dayKey(now)` (UTC `YYYY-MM-DD`), `tryReserve(day)` (false when the count is at `AI_DAILY_CAP`, initialised from `aiUsage`, safe under concurrent calls) and `record(day)` (`$inc` by exactly 1 after every call, success or failure)
    - Update `geminiClient.generate` to return `BUDGET` without a network call when the cap is reached, with timeouts of 1.5 s for moderation, 5 s for commentary batches and 5 s for ask classification. A new UTC day starts at 0. Without `GEMINI_API_KEY` run in fallback-only mode
    - _Requirements: 12.10, 12.11_

  - [ ] 17.2 Implement the batcher and commentary look-ahead
    - Write `ai/batcher.js` with `shouldRequestBatch({ ballsSinceLastBatch, batchSize, watching })` and the look-ahead: the Simulator pre-draws the next `COMMENTARY_BATCH` outcomes, folds them through `applyBall` on a copy of the state to learn batter, bowler and outcome per upcoming Seq, and sends one batch request expecting JSON `{ lines: [{ seq, text }] }`
    - Validate each returned line on its own and store valid lines in `pendingLines: Map<seq, line>`. A failure, a 5-second timeout or an unparseable response stores nothing and is not retried
    - _Requirements: 12.3, 12.4, 12.6, 12.7_

  - [ ] 17.3 Wire batching into the Simulator and presence
    - Request a batch every `COMMENTARY_BATCH` balls only while `someoneWatching()` is true, make no commentary call otherwise, and never await the AI worker in a tick. Pass presence into the Simulator. Set `commentarySource` to `gemini` only for a validated line taken from `pendingLines`
    - _Requirements: 12.3, 12.4, 12.7, 12.8, 12.9_

  - [ ] 17.4 Write property test for batching, presence and budget
    - **Property 30: Batching, presence and budget**
    - **Validates: Requirements 12.3, 12.4, 12.10, 12.11**

  - [ ] 17.5 Write tests I (Phase 7b part)
    - Vitest tests with a fake Gemini client that is scripted for success, timeout, error and garbage: batch cadence, zero calls while nobody watches, budget cap and the next-day reset with a fake clock, count incremented once per call, partly invalid batch keeps valid lines, no retry after a failure, and the tick never waits on Gemini. Also re-run the Property 29 cases with real batch parsing
    - Keep each I ID in the test name and map them to the original test sheet when it defines them
    - _Requirements: 12.3, 12.4, 12.6, 12.7, 12.8, 12.9, 12.10, 12.11, 19.3_

- [ ] 18. Checkpoint - Phase 7b complete
  - Run the full test suite and show the real console output with pass and fail counts. On the live link, check that Gemini lines appear while the page is open and that the AI count in `aiUsage` stays below the cap. After the user has tested, commit with the test output and push. Ensure all tests pass, ask the user if questions arise.

- [ ] 19. Phase 7c: Ask the match and innings summary
  - [ ] 19.1 Implement Intents, the matcher, queries and answer templates
    - Write `ai/ask/intents.js` (closed Zod discriminated union: `CURRENT_SCORE`, `RUN_RATE`, `LAST_WICKET`, `TOP_SCORER`, `PLAYER_RUNS`, `PLAYER_WICKETS`, `BEST_BOWLER`, `BOUNDARY_COUNT`, `EXTRAS_TOTAL`, `LAST_OVER`), `ai/ask/matcher.js` (rule matcher resolving `playerId` from the squads by name, never from Gemini text), `ai/ask/queries.js` (one MongoDB query per Intent with evidence Seqs sorted, unique and capped at 50) and `ai/ask/answer.js` (fixed templates, the refusal that lists every Intent by name, the "only data from the current match is supported" refusal and the "no match data yet" answer with `grounded` false)
    - _Requirements: 13.3, 13.4, 13.5, 13.6, 13.7, 13.8, 13.9, 13.14_

  - [ ] 19.2 Implement the Ask route pipeline
    - Write `routes/ask.js`: POST `/api/matches/:id/ask` in the order Guest check (401), Zod length check (1 to 300 after trim, 400 VALIDATION), limiter (5 per rolling 60 seconds, the 6th gets 429, rejections not counted toward the cache or Gemini budget), normalise, cache lookup keyed by `matchId + lastSeq + normalised question`, rule matcher, then Gemini classification only when the cache and matcher have no Intent. Validate the Intent with Zod before any query and refuse on failure. On Gemini failure, timeout or exhausted budget use the matcher result alone. Cache the exact response object so a repeat is identical with no Gemini call
    - Extend the Property 25 test with the ask length rule
    - _Requirements: 13.1, 13.2, 13.3, 13.4, 13.9, 13.10, 13.11, 13.12, 13.13_

  - [ ] 19.3 Implement the innings summary
    - Write `ai/summary.js` with `buildTemplateSummary(inningsData)` (exactly 3 highlights from stored figures), `extractFigures(text)` and `validateSummary(summary, inningsData)` (every figure must appear in the stored data). On innings end, call Gemini once when `someoneWatching()` is true and accept the reply only if it validates, else deliver the template within 2 seconds. Use the template without a call when nobody is watching. Return `SUMMARY_UNAVAILABLE` and publish nothing when innings data is missing or unreadable. Hook it to the innings-end event outside the critical path
    - _Requirements: 14.1, 14.2, 14.3, 14.4, 14.5, 14.6_

  - [ ] 19.4 Build the Ask tab
    - Input with a 300-character limit, an answer card, the "See the balls" control that opens a proof view listing exactly the Evidence_List balls in that order, the rate-limited and error states, and a sign-in prompt for Guests. Show the innings summary where the design places it
    - _Requirements: 13.6, 15.9, 15.12_

  - [ ] 19.5 Write property test for ask validation, grounding and evidence
    - **Property 31: Ask validation, grounding and evidence**
    - **Validates: Requirements 13.3, 13.4, 13.6, 13.9**

  - [ ] 19.6 Write property test for ask cache identity
    - **Property 32: Ask cache returns identical answers**
    - **Validates: Requirements 13.13**

  - [ ] 19.7 Write property test for summary figures
    - **Property 33: Innings summary figures come from stored data**
    - **Validates: Requirements 14.1, 14.2, 14.3, 14.4**

  - [ ] 19.8 Write tests I (Phase 7c part)
    - Vitest tests covering the remaining I IDs: pipeline order spy (cache, matcher, Gemini), refusal text lists every Intent, forecast refusal, no-data answer, Guest 401 touching nothing, 6th question 429 not counted, Gemini failure falls back to the matcher, summary validation failure uses the template, summary unavailable error and no Gemini call while nobody watches
    - Together with 15.6 and 17.5 every ID from I1-I10 must appear in at least one test name
    - _Requirements: 13.1, 13.2, 13.7, 13.8, 13.10, 13.11, 13.12, 13.14, 14.5, 14.6, 19.3_

- [ ] 20. Checkpoint - Phase 7c complete
  - Run the full test suite and show the real console output with pass and fail counts. Ask real questions on the live link, open the proof view and check that a forecast question is refused. After the user has tested, commit with the test output and push. Ensure all tests pass, ask the user if questions arise.

- [ ] 21. Phase 8: Polish
  - [ ] 21.1 Implement reduced motion, theme control and focus polish
    - Add a global `@media (prefers-reduced-motion: reduce)` rule that sets `animation: none; transition: none` and uses instant scroll, a theme toggle on the profile screen that persists the choice, and a final check that the tab order follows the visual order and every form input has a label with errors linked through `aria-describedby`
    - _Requirements: 15.5, 16.8, 16.9_

  - [ ] 21.2 Wire the edge and error states everywhere
    - Use the eight `StateView` states in every screen and tab with the correct triggers: loading on first fetch, empty with no balls or messages, error with a Retry button, reconnecting within 1 second, caught-up after the merge, locked, rate-limited with `Retry-After` seconds, and blocked for non-admin
    - _Requirements: 8.8, 8.9, 15.8, 15.9_

  - [ ] 21.3 Apply performance changes
    - Code-split routes and tabs with `React.lazy`, keep fonts self-hosted with `font-display: swap`, avoid re-rendering the full ball list on each ball, and bound the number of rendered balls
    - _Requirements: 15.2, 15.3_

  - [ ] 21.4 Write accessibility checks with axe-core
    - Add axe-core checks (landmarks, contrast, labels) to the Playwright suite. axe-core is outside the stated stack, so ask the user for approval before adding it (Req 20.4). If it is not approved, keep the manual contrast, landmark and label assertions only
    - _Requirements: 16.1, 16.7, 16.8, 19.4_

  - [ ] 21.5 Write Playwright tests U1-U5 (full)
    - Complete U1-U5 with the ID in each test name: all eight states, keyboard-only navigation, theme switch, reduced motion, reconnect and caught-up flow, and the full-flow mobile viewport pass
    - _Requirements: 8.8, 8.9, 15.1, 15.4, 15.9, 16.3, 16.4, 16.9, 19.4_

- [ ] 22. Checkpoint - Phase 8 complete
  - Run the full test suite including all Playwright tests and show the real console output with pass and fail counts. Check keyboard use, reduced motion and both themes on the live link. After the user has tested, commit with the test output and push. Ensure all tests pass, ask the user if questions arise.

- [ ] 23. Phase 9: PWA, push and extras
  - [ ] 23.1 Add the manifest, Service_Worker and cache policy
    - Add `manifest.webmanifest`, icons and `sw.js` registered from `main.jsx`. Precache the app shell and cache `GET /api/matches/:id` scorecards at runtime, keeping at most 10 matches and evicting the least recently viewed. Put the eviction logic in a pure helper so it can be tested
    - _Requirements: 17.1, 17.2_

  - [ ] 23.2 Build the offline indicator and status page
    - Show an "Offline, last updated HH:MM" indicator while offline with a cached scorecard and "No offline scorecard available" without one. Add the status page showing the connection state (connected, reconnecting, disconnected) and `lastSeq`, updating within 1 second of a change
    - _Requirements: 17.3, 17.4, 17.12_

  - [ ] 23.3 Implement web push
    - Ask the user for approval before adding `web-push` (Req 20.4). Then write `services/push.js` with `saveSubscription` (upsert by endpoint) and `notifyWicket(ball)` that sends to every subscription in parallel with a 4-second per-send timeout, deletes a subscription on 404 or 410 and continues, and runs outside the queue's critical path
    - Add POST `/api/push/subscribe` (fan only, stored within 2 seconds), the notification toggle on the profile screen, and the denied and failed-store messages that create no `pushSubs` entry. Keep the VAPID keys in environment variables only
    - _Requirements: 17.5, 17.6, 17.7, 17.8_

  - [ ] 23.4 Add voice input to the Ask tab
    - Show the voice button only where `SpeechRecognition` exists. On a failure or a denied microphone permission, show the cause and keep the text input with its content unchanged
    - _Requirements: 17.9, 17.10_

  - [ ] 23.5 Add the run progression chart
    - Build a pure series function (cumulative runs per completed over for the selected innings) and the chart on the Scorecard tab with a data-table alternative for screen readers
    - _Requirements: 17.11_

  - [ ] 23.6 Implement the Redis bridge and simulator lock
    - Ask the user for approval of a Redis client library before adding it (Req 20.4). Then write `ws/redisBridge.js` (`publish`, `onMessage`, lock `acquire`, `renew`, `release` with key `krikbuzz:sim-lock`, 30-second expiry renewed every 10 seconds, standby poll every 10 seconds) and publish the serialised ball to the `krikbuzz:events` channel only after persist, with every instance (publisher included) broadcasting from the subscription so each client gets it once
    - On takeover, continue from `maxSeq + 1`. On Redis loss log an error, keep local clients and retry every 5 seconds. Without `REDIS_URL` never load the Redis module and broadcast in-process
    - _Requirements: 18.1, 18.2, 18.3, 18.4, 18.5, 18.6_

  - [ ] 23.7 Write property test for the offline cache
    - **Property 39: Offline scorecard cache keeps the 10 most recently viewed**
    - **Validates: Requirements 17.2**

  - [ ] 23.8 Write property test for push subscription upsert
    - **Property 40: Push subscription upsert**
    - **Validates: Requirements 17.5**

  - [ ] 23.9 Write push unit tests
    - Use a mocked `web-push`: send to all subscriptions, a 410 response deletes that subscription and sending continues, the 4-second per-send timeout, and the subscribe route (fan only, upsert by endpoint)
    - _Requirements: 17.5, 17.7, 17.8_

  - [ ] 23.10 Write property test for the run progression series
    - **Property 41: Run progression series**
    - **Validates: Requirements 17.11**

  - [ ] 23.11 Write Redis integration tests
    - An integration suite that runs only when `REDIS_URL` is set: publish and receive exactly once on two hub instances, single lock holder, takeover within 45 seconds of the last renewal with no skipped or repeated ball, and recovery after a Redis outage
    - _Requirements: 18.1, 18.2, 18.3, 18.4, 18.5, 18.6_

  - [ ] 23.12 Write Playwright tests for PWA behaviour
    - Cover the manifest and Service_Worker registration, the offline indicator with a cached scorecard, the no-offline-scorecard message, the status page updates, and voice input availability and failure handling
    - _Requirements: 17.1, 17.3, 17.4, 17.10, 17.12, 19.4_

- [ ] 24. Checkpoint - Phase 9 complete
  - Run the full test suite (and the Redis integration suite when `REDIS_URL` is set) and show the real console output with pass and fail counts. On the live link, install the PWA, go offline, and receive a wicket push on a real device. After the user has tested, commit with the test output and push. Ensure all tests pass, ask the user if questions arise.

- [ ] 25. Phase 10: README and final check
  - [ ] 25.1 Write the README
    - Cover assumptions and limits, setup and the environment variables (names only, no secret values and no admin password), the phased delivery, how a reconnecting fan receives the missed balls (subscribe, replay, flush, and the client gap fetch), how the AI is prevented from inventing statistics (validator, fixed templates, Intent-only Gemini output), the scaling notes with the first component to fail at 100,000 concurrent fans, the reason, the observable failure and the ordered mitigation steps including `REDIS_URL`, the note to check the Gemini provider quota day (midnight Pacific) against `AI_DAILY_CAP`, and the multi-instance follow-up
    - _Requirements: 18.7, 20.6, 20.7, 20.8, 20.9_

  - [ ] 25.2 Add the secrets scan
    - Add a script that scans tracked files and the git history for passwords, API keys, tokens and private keys, and checks that `.env.example` is the only committed environment file with placeholder values and that `.env` is ignored
    - _Requirements: 1.4, 1.5, 20.10_

  - [ ] 25.3 Write documentation checks
    - A Vitest test that the README contains the reconnect, AI-safety and 100,000-fan sections and no secret values, and that `.env.example` lists every Config variable name
    - _Requirements: 1.5, 18.7, 20.6, 20.7, 20.8, 20.9, 20.10_

- [ ] 26. Final checkpoint - Final check on the live link
  - Run the full test suite, the Playwright suite and `node tests/realtime.mjs`, and show the real console output with pass and fail counts. Run the secrets scan and confirm every test ID (E1-E10, A1-A7, F1-F2, R1-R7, P1-P8, C1-C7, I1-I10, U1-U5) appears in a test name. Check the whole product on the live link, and confirm the repository was created after 21 December 2026, the submission is due by 11:59 PM IST on 27 December 2026 and the live link stays up until 23:59 IST on 31 January 2027. After the user has tested, commit with the test output and push. Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP. Per Req 19, the full suite for a phase still has to show 0 failed tests before the phase is committed.
- Each phase starts with a written plan that the user approves before any code for that phase is written (Req 20.2, 20.3). That approval step is a process rule and is not a task in this list.
- Libraries outside the stated stack need user approval before they are added (Req 20.4): `fast-check` (property tests, first needed in task 1.3), `web-push` (task 23.3), a Redis client (task 23.6) and `axe-core` (task 21.4). Ask at the task that first needs the library. If the user declines, use the fallback written in that task.
- Property tests are tagged with the comment **Feature: krikbuzz-live, Property {number}: {property_text}** and run at least 100 iterations. Put each property in its own test file under `tests/properties/` so tasks do not write to the same file.
- Test IDs must appear in the test case names. When the original test sheet defines specific cases for an ID, those definitions win.
- When fixing a failing test, keep every existing assertion, case and ID, and change only the code under test unless the test is demonstrably incorrect (Req 19.10).
- Every checkpoint ends with a commit and push only after the user has tested the phase on the live link (Req 20.5).

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["1.3", "1.4"] },
    { "id": 3, "tasks": ["1.5", "1.6"] },
    { "id": 4, "tasks": ["3.1"] },
    { "id": 5, "tasks": ["3.2"] },
    { "id": 6, "tasks": ["3.3"] },
    { "id": 7, "tasks": ["3.4", "3.5", "3.6", "3.7", "3.8", "3.9", "3.10", "3.11", "3.12"] },
    { "id": 8, "tasks": ["5.1"] },
    { "id": 9, "tasks": ["5.2"] },
    { "id": 10, "tasks": ["5.3", "5.4", "5.8", "5.16"] },
    { "id": 11, "tasks": ["5.5", "5.6", "5.7", "5.9", "5.10", "5.11", "5.12", "5.13", "5.17", "5.18"] },
    { "id": 12, "tasks": ["5.14", "5.15"] },
    { "id": 13, "tasks": ["5.19", "5.20"] },
    { "id": 14, "tasks": ["7.1"] },
    { "id": 15, "tasks": ["7.2"] },
    { "id": 16, "tasks": ["7.3"] },
    { "id": 17, "tasks": ["7.4", "7.5"] },
    { "id": 18, "tasks": ["9.1"] },
    { "id": 19, "tasks": ["9.2"] },
    { "id": 20, "tasks": ["9.3", "9.4"] },
    { "id": 21, "tasks": ["9.5"] },
    { "id": 22, "tasks": ["9.6", "9.7", "9.8", "9.9", "9.10"] },
    { "id": 23, "tasks": ["11.1"] },
    { "id": 24, "tasks": ["11.2"] },
    { "id": 25, "tasks": ["11.3", "11.5"] },
    { "id": 26, "tasks": ["11.4", "11.6", "11.7", "11.8"] },
    { "id": 27, "tasks": ["11.9"] },
    { "id": 28, "tasks": ["13.1"] },
    { "id": 29, "tasks": ["13.2", "13.4", "13.5"] },
    { "id": 30, "tasks": ["13.3"] },
    { "id": 31, "tasks": ["13.6", "13.7", "13.8"] },
    { "id": 32, "tasks": ["15.1"] },
    { "id": 33, "tasks": ["15.2", "15.4"] },
    { "id": 34, "tasks": ["15.3"] },
    { "id": 35, "tasks": ["15.5", "15.6"] },
    { "id": 36, "tasks": ["17.1"] },
    { "id": 37, "tasks": ["17.2"] },
    { "id": 38, "tasks": ["17.3", "17.4"] },
    { "id": 39, "tasks": ["17.5"] },
    { "id": 40, "tasks": ["19.1"] },
    { "id": 41, "tasks": ["19.2", "19.3"] },
    { "id": 42, "tasks": ["19.4", "19.5", "19.6", "19.7"] },
    { "id": 43, "tasks": ["19.8"] },
    { "id": 44, "tasks": ["21.1"] },
    { "id": 45, "tasks": ["21.2"] },
    { "id": 46, "tasks": ["21.3"] },
    { "id": 47, "tasks": ["21.4", "21.5"] },
    { "id": 48, "tasks": ["23.1"] },
    { "id": 49, "tasks": ["23.2", "23.3", "23.7"] },
    { "id": 50, "tasks": ["23.4", "23.5", "23.6", "23.8", "23.9"] },
    { "id": 51, "tasks": ["23.10", "23.11", "23.12"] },
    { "id": 52, "tasks": ["25.1", "25.2"] },
    { "id": 53, "tasks": ["25.3"] }
  ]
}
```
