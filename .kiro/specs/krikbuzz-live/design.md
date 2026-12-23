# Design Document

## Overview

Krikbuzz Live is a real-time cricket match centre that runs as one Node.js process on one Render free instance. The process serves the Vite-built React app, the `/api` REST endpoints and the `/ws` WebSocket from a single HTTP server and a single port. An external ping of `/api/health` keeps the instance awake.

An always-running demo match (`demo`) is bowled by a Simulator, one delivery every `BALL_INTERVAL_MS` (default 2500). Every delivery passes through a per-match serial queue, which runs the pure `applyBall` engine, attaches commentary, persists the ball to MongoDB Atlas, pushes it into an in-memory ring buffer and broadcasts it. Fans follow the stream, predict the next over's runs, chat, and ask questions answered from stored data.

### Design principles

1. **The live feed never waits on anything external.** Gemini is used only off the hot path (commentary batches fetched ahead of time, intent classification, abuse check). Every Gemini use has a deterministic fallback.
2. **One ordering authority.** The Match_Queue is the only writer of match state. Simulator ticks, admin simulation and prediction locking all run inside it, so Seq is gapless and predictions lock exactly when the first ball of an over is processed.
3. **Persist, then publish.** A ball is broadcast only after it is stored. A client that reconnects can therefore always recover any ball it saw.
4. **Subscribe first, then replay, then flush.** The replay algorithm gives a gapless, duplicate-free stream for any `since` value.
5. **The AI cannot invent statistics.** Commentary lines are validated (no digits, no number words, no foreign names). Ask answers are fixed templates filled from MongoDB query results. Gemini only returns an Intent label.
6. **Pure core, thin shell.** Engine, replay, scoring, normalisation, validator, limiter and backoff are pure functions, which makes them property-testable.

### Research findings that shape the design

| Topic | Finding | Design consequence |
|---|---|---|
| `ws` backpressure | `ws` exposes `socket.bufferedAmount`; it does not drop slow clients on its own. See [ws API docs](https://github.com/websockets/ws/blob/master/doc/ws.md). | Hub checks `bufferedAmount > 1 MiB` before each send and calls `terminate()` on offenders (Req 7.8). |
| `ws` fan-out | `ws.send(string)` accepts a pre-serialised string. | Serialise once per broadcast, send the same string to all sockets (Req 7.6). |
| Express + `ws` on one port | `new WebSocketServer({ noServer: true })` plus `server.on('upgrade')` lets Express and `ws` share one `http.Server`. | Upgrade handler only accepts path `/ws`; other upgrades are destroyed. |
| MongoDB TTL | TTL indexes need a `Date` field and run on a background task about every 60 seconds. `expireAfterSeconds` of an existing TTL index changes via `collMod`. | `createdAt: Date` on `balls` and `chats`; deletion is approximate, so reads of chat filter by `createdAt` as well. |
| Atlas M0 | Free tier has a 512 MB cap and connection limits. | 7-day ball TTL, 24-hour chat TTL, small pool (`maxPoolSize` 10). |
| Gemini free quota | Daily quota resets at midnight Pacific, not UTC. | `AI_DAILY_CAP` is kept below the provider quota and the README says to check it. The app's own counter resets at 00:00 UTC. |
| Render free tier | Instance sleeps after about 15 minutes without HTTP traffic. | External pinger on `/api/health`. The health route does no I/O to the AI provider. |
| Web Push | Needs VAPID keys and the `web-push` library. | `web-push` is a stack addition used only in Phase 9. Per Req 20.4 it needs user approval before it is added. |

Content was rephrased for compliance with licensing restrictions.

## Architecture

### Process view

```mermaid
flowchart LR
  subgraph Browser
    WC[Web_Client React PWA]
    SW[Service_Worker]
  end
  subgraph Node["Krikbuzz_Server (one Node process)"]
    EX[Express: static + /api]
    WSG[WS_Gateway: hub + presence]
    MQ[Match_Queue per match]
    SIM[Simulator]
    ENG[Cricket_Engine applyBall]
    CS[Commentary_Service]
    AIW[AI worker: batch + ask + moderation]
    PRED[Prediction_Service]
    ASK[Ask_Service]
    CH[Chat_Service]
    PUSH[Push_Service]
    RB[Ring_Buffer 500 per match]
  end
  DB[(MongoDB Atlas M0)]
  GEM[(Gemini API)]
  RED[(Redis optional)]
  WC <-->|HTTPS /api| EX
  WC <-->|WSS /ws| WSG
  SW --- WC
  SIM --> MQ
  EX -->|admin simulate| MQ
  MQ --> ENG
  MQ --> CS
  MQ --> PRED
  MQ -->|persist then publish| DB
  MQ --> RB
  MQ --> WSG
  MQ --> PUSH
  CS -.->|off hot path| AIW
  ASK -.-> AIW
  CH -.-> AIW
  AIW -.->|timeout + budget| GEM
  EX --> PRED
  EX --> ASK
  EX --> CH
  WSG <-.->|REDIS_URL set| RED
  Node --> DB
```

### Ball pipeline

```mermaid
sequenceDiagram
  participant T as Simulator tick / admin simulate
  participant Q as Match_Queue
  participant E as applyBall
  participant C as Commentary_Service
  participant P as Prediction_Service
  participant D as Ball_Store (Mongo)
  participant R as Ring_Buffer
  participant H as Hub
  T->>Q: enqueue(task)
  Q->>E: applyBall(state, outcome)
  E-->>Q: {state, ball}
  Q->>C: pick(ball) library, then gemini-prefetched, then template
  C-->>Q: line + commentarySource
  Q->>P: lockIfFirstDeliveryOfOver(ball), scoreIfOverComplete(ball)
  Q->>D: insert ball (unique matchId+seq)
  alt insert fails
    Q-->>T: error, nothing broadcast, state rolled back
  else insert ok
    Q->>R: push(ball)
    Q->>H: broadcast(ball message)
    H-->>H: serialise once, send to all sockets of match
  end
```

The state used by the next tick is committed only after the insert succeeds. If persistence fails, the in-memory state and Seq stay at their previous values, so Seq remains gapless (Req 7.5, 3.6).

### Commentary look-ahead (how Gemini stays off the hot path)

The Simulator pre-draws the next `COMMENTARY_BATCH` outcomes into a plan. The plan is replayed on a copy of the engine state (a pure `applyBall` fold) to learn batter, bowler and outcome for each upcoming Seq. When `someoneWatching()` is true and the plan has no Gemini lines yet, the AI worker sends one batch request for those balls. Returned lines are validated one by one and stored in `pendingLines: Map<seq, line>`. When a ball is created, the pipeline uses `pendingLines.get(seq)` if present, else a library line, else a template line. A late or failed response only means those balls use library or template lines. Nothing in the tick awaits the AI worker (Req 12.3, 12.7, 12.8).

### Key decisions

| Decision | Alternatives | Rationale |
|---|---|---|
| One process, in-process hub | Separate WS service | Fits one free instance. Redis pub/sub is a drop-in later (Req 18). |
| Per-match promise-chain queue | Mutex library or DB transactions | No new dependency, enough for one process, makes ordering explicit. |
| Ring buffer plus Mongo | Mongo only | Reconnect storms are served from memory. Mongo covers older `since` values and restarts. |
| Fixed Intent list plus templates | Free-form LLM answers | Removes the risk of invented statistics (Req 13.9). |
| Prediction lock inside the queue | Timer-based lock | Lock and first ball are atomic. No race between a submission and the first delivery (Req 9.3). |
| REST for chat and ask, WS for push only | Chat over WS | Reuses auth, rate limit and the Error_Envelope. Client to server WS traffic is limited to `visibility`. |
| Over index is 0-based in data, shown as `over+1` in UI where needed | 1-based storage | Matches `floor(legalBalls/6)`, avoids off-by-one in the engine. |

## Folder Layout

```
krikbuzz/
├─ .env.example
├─ package.json                  # one root package, ES modules
├─ README.md
├─ web/                          # Vite + React + Tailwind + React Router
│  ├─ index.html
│  ├─ vite.config.js
│  ├─ public/ (manifest.webmanifest, sw.js, icons)
│  └─ src/
│     ├─ main.jsx, App.jsx, routes.jsx
│     ├─ api/ (client.js, ws.js)
│     ├─ store/ (matchStore.js, backoff.js, announcer.js)
│     ├─ components/ (ScoreBlock, OverTape, BallChip, Tabs, StateView, NewBallsPill, CatchUpBanner)
│     ├─ screens/ (MatchList, MatchCentre, SignIn, SignUp, Profile, Admin, NotFound)
│     ├─ tabs/ (Live, Scorecard, Predict, Chat, Ask)
│     └─ styles/ (tokens.css, tailwind.css)
├─ server/
│  └─ src/
│     ├─ index.js                # bootstrap: config, db, indexes, seed, http, ws, simulator
│     ├─ config.js               # Zod env schema, validateConfig(env)
│     ├─ app.js                  # Express app factory (testable with Supertest)
│     ├─ routes/ (health, auth, matches, balls, predictions, leaderboard, chat, ask, simulate)
│     ├─ models/ (User, Match, Player, Ball, Prediction, Chat, Commentary, AiUsage, PushSub, indexes.js, seed.js)
│     ├─ middleware/ (requireAuth, requireRole, validate, rateLimit, errorHandler, notFoundApi)
│     ├─ engine/ (applyBall.js, state.js, bowlerSelect.js, format.js)
│     ├─ sim/ (simulator.js, sampler.js, matchQueue.js, roster.js)
│     ├─ ws/ (hub.js, replay.js, ringBuffer.js, presence.js, messages.js, redisBridge.js)
│     ├─ ai/ (geminiClient.js, budget.js, commentary.js, library.json, templates.js, validator.js,
│     │        batcher.js, moderation.js, normalise.js, blocklist.json, ask/ (intents.js, matcher.js, queries.js, answer.js), summary.js)
│     ├─ services/ (predictions.js, scoring.js, leaderboard.js, chat.js, push.js)
│     └─ lib/ (errors.js, limiter.js, clock.js, rng.js)
└─ tests/
   ├─ engine/ (E1-E10 + properties)
   ├─ api/ (A1-A7, R1-R7, F1-F2)
   ├─ services/ (P1-P8, C1-C7, I1-I10)
   ├─ properties/ (replay, scoring, validator, ...)
   ├─ e2e/ (U1-U5 Playwright)
   └─ realtime.mjs              # 50-client fan-out test
```

`app.js` exports a factory that takes injected dependencies (clock, rng, Gemini client, store). Tests build the app with fakes and never touch the network.

## Components and Interfaces

### Config (`config.js`)

```js
validateConfig(env) -> { ok: true, config } | { ok: false, missing: string[], invalid: string[] }
parseBallInterval(raw) -> { value: number, warning?: string }   // 500..3000 integer else 2500 + warning
```

Required: `MONGODB_URI`, `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`. Optional with defaults: `PORT`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `AI_DAILY_CAP=500`, `COMMENTARY_BATCH=6` (integer 1 to 50), `BALL_INTERVAL_MS=2500`, VAPID keys, `REDIS_URL`. When a required variable is missing or empty, bootstrap logs every missing name, does not listen, and calls `process.exit(1)` within 5 seconds (Req 1.6). Without a Gemini key the AI worker runs in fallback-only mode.

### Cricket_Engine (`engine/`)

```js
applyBall(state, outcome) -> { ok: true, state, ball } | { ok: false, error: { reason }, state }
```

```ts
type Outcome =
  | { type: 'runs', runs: 0..6 }
  | { type: 'wide' | 'noball', runs: 0..6 }        // runs scored off the delivery
  | { type: 'bye', runs: 1..6 }
  | { type: 'wicket', dismissal: 'bowled'|'caught'|'lbw'|'stumped'|'hitwicket'|'runout', runs: 0..3, fielderId? }

type InningsState = {
  innings: 1|2, battingTeam, bowlingTeam, status: 'live'|'ended',
  runs, wickets, legalBalls, extras: {wide, noball, bye, total},
  striker, nonStriker, bowler, prevOverBowler, nextBatterIdx,
  batters: { [id]: { runs, balls, fours, sixes, out, dismissal } },
  bowlers: { [id]: { legalBalls, runs, wickets, maxOvers: 4 } },
  target: number | null, overBalls: Ball[]   // deliveries of the current over
}
```

Rules as implemented (Req 2):

| Outcome | Team total | Extras | Legal balls | Batter runs | Strike |
|---|---|---|---|---|---|
| runs r | +r | none | +1 | +r | swap if r is 1, 3 or 5 |
| wide / noball with r | +1+r | +1+r | unchanged | none for wide; for no-ball the bat runs r are credited to the batter, and the extra 1 is the extra | swap if r is odd |
| bye b | +b | +b | +1 | none | swap if b is odd |
| wicket (non run-out) | +r | none | +1 | +r | swap if r is odd |
| run out | +r | none | +1 | +r | swap if r is odd. Wicket count +1, bowler wicket tally unchanged |

Note on no-ball runs: Req 2.2 says the wide or no-ball adds 1 extra plus any runs off the delivery to the total and "records these runs as extras". The engine records the whole `1+r` as extras for both wide and no-ball so that `batter runs + extras = total` holds with a single rule. This keeps the invariant simple and is a documented simplification (no free hits, no bat/extra split on no-balls).

After the sixth legal ball the engine swaps striker and non-striker again, sets `prevOverBowler`, and calls `selectBowler`. Swaps compose: an odd-run sixth ball swaps twice and the strikers end where they started.

```js
selectBowler(state) -> { ok: true, bowlerId } | { ok: false, reason: 'NO_BOWLER_AVAILABLE' }
// eligible = bowling team bowlers with legalBalls < 24 and id !== prevOverBowler; deterministic rotation order
```

Innings ends when wickets is 10, legalBalls is 120, or (innings 2) runs exceed target. After that every call returns `{ ok: false, error: { reason: 'INNINGS_ENDED' }, state }` with the original state object. Validation precedes any computation, so an invalid outcome never partially mutates state. The engine deep-clones with `structuredClone` and never mutates its input (Req 2.1).

```js
formatOvers(legalBalls) -> `${Math.floor(legalBalls/6)}.${legalBalls%6}`
runRate(runs, legalBalls) -> legalBalls > 0 ? (runs*6/legalBalls).toFixed(2) : '0.00'
```

Ball record returned by the engine: `{ innings, over, ball, delivery, legal, batter, nonStriker, bowler, runs, extras, extraType, totalRuns, wicket, dismissal, score:{runs,wickets,overs,runRate,target} }`. `over` is the 0-based over index. `ball` is the legal-ball number after this delivery within the over (0 for a wide before any legal ball), and `delivery` is the 1-based index of every delivery in the over, wides included.

### Match_Queue (`sim/matchQueue.js`)

```js
const q = createMatchQueue();
q.run(matchId, async (ctx) => result)   // tasks for one matchId execute strictly one at a time
```

Implementation: `Map<matchId, Promise>` where each task is chained on the previous tail with `.then(task, task)`, and a rejected task never blocks the chain. The Simulator, admin simulation and prediction submission (which reads the lock state) all use it. Queue state per match holds the live engine state, `nextSeq`, `cycle`, the plan for look-ahead and the prediction window `{cycle, innings, openOver}`.

### Simulator (`sim/simulator.js`)

```js
createSimulator({ queue, store, hub, clock, rng, intervalMs }) -> { start(), stop(), simulate(matchId, action) }
sampleOutcome(rng) -> Outcome        // weights: dot 33, single 34, two 8, three 1, four 11, six 5, wicket 4.5, extras 3.5
```

- Start: read `max(seq)` from the Ball_Store; next Seq is `max+1`, or 1 when none. If the read fails, bowl nothing and retry every 5 seconds (Req 3.7 to 3.9). The first tick is scheduled within 5 seconds of start.
- Tick: `setTimeout` chained after each completed task, scheduled against a target time so drift does not accumulate. Interval is from `parseBallInterval`.
- On resume after a restart, state is rebuilt by folding the stored balls of the current cycle through `applyBall`. If that fold is unavailable, a new cycle starts at the stored max Seq + 1 with a fresh innings state (Seq is never reset).
- When both innings end, a new Cycle starts within 5 seconds and the inter-ball gap stays at or below 3 seconds (Req 3.10): the cycle rollover is performed inside the same tick, with no extra delay, by resetting engine state before the next scheduled ball.
- `simulate(matchId, action)` accepts `action` in `{ 'ball', 'wicket', 'boundary', 'reset' }` (Zod-checked in the route). Unknown match gives `NOT_FOUND`, unsupported action gives `VALIDATION`, and state and Seq stay unchanged.
- Rosters: Hyderabad Falcons `f1`-`f11` bat first, Coastal Chargers `c1`-`c11` bowl. Five bowlers rotate 4 overs each (`c7`-`c11` as bowlers in the first innings, `f7`-`f11` in the second).

### Ball_Store and Ring_Buffer (`models/Ball.js`, `ws/ringBuffer.js`)

```js
store.insertBall(ball) -> Promise<void>              // throws DUPLICATE on unique-index violation
store.ballsSince(matchId, since, limit?) -> Promise<Ball[]>   // seq > since, ascending
store.maxSeq(matchId) -> Promise<number>

createRingBuffer(capacity = 500) -> {
  push(ball), latestSeq(), oldestSeq(),
  since(n) -> Ball[] | null     // null when n+1 < oldestSeq (buffer cannot cover n+1)
}
```

The ring buffer is an array-backed circular structure. Pushing a 501st ball discards the oldest (Req 7.17). The buffer is filled from Mongo at startup (last 500 balls) so replay after a restart does not need a DB read for recent `since` values.

### WS_Gateway and Hub (`ws/hub.js`, `ws/replay.js`)

```js
hub.attach(httpServer)                       // handles 'upgrade' for path /ws only
hub.broadcast(matchId, message)              // serialise once
hub.sendTo(socket, message)
```

Per socket the hub keeps `{ matchId, phase: 'replaying'|'live', buffered: Ball[], lastSentSeq, visible: boolean, alive }`.

#### Replay algorithm (Req 7.11 to 7.16)

```js
async function onConnect(socket, matchId, sinceRaw) {
  // 1. Unknown or missing matchId -> close(1008), no ball messages.
  const latest = ring.latestSeq(matchId) ?? await store.maxSeq(matchId);
  const since = normaliseSince(sinceRaw, latest);   // missing / non-integer / negative / > latest => latest
  // 2. Subscribe FIRST. Live balls arriving from now on go to socket.buffered.
  socket.phase = 'replaying'; socket.lastSentSeq = since; subscribers.add(socket);
  try {
    // 3. Backlog: ring buffer if it covers since+1, else Mongo.
    const backlog = ring.since(matchId, since) ?? await store.ballsSince(matchId, since);
    // 4. Send backlog ascending.
    for (const b of backlog) send(socket, b), socket.lastSentSeq = b.seq;
    // 5. Flush buffered live balls, skipping seq <= lastSentSeq.
    for (const b of socket.buffered) if (b.seq > socket.lastSentSeq) send(socket, b), socket.lastSentSeq = b.seq;
    socket.buffered = []; socket.phase = 'live';
  } catch { socket.close(1011); }                  // client reconnects with its lastSeq
}
// broadcast(): for each socket: phase === 'live' ? send(msg) : socket.buffered.push(ball)
```

The exported pure helper `normaliseSince(raw, latest)` and `replayPlan({ since, latest, ballsInStore, liveArrivals })` make the gapless property testable without sockets. The flush loop must also drain balls that arrive while flushing: the phase flips to `live` in the same synchronous turn that the last buffered ball is sent, so no ball can fall between the two.

Gaplessness argument: subscribe happens before the backlog read, so every ball with Seq greater than `since` is either in the backlog (stored before it was broadcast) or in `buffered`. The skip rule removes overlap. Persist-before-broadcast guarantees the backlog read sees every ball that was already broadcast.

#### Backpressure, heartbeat and presence

- Before each send: if `socket.bufferedAmount > 1_048_576`, `socket.terminate()` and drop from the set. Other sockets are unaffected (Req 7.8).
- A `ping` application message every 25 seconds per socket (`setInterval` of 25 000 ms, one timer for all sockets, tolerance ±1 second). A socket that misses two pings of the protocol-level `ws.ping()` is terminated.
- No per-IP connection cap (Req 7.9).
- `presence.js`: `Map<socket, 'visible'|'hidden'>`. `someoneWatching() = [...values].some(v => v === 'visible')`. A new socket starts as `visible` until it reports otherwise. A disconnect removes the entry. Client message `{ "type":"visibility", "state":"visible"|"hidden" }` updates it.

### Prediction_Service (`services/predictions.js`, `services/scoring.js`)

```js
bucketOf(runs) -> '0-5' | '6-10' | '11+'
scoreOver(predictedBucket, overRuns) -> 10 | 3 | 0
overRuns(deliveries) -> sum(runs + extras)       // runs + extras of every delivery in the over, wides included
submit({ userId, matchId, innings, over, bucket }) -> Prediction   // runs inside the Match_Queue
lockOnFirstDelivery(matchState, ball)     // called by the pipeline for the first delivery of an over
settleOver(matchId, innings, over)        // idempotent
```

Window rule: the open over for a match is `openOver = lastBall.over + 1` within the current innings, and `0` before the first ball of an innings. A submission is accepted only when `over === openOver` and the innings matches. Anything else (current, locked, past, far-future) gets `LOCKED`. The first delivery of over `n` is processed in the queue, which moves `openOver` to `n+1` and broadcasts `prediction_window { matchId, cycle, innings, over: n+1 }`. A submission queued after that sees the new `openOver`, so a prediction for over `n` is rejected without any timer (Req 9.3, 9.4). A second prediction by the same user for the same over returns `DUPLICATE` (unique index `(userId, matchId, cycle, innings, over)` is the final guard) and the first is kept. The `cycle` is taken from the queue entry, so the same slot in a later Cycle (the demo match wraps, or an admin reset) is a new slot. A prediction is stored with the Cycle of its window, and settlement and `GET .../predictions/me` filter on it.

Adjacency: `0-5`–`6-10` and `6-10`–`11+` score 3, `0-5`–`11+` scores 0.

Idempotent settlement: `settleOver` runs when the sixth legal ball of an over is applied. It loads predictions with `scored: false`, computes points, and updates each with `updateOne({ _id, scored: false }, { $set: { scored: true, points } })`. Only a modified count of 1 increments `users.points` (`$inc`). A second run finds no unscored predictions and changes nothing (Req 9.8). Per-match points are derived from `predictions.points`, so the "this match" leaderboard needs no second counter.

### Leaderboard_Service (`services/leaderboard.js`)

```js
rank(entries) -> entries sorted by points desc, createdAt asc, userId asc; each with competition rank (ties share the lowest rank number)
getLeaderboard({ scope: 'all' | 'match', matchId }) -> up to 100 entries
```

All-time uses `users.points`. Match scope aggregates `predictions` for the match (`$group` by `userId`, `$sum: '$points'`, `$match: { points > 0 }`), then `$lookup` for display names. After settlement changes any points, the service broadcasts `leaderboard` with the top entries within 2 seconds. Broadcasts are coalesced to at most one per second.

### Chat_Service and Moderation (`services/chat.js`, `ai/moderation.js`, `ai/normalise.js`)

```js
normalise(text) -> string     // lower-case, strip accents (NFD, remove marks), map @->a 0->o $->s 1->i 3->e 5->s 7->t, collapse 3+ identical chars to 2
isBlocked(normalised, blocklist) -> boolean
moderate(text) -> { abusive: boolean, source: 'local' | 'gemini' | 'fallback' }
createSlidingLimiter({ limit, windowMs, clock }) -> { check(key) -> { allowed, retryAfterSec } }
```

Order in `POST chat`: auth, Zod length check (1 to 200 after trim), per-user limiter (5 per rolling 10 seconds, the 6th gets 429 with `Retry-After`), local blocklist, then the Gemini abuse check (1.5-second timeout, cached by normalised text, failures never cached), then store and broadcast. A local match returns `ABUSE` without calling Gemini (Req 11.7). Blocklist terms live in `blocklist.json` per language: English, Hindi/Hinglish (Latin and Devanagari) and Telugu (Telugu script and Latin transliteration). Non-Latin terms are matched after accent stripping, which leaves Devanagari and Telugu code points intact. The moderation cache is an LRU of 1000 entries.

The limiter is a sliding window of timestamps per key. `retryAfterSec = ceil((oldestInWindow + windowMs - now) / 1000)`.

### Commentary_Service (`ai/commentary.js`, `ai/validator.js`, `ai/batcher.js`)

```js
selectLine({ ball, library, pendingLines, templates, rng }) -> { text, source: 'library' | 'gemini' | 'template' }
validateLine(line, { squadNames, maxLen = 120 }) -> { ok: true } | { ok: false, reason }
templateLine(ball, names, rng) -> string       // never contains digits or number words
shouldRequestBatch({ ballsSinceLastBatch, batchSize, watching }) -> boolean
```

- Library key: `batterId:bowlerId:outcome`. A hit picks one line (deterministic with an injected rng) and sets `commentarySource: 'library'`. A miss falls back to `templateLine` with source `template`.
- `validateLine` rejects: any digit `[0-9]`, any number word from a list (zero through twenty, thirty to ninety, hundred, thousand, plus "first/second/third" style ordinals, and the same words in lower and upper case, matched on word boundaries), any capitalised token sequence that matches a person-name pattern but is not in the current squads, and `length > maxLen`. Sentence-start capitalisation is ignored by checking tokens against a lower-cased known-names set and a small allow-list of common words. The validator is intentionally conservative: false rejections only cost a fallback line.
- Batch cadence: while `someoneWatching()`, one Gemini request per `COMMENTARY_BATCH` balls. While nobody watches, zero Gemini commentary calls (Req 12.3, 12.4).
- A batch response is parsed as JSON `{ lines: [{ seq, text }] }`. Each line is validated on its own. Valid lines go to `pendingLines`, invalid lines are discarded and those balls use library or template. A failure, a 5-second timeout or an unparseable response puts nothing in `pendingLines` and is not retried (Req 12.6, 12.7).
- `commentarySource` is `gemini` only when the attached line came from `pendingLines` after passing validation.
- Library file: `library.json` keyed by `batterId:bowlerId:outcome`, each value an array of lines, pre-validated by a build-time script using the same validator.

#### Innings summary (G2, `ai/summary.js`)

```js
buildTemplateSummary(inningsData) -> { highlights: [h1, h2, h3] }      // exactly 3, figures only from stored data
extractFigures(text) -> number[]
validateSummary(summary, inningsData) -> boolean    // every figure in text must appear in the set of stored figures
```

When an innings ends and someone is watching, one Gemini call is made with the stored figures. The reply is accepted only if every numeric figure matches stored data. Otherwise the template summary is used within 2 seconds. When nobody is watching, the template is used without a call. Missing or unreadable innings data returns `SUMMARY_UNAVAILABLE` and publishes nothing.

### Gemini_Client and AI_Budget (`ai/geminiClient.js`, `ai/budget.js`)

```js
gemini.generate({ purpose, prompt, timeoutMs, schema? }) -> Promise<{ ok: true, text } | { ok: false, reason: 'BUDGET' | 'TIMEOUT' | 'ERROR' }>
budget.tryReserve(day) -> boolean        // false when count >= AI_DAILY_CAP
budget.record(day)                        // $inc aiUsage.count by 1 after every call, success or failure
dayKey(now) -> 'YYYY-MM-DD' in UTC
```

Flow: compute `dayKey`, if `count >= AI_DAILY_CAP` return `BUDGET` with no network call; otherwise make the call with an `AbortController` timeout, then increment the count exactly once whatever the outcome (Req 12.10, 12.11). To avoid concurrent calls exceeding the cap, `tryReserve` uses an in-process counter that is initialised from `aiUsage` and written back with `$inc`. The count for the new UTC day starts at 0 because it is a new document. Purposes and timeouts: moderation 1.5 s, commentary batch 5 s, ask classification 5 s.

### Ask_Service (`ai/ask/*`)

Pipeline (Req 13):

```
validate length (1..300 after trim)  ->  auth check  ->  rate limit (5 per rolling 60 s)
  -> normalise question -> cache lookup (key: matchId + lastSeq + normalised question)
  -> rule matcher -> (only if no Intent) Gemini classify -> Zod validate Intent
  -> MongoDB query for the Intent -> fixed template fill -> {answer, grounded, evidence}
```

Order detail: the Guest check and length validation happen before any cache, matcher, Gemini or Mongo access. Rate-limit rejections are not counted toward the cache or Gemini budget.

Supported Intents (a closed Zod discriminated union; each one has a query and a template):

| Intent | Params | Evidence |
|---|---|---|
| `CURRENT_SCORE` | none | latest ball |
| `RUN_RATE` | none | latest ball |
| `LAST_WICKET` | none | the wicket ball |
| `TOP_SCORER` | `innings?` | up to 50 ball Seqs of that batter's scoring balls (latest 50) |
| `PLAYER_RUNS` | `playerId` | up to 50 latest Seqs of that batter's balls |
| `PLAYER_WICKETS` | `playerId` | wicket Seqs of that bowler |
| `BEST_BOWLER` | `innings?` | wicket Seqs |
| `BOUNDARY_COUNT` | `type: four|six|both` | Seqs of boundaries (latest 50) |
| `EXTRAS_TOTAL` | none | Seqs of extras (latest 50) |
| `LAST_OVER` | none | Seqs of the last completed over |

`playerId` is resolved from the question against the squads by the matcher (name lookup), never taken from Gemini free text. Gemini's classification prompt returns only `{ intent, params }` JSON. Anything else fails Zod and leads to a refusal. Gemini output is never placed in the answer (Req 13.9).

Evidence rules: `evidence` is sorted ascending, unique, and capped at 50 entries. Questions that ask for forecasts or outside data get the "only data from the current match is supported" refusal. Unknown questions get a refusal that lists every Intent by a readable label (for example "the current score, the run rate, a player's runs"), not by its identifier, with one label per Intent. If no ball exists the answer says there is no match data yet, with `grounded: false`. When Gemini fails, times out or the budget is exhausted, the matcher result alone decides. The cache stores the exact response object, so a repeat for the same match state is byte-identical and makes no Gemini call.

### Push_Service (`services/push.js`)

```js
saveSubscription(userId, sub) -> upsert by endpoint
notifyWicket(ball) -> Promise<{ sent, removed }>      // sends to every pushSubs entry within 5 s
```

Uses `web-push` with VAPID keys (approval required before adding the dependency). Sends run in parallel with a per-send 4-second timeout. A 404 or 410 response deletes the subscription and sending continues. `notifyWicket` is called after the ball is persisted and broadcast, outside the queue's critical path, so a slow push endpoint never delays the next ball.

### Redis bridge (`ws/redisBridge.js`, only when `REDIS_URL` is set)

```js
bridge.publish(matchId, serialisedMessage)       // channel krikbuzz:events
bridge.onMessage(handler)                         // re-broadcasts locally
lock.acquire() / renew() / release()              // key krikbuzz:sim-lock, TTL 30 s, renewed every 10 s
```

Without `REDIS_URL` the hub broadcasts in-process and never loads the Redis module (Req 18.6).

## REST Contract

All bodies are JSON. Errors always use the Error_Envelope `{ "error": { "code": "...", "message": "..." } }`. Field-level validation errors add `error.fields: [{ path, message }]`.

| Method and path | Auth | Request | Success response |
|---|---|---|---|
| GET `/api/health` | none | none | `200 { "status": "ok" }` |
| POST `/api/auth/signup` | none | `{ email, password, displayName? }` | `201 { token, user }` |
| POST `/api/auth/login` | none | `{ email, password }` | `200 { token, user }` |
| GET `/api/matches` | none | none | `200 { matches: [...] }` |
| GET `/api/matches/:id` | none | none | `200 { match, state, squads }` |
| GET `/api/matches/:id/balls?since=N` | none | `since` integer 0 to 2147483647 (optional, default 0) | `200 { balls: [...] }` ascending, empty list if none |
| POST `/api/matches/:id/predictions` | fan | `{ innings, over, bucket }` | `201 { prediction: { over, bucket } }` |
| GET `/api/matches/:id/leaderboard?scope=all|match` | none | none | `200 { entries: [{ rank, userId, displayName, points }] }` (max 100) |
| GET `/api/matches/:id/chat` | none | none | `200 { messages }` most recent 50, ascending |
| POST `/api/matches/:id/chat` | fan or admin | `{ text }` 1 to 200 chars | `201 { message }` |
| POST `/api/matches/:id/ask` | fan or admin | `{ question }` 1 to 300 chars | `200 { answer, grounded, evidence }` |
| POST `/api/matches/:id/simulate` | admin | `{ action }` | `200 { ok: true, seq }` |
| POST `/api/push/subscribe` (Phase 9) | fan | `{ endpoint, keys }` | `201 { ok: true }` |

A `user` object is `{ id, email, displayName, role, points }`. The password hash is stripped by a single `toPublicUser` function used by every route (Req 6.12).

Middleware order for admin routes: `requireAuth`, then `requireRole('admin')`. Any `/api/*` path with no route reaches `notFoundApi` and returns `404 NOT_FOUND`. All other GET paths that match no static file return `index.html`.

### Error codes

| Code | Status | Used when |
|---|---|---|
| VALIDATION | 400 | Zod failure, bad `since`, bad bucket, bad question or chat length, unsupported simulate action |
| UNAUTHORIZED | 401 | Missing, malformed, tampered or expired token, wrong credentials, guest on a protected route |
| FORBIDDEN | 403 | Fan on an admin route, or Admin on the fan-only predictions route |
| NOT_FOUND | 404 | Unknown match, unknown `/api` route |
| EMAIL_TAKEN | 409 | Signup with an existing email (case-insensitive) |
| LOCKED | 409 | Prediction for a current, locked, past or far-future over |
| DUPLICATE | 409 | Second prediction for the same over, or a duplicate-key write |
| ABUSE | 422 | Chat message blocked by blocklist or Gemini |
| RATE_LIMITED | 429 | Login (5 failures per 15 min per IP and email), chat (6th in 10 s), ask (6th in 60 s) |
| INTERNAL | 500 | Unexpected error. The body has no stack trace |

## WebSocket Contract

Endpoint: `/ws?matchId=<id>&since=<N>`.

Server to client message types: `ball`, `commentary`, `chat`, `prediction_window`, `leaderboard`, `presence`, `ping`. Client to server: `visibility`.

```jsonc
// ball
{ "type":"ball","seq":412,"matchId":"demo","cycle":3,"innings":1,"over":6,"ball":2,"delivery":3,
  "legal":true,"batter":"f3","nonStriker":"f4","bowler":"c8","runs":4,"extras":0,"extraType":null,
  "totalRuns":4,"wicket":false,"dismissal":null,
  "score":{"runs":57,"wickets":2,"overs":"6.2","runRate":"9.12","target":null},
  "commentary":"...","commentarySource":"library","timestamp":"2026-12-22T10:15:30.120Z" }

// commentary (late text update for a seq, if used)
{ "type":"commentary","seq":412,"text":"...","commentarySource":"gemini" }
// chat
{ "type":"chat","id":"...","userId":"...","displayName":"...","text":"...","createdAt":"..." }
// prediction_window
{ "type":"prediction_window","matchId":"demo","cycle":3,"innings":1,"over":7 }
// leaderboard
{ "type":"leaderboard","scope":"all","entries":[{ "rank":1,"userId":"...","displayName":"...","points":23 }] }
// presence
{ "type":"presence","viewers":12 }
// ping (every 25 s)
{ "type":"ping","t":1766398530000 }
// client -> server
{ "type":"visibility","state":"hidden" }
```

Close codes: 1008 unknown or missing `matchId`, 1011 backlog failure, 1013 or `terminate()` for slow consumers (client sees an abnormal close and reconnects).

## Data Models

Nine collections exactly: `users`, `matches`, `players`, `balls`, `predictions`, `chats`, `commentary`, `aiUsage`, `pushSubs`.

```js
// users
{ _id, email (lowercased, unique), passwordHash, displayName, role: 'fan'|'admin', points: 0, createdAt }
// matches
{ _id: 'demo', title, teams: [{ id, name, players: [playerId] }, ...], status: 'live', cycle, createdAt }
// players
{ _id: 'f1', matchId, teamId, name, role, order }
// balls
{ _id, matchId, seq, cycle, innings, over, ball, delivery, legal, batter, nonStriker, bowler, runs, extras,
  extraType, totalRuns, wicket, dismissal, score:{runs,wickets,overs,runRate,target},
  commentary, commentarySource, timestamp, createdAt: Date }
// predictions
{ _id, userId, matchId, cycle, innings, over, bucket, points: 0, scored: false, createdAt }
// chats
{ _id, matchId, userId, displayName, text, createdAt: Date }
// commentary (library storage and optional generated-line audit)
{ _id, key: 'batterId:bowlerId:outcome', lines: [string], source: 'library' }
// aiUsage
{ _id: 'YYYY-MM-DD', count: 0, updatedAt }
// pushSubs
{ _id, endpoint (unique), keys: { p256dh, auth }, userId, createdAt }
```

### Indexes (created before the server accepts requests)

| Collection | Index | Purpose |
|---|---|---|
| `balls` | `{ createdAt: 1 }`, `expireAfterSeconds: 604800` | 7-day TTL |
| `balls` | `{ matchId: 1, seq: 1 }` unique | Gapless Seq, duplicate guard, `since` queries |
| `chats` | `{ createdAt: 1 }`, `expireAfterSeconds: 86400` | 24-hour TTL |
| `chats` | `{ matchId: 1, createdAt: -1 }` | Recent 50 query |
| `users` | `{ email: 1 }` unique | Duplicate signup guard |
| `predictions` | `{ userId: 1, matchId: 1, cycle: 1, innings: 1, over: 1 }` unique | One prediction per over per Cycle. On startup `ensureIndexes` drops any other unique index on `predictions` (for example the older key without `cycle`) before creating this one. |
| `predictions` | `{ matchId: 1, innings: 1, over: 1, scored: 1 }` | Settlement lookup |
| `users` | `{ points: -1, createdAt: 1, _id: 1 }` | All-time leaderboard |
| `pushSubs` | `{ endpoint: 1 }` unique | Upsert by endpoint |
| `commentary` | `{ key: 1 }` unique | Library lookup |

`createIndex` is idempotent, so a second start leaves existing indexes and data alone. Index creation failure aborts startup (Req 4.8, 4.10). A unique-index violation (`E11000`) maps to `DUPLICATE` and leaves the original document unchanged.

### Seeding

On start, if all nine collections are empty or absent, seed one match, two teams, 11 players each, the Admin user (bcryptjs hash of `ADMIN_PASSWORD`) and the commentary library. Missing `ADMIN_EMAIL` or `ADMIN_PASSWORD` aborts startup. Seeding checks emptiness before inserting, so a restart does not duplicate data.

### In-memory state

| State | Owner | Lost on restart? | Recovery |
|---|---|---|---|
| Engine state, `nextSeq`, cycle | Match_Queue context | Yes | `maxSeq` read plus fold of current-cycle balls |
| Ring_Buffer | Hub | Yes | Re-filled from last 500 balls in Mongo |
| `pendingLines` | Commentary_Service | Yes | None needed (fallback lines) |
| Presence map | Presence_Tracker | Yes | Clients reconnect |
| Limiters, ask cache, moderation cache | Process | Yes | Cold start is safe |

## UI Design

### Design tokens (`styles/tokens.css`)

All colours come from CSS variables, with Tailwind mapped to them (`colors: { bg: 'var(--bg)', ... }`). Light and dark themes are set by `[data-theme]` on `<html>`, defaulting to `prefers-color-scheme`.

| Token | Light | Dark | Use |
|---|---|---|---|
| `--bg` | `#F6F7F4` | `#0E1411` | Page background |
| `--surface` | `#FFFFFF` | `#17201B` | Cards, score block |
| `--ink` | `#101814` | `#EEF3EF` | Primary text |
| `--ink-muted` | `#4A5A50` | `#A9B8AE` | Secondary text |
| `--accent` | `#0B6B3A` | `#4ADE80` | Primary actions, focus ring |
| `--four` | `#0A5CB5` | `#7DB8FF` | Four chip |
| `--six` | `#7A2BB8` | `#D2A6FF` | Six chip |
| `--wicket` | `#B3261E` | `#FF8A80` | Wicket chip |
| `--extra` | `#8A5A00` | `#F5C451` | Wide, no-ball chips |
| `--border` | `#CBD5CE` | `#2C3A32` | Dividers |

Contrast values are checked by a unit test that computes the WCAG ratio for each text and background pair in both themes (4.5:1 for small text, 3:1 for large text and chip borders). The hex values above are the starting point and the test is the source of truth.

Typography: headings and numerals use Barlow Condensed (weights 600 and 700, tabular numerals for scores), body uses Figtree. Fonts are self-hosted from `web/public/fonts` with `font-display: swap` so the offline shell still renders. Spacing uses a 4 px scale. Every interactive control has `min-height: 44px; min-width: 44px`.

### Layout

- Mobile first. One column up to 768 px. From 768 px the Live tab shows the over tape and ball list beside a sticky scorecard summary.
- Header (`<header>`), nav (`<nav>`), `<main id="main" tabindex="-1">`, `<footer>`. The skip link is the first focusable element and moves focus to `#main`.
- Match centre: the score block is `position: sticky; top: 0` above the tab content. The over tape sits directly below it. Tab content scrolls underneath.

### Over_Tape

One chip per delivery of the current over, in delivery order. Each chip shows a text label and has an `aria-label`.

| Outcome | Label | aria-label example |
|---|---|---|
| dot | `0` | "Over 6.2, no run" |
| runs 1 to 3 | `1`, `2`, `3` | "Over 6.2, two runs" |
| four | `4` | "Over 6.2, four runs" |
| six | `6` | "Over 6.2, six runs" |
| wicket | `W` | "Over 6.2, wicket, caught" |
| wide | `Wd` | "Over 6.2, wide" |
| no-ball | `Nb` | "Over 6.2, no ball" |
| bye | `B` | "Over 6.2, byes" |

Colour is a second cue only. Shape differs as well: boundaries use a heavier border, wickets are filled, extras are dashed. The tape clears when a new over starts, and the previous over remains in the ball list.

### Tabs and screens

Tabs, in order: **Live**, **Scorecard**, **Predict**, **Chat**, **Ask**. They follow the WAI-ARIA tabs pattern: `role="tablist"`, `role="tab"` with `aria-selected`, roving `tabindex`, and a single `role="tabpanel"` visible at a time. `nextTabIndex(current, key, count)` is a pure function handling Right, Left, Home, End and wrap-around.

| Screen | Content |
|---|---|
| Match list | Cards for matches, live badge, score. Guests can view. |
| Match centre | Score block, over tape, five tabs |
| Sign in / Sign up | Forms with inline field errors from `error.fields` |
| Profile | Display name, points, notification toggle, theme toggle |
| Admin | Simulate controls. Link is omitted unless role is `admin`. |
| 404 | Message and a control that navigates to the match list |

Tab behaviour:

- **Live**: newest ball first or last per layout, commentary line with a small "AI" label only when `commentarySource` is `gemini`. When the user has scrolled up more than 80 px from the newest ball, auto-scroll stops and a "N new balls" button shows. Activating it scrolls to the newest ball within 500 ms and hides it. The "Catch me up" banner appears after 60 seconds or more away if at least one ball was missed, with the number missed and the current score.
- **Scorecard**: batters, bowlers, extras, fall of wickets, run progression chart (when graph views are enabled).
- **Predict**: three bucket buttons, countdown-free status text ("Open for over 7", "Locked"), the user's current prediction, a leaderboard with All-time and This match toggle.
- **Chat**: plain-text list (React text nodes only, no `dangerouslySetInnerHTML`), input with a 200-character counter.
- **Live**: the latest innings summary card appears at the top of the Live tab, and only there. The Ask tab does not show it.
- **Ask**: input with 300-character limit, optional voice button where `SpeechRecognition` exists, answer card with a "See the balls" control that opens a proof view listing exactly the Evidence_List balls in that order.

### Eight states

Each state has its own icon, heading text and a distinct container style, so none can be confused with another.

| State | Heading text | Trigger |
|---|---|---|
| loading | "Loading match…" with skeleton blocks | First fetch in flight |
| empty | "No balls yet" or "No messages yet" | Zero items |
| error | "Something went wrong" with a Retry button | Failed request |
| reconnecting | "Reconnecting…" banner, shown within 1 second of disconnect | WS down |
| caught-up | "You're caught up" toast after merge | Reconnect and replay done |
| locked | "Predictions locked for this over" | `LOCKED` response or window closed |
| rate-limited | "Slow down. Try again in N s" using `Retry-After` | `RATE_LIMITED` |
| blocked | "You need an admin account to view this" | Admin route opened by a non-admin |

### Match_Store_Client and WS client (`web/src/store`, `web/src/api/ws.js`)

```js
createMatchStore() -> { lastSeq, balls, ingest(ball), merge(balls), missing() }
ingest(ball): if ball.seq <= lastSeq => discard; if ball.seq === lastSeq+1 => append; else => needs gap fetch
backoffDelay(attempt, rand) -> clamp(0.5 * 2^attempt, 0.5, 10) seconds * (1 + (rand*2-1)*0.2)
```

Reconnect flow: connect with `since=lastSeq`. A ball with Seq above `lastSeq + 1` triggers `GET /balls?since=lastSeq`, merged in ascending order so each Seq from `lastSeq+1` through the received Seq is present exactly once. Gap-fetch failures show "reconnecting" and retry with the same backoff up to 5 attempts, keeping stored balls and `lastSeq` unchanged. The `online` event and `visibilitychange` to visible start an immediate attempt (within 100 ms) when the socket is down. Visibility changes are sent as `visibility` messages within 1 second.

### Accessibility

- Announcer: `createAnnouncer()` takes displayed balls and queues a message only for wickets, fours, sixes and over ends. The queue is flushed to a single `aria-live="polite"` region in arrival order, one message per 1-second window slot, so none are dropped when several occur together.
- Reduced motion: a global `@media (prefers-reduced-motion: reduce)` rule sets `animation: none; transition: none`. Smooth scroll is replaced by instant scroll under that setting.
- Focus: visible 3 px focus ring using `--accent` with a 2 px offset. Tab key order follows visual order.
- Forms: every input has an associated label, errors are linked with `aria-describedby`.
- Screen reader text for chips as above. The chart has a data-table alternative.

### PWA (Phase 9)

`manifest.webmanifest` plus `sw.js`. The Service_Worker precaches the app shell and uses a runtime cache for `GET /api/matches/:id` scorecards, keeping at most 10 matches and evicting the least recently viewed. Offline, it serves the shell and the last scorecard, and the UI shows an "Offline, last updated HH:MM" indicator. With no cached scorecard it shows "No offline scorecard available". A status page shows the connection state (connected, reconnecting, disconnected) and `lastSeq`, updating within 1 second of a change.

## Scaling Path

Single instance (default): everything in one process; the hub broadcasts in-process.

Two or more instances with `REDIS_URL`:

```mermaid
flowchart LR
  subgraph A[Instance A]
    SIMA[Simulator, holds lock]
    HA[Hub A]
  end
  subgraph B[Instance B]
    SIMB[Simulator, standby]
    HB[Hub B]
  end
  R[(Redis: channel krikbuzz:events, key krikbuzz:sim-lock)]
  SIMA -->|persist, then publish| R
  R -->|subscribe| HA
  R -->|subscribe| HB
  HA --> CA[Clients on A]
  HB --> CB[Clients on B]
```

- The Simulator publishes the serialised ball message to one channel. Every instance, including the publisher, receives it from Redis and broadcasts locally, so each client gets it exactly once (the publisher does not also broadcast directly).
- Lock: `SET krikbuzz:sim-lock <instanceId> NX PX 30000`, renewed every 10 seconds with a compare-and-extend script. A standby tries every 10 seconds, which meets the 45-second takeover limit (30 s expiry plus up to 10 s poll plus start time). On takeover the new Simulator reads `maxSeq` from Mongo and continues from `max+1`. Because publish happens after persist, no published ball is skipped or repeated.
- Redis loss: log an error, keep serving local sockets, retry every 5 seconds, resume publish and subscribe on reconnect. Missed events are recovered by clients through the `since` replay from Mongo.
- The ring buffer is per instance and fed by the subscription, so every instance can serve replay.
- Match_Queue is only needed on the instance that holds the Simulator lock. Admin simulate and prediction submission go to whichever instance receives them. For multi-instance, these must be forwarded to the lock holder or made safe through Mongo-level atomicity (the unique `(matchId, seq)` index already prevents duplicate Seq). This is listed as a follow-up in the README, not built in v1.

**First component to fail at 100,000 concurrent fans:** the single Node process's WebSocket fan-out (CPU for send and kernel socket buffers, plus the file descriptor and memory limits of a free instance). Observable failure: delivery lag grows beyond 1 second and slow-client terminations rise. Mitigation order: (1) keep serialise-once broadcast, (2) set `REDIS_URL` and add instances behind a load balancer, (3) move the Simulator to a dedicated worker instance, (4) put presence counts in Redis, (5) raise Mongo tier from M0 and add a read replica for replay. The README carries this section (Req 18.7, 20.9).

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Redundancy review applied before writing these: purity (2.1) and invalid-input no-op (2.14, 2.15) stay separate because one checks determinism and the other the error path. Wicket accounting (2.4, 2.5) merged into the extras/legal-ball accounting property. Chat and Ask limiters share one sliding-window property. Properties on `since` normalisation and gapless replay are kept apart because normalisation is also used by REST validation. Overs format and run rate merged.

### Property 1: applyBall is pure and deterministic

*For any* valid innings state and valid outcome, calling `applyBall` twice with equal inputs returns deeply equal results, and the input state and outcome are deeply equal to their values before the call.

**Validates: Requirements 2.1**

### Property 2: Team total equals batter runs plus extras

*For any* valid starting state and any sequence of valid outcomes applied until the innings ends or the sequence is exhausted, after every applied ball the sum of all batter runs plus total extras equals the team total, and the total never decreases.

**Validates: Requirements 2.13, 2.2, 2.3**

### Property 3: Ball accounting by outcome type

*For any* valid state and outcome: a wide or no-ball with `r` bat runs adds `1 + r` to the total and to extras and leaves `legalBalls` unchanged; a bye of `b` runs adds `b` to the total and extras, adds nothing to any batter and increases `legalBalls` by 1; every other outcome increases `legalBalls` by 1; a wicket increases `wickets` by 1 and marks the dismissed batter out; a run out additionally leaves the bowler's wicket tally unchanged.

**Validates: Requirements 2.2, 2.3, 2.4, 2.5**

### Property 4: Strike rotation

*For any* valid state and outcome that is applied, striker and non-striker are swapped exactly when (runs run by the batters is odd) XOR (the delivery is the sixth legal ball of an over). Wides and no-balls with no completing legal ball follow the first term only.

**Validates: Requirements 2.8, 2.9**

### Property 5: Bowler selection constraints

*For any* valid innings simulated to completion, no bowler bowls more than 24 legal balls, and no bowler bowls two consecutive overs.

**Validates: Requirements 2.10, 2.11**

### Property 6: Innings ends exactly on its terminal conditions

*For any* sequence of valid outcomes, the innings status becomes `ended` exactly when wickets reach 10, legal balls reach 120, or the chasing total exceeds the target, and any outcome applied after that returns an error with the state unchanged.

**Validates: Requirements 2.12, 2.14**

### Property 7: Invalid outcomes leave state unchanged

*For any* state and any invalid outcome (run value outside 0 to 6, unknown type, bye with 0 runs, or a state with no eligible bowler), `applyBall` returns an error with a reason and returns a state deeply equal to the input.

**Validates: Requirements 2.14, 2.15**

### Property 8: Overs and run-rate formatting

*For any* `legalBalls` from 0 to 120 and any `runs`, the overs string equals `floor(legalBalls/6)` joined by `.` with `legalBalls % 6`, and the run rate equals `runs*6/legalBalls` rounded to 2 decimals when `legalBalls > 0` and `0.00` otherwise.

**Validates: Requirements 2.6, 2.7**

### Property 9: Gapless replay for any since

*For any* latest sequence number `L`, any `since` from 0 to `L + 10`, any ring-buffer capacity and content, and any interleaving of live arrivals during the replay, the sequence sent to the connection has consecutive Seq values starting at `since' + 1` (where `since'` is the normalised `since`), with no gaps and no duplicates, strictly ascending for the connection's lifetime.

**Validates: Requirements 7.11, 7.12, 7.14, 19.7**

### Property 10: since normalisation

*For any* raw `since` value, the normalised value equals the value when it is a non-negative integer not greater than the latest Seq, and equals the latest Seq when the value is missing, not an integer, negative, or greater than the latest Seq (and then no backlog is sent).

**Validates: Requirements 7.15**

### Property 11: Ring buffer keeps the last 500

*For any* sequence of `n` pushed balls, the buffer holds `min(n, 500)` balls, they are the most recent ones in order, and the 501st push discards exactly the oldest.

**Validates: Requirements 7.17**

### Property 12: Persist before broadcast

*For any* ball and any store that succeeds or fails, a ball is broadcast if and only if its insert succeeded and the insert completed before the broadcast; when the insert fails, no client receives the ball and Seq is not consumed.

**Validates: Requirements 7.4, 7.5, 3.6**

### Property 13: Ball message completeness

*For any* generated ball, the serialised ball message contains every required field (`type`, `seq`, `matchId`, `cycle`, `innings`, `over`, `ball`, `delivery`, `legal`, `batter`, `nonStriker`, `bowler`, `runs`, `extras`, `extraType`, `totalRuns`, `wicket`, `dismissal`, `score{runs,wickets,overs,runRate,target}`, `commentary`, `commentarySource`, `timestamp`) and `commentarySource` is exactly one of `library`, `gemini` or `template`.

**Validates: Requirements 7.2, 12.9**

### Property 14: Balls-since query

*For any* stored ball set and any integer `N` from 0 to 2,147,483,647, the REST response contains exactly the balls with Seq greater than `N` in ascending order, and is empty when none exist; *for any* `since` value that is not such an integer, the response is `400 VALIDATION`.

**Validates: Requirements 5.6, 5.9**

### Property 15: Seq continuity across cycles and restarts

*For any* number of simulated deliveries spanning any number of cycle boundaries and any restart point, Seq values increase by exactly one per delivery, never reset, and after a restart the next Seq is `max(seq) + 1` (or 1 when no balls exist).

**Validates: Requirements 3.5, 3.6, 3.7, 3.8**

### Property 16: Ball interval parsing

*For any* raw `BALL_INTERVAL_MS` value, the parsed interval equals the value when it is an integer from 500 to 3000, and equals 2500 with a warning otherwise (2500 with no warning when unset).

**Validates: Requirements 3.2, 3.3**

### Property 17: Client store merge

*For any* arrival order, duplication and omission pattern of balls followed by a gap fill, the store never contains a Seq twice, `lastSeq` never decreases, balls with Seq less than or equal to `lastSeq` leave the store unchanged, and after gap fill the store holds each Seq from the first to the highest received exactly once.

**Validates: Requirements 8.1, 8.3, 8.5**

### Property 18: Reconnect backoff

*For any* attempt number and jitter sample, the delay is the base `min(0.5 * 2^attempt, 10)` seconds multiplied by a factor in `[0.8, 1.2]`, and attempt 0 follows a successful connection.

**Validates: Requirements 8.6**

### Property 19: Presence

*For any* sequence of connect, disconnect and visibility events, `someoneWatching()` is true if and only if at least one currently connected client's latest reported state is visible.

**Validates: Requirements 8.11**

### Property 20: Prediction acceptance and locking

*For any* match state and any submission, the prediction is accepted if and only if the bucket is one of `0-5`, `6-10`, `11+` and the over equals the open over; an invalid bucket returns `VALIDATION`; any over that is current, locked, past or far-future returns `LOCKED`; a second submission by the same user for the same over returns `DUPLICATE` and leaves the first unchanged; and *for any* interleaving of submissions with the first delivery of an over, submissions processed after that delivery for that over are rejected.

**Validates: Requirements 9.1, 9.2, 9.3, 9.4, 9.5**

### Property 21: Over scoring

*For any* over deliveries and predicted bucket, the over's runs equal the sum of runs plus extras of its deliveries, and the points are 10 when the bucket contains the runs, 3 when the bucket is adjacent to the containing bucket, and 0 otherwise (`0-5` and `11+` are not adjacent).

**Validates: Requirements 9.7**

### Property 22: Scoring is idempotent

*For any* set of predictions and any number of repeated settlements of the same over, every user's total points after the repeated runs equal the totals after the first run.

**Validates: Requirements 9.8**

### Property 23: Leaderboard ordering and ranking

*For any* set of users and points, the leaderboard is ordered by points descending, then earliest creation time, then ascending user id; users with equal points share a rank; it has at most 100 entries; the match scope excludes users with 0 points in that match; and repeating the request with unchanged points returns an identical order.

**Validates: Requirements 10.1, 10.2, 10.3**

### Property 24: Moderation normalisation and blocklist matching

*For any* text, `normalise` produces lower-case text with no accents, no run of 3 or more identical characters, and the listed substitutions applied; `normalise` is idempotent; and *for any* blocklist term obfuscated by case changes, accents, character substitutions or letter repetition, the message is rejected with `ABUSE` without a Gemini call.

**Validates: Requirements 11.5, 11.6, 11.7**

### Property 25: Chat and ask input validation

*For any* chat text, the message is accepted only when its trimmed length is from 1 to 200, and *for any* question, it is accepted only when its trimmed length is from 1 to 300; rejected inputs return `VALIDATION` and cause no store, broadcast, cache, matcher, Gemini or MongoDB access.

**Validates: Requirements 11.2, 13.2**

### Property 26: Sliding-window rate limit

*For any* sequence of request timestamps for one key, the limiter allows a request if and only if fewer than `limit` allowed requests fall in the preceding window (5 per 10 seconds for chat, 5 per 60 seconds for ask), rejected requests are not counted, and `retryAfterSec` equals the whole seconds until the oldest in-window request leaves the window.

**Validates: Requirements 11.3, 13.10**

### Property 27: Recent chat query

*For any* set of stored chat messages, the recent-messages query returns at most the 50 newest messages of the match in ascending order of creation time.

**Validates: Requirements 11.13**

### Property 28: Commentary validator rejects invented content

*For any* line containing a digit 0-9, or a number word (case-insensitive), or a person name that is not in the current squads, or a length above the configured maximum, `validateLine` rejects it; and *for any* line made only from allowed words, names from the squads and a length at or below the maximum, it accepts it.

**Validates: Requirements 12.5**

### Property 29: Commentary fallback and source labelling

*For any* batch containing a mix of valid, invalid, missing lines, failures, timeouts or unparseable responses, each ball receives a line that passed validation, `commentarySource` is `gemini` only for lines taken from a valid Gemini response, valid lines in a partly invalid batch are still used, and balls without a valid Gemini line use the library line when one exists, else a template line.

**Validates: Requirements 12.1, 12.2, 12.6, 12.7, 12.9**

### Property 30: Batching, presence and budget

*For any* sequence of `n` balls, batch size `B` from 1 to 50, watching pattern and cap `C`: no Gemini commentary call is made while nobody is watching; while watching, calls are made once per `B` balls; the number of Gemini calls in a UTC day never exceeds `C`; and the day's stored count equals the number of calls made, each successful or failed call counted once.

**Validates: Requirements 12.3, 12.4, 12.10, 12.11**

### Property 31: Ask validation, grounding and evidence

*For any* Intent object, the query runs only if Zod validation passes (otherwise the refusal answer is returned and no query runs); *for any* answer, `evidence` is sorted ascending, has no duplicates and has at most 50 entries; and *for any* Gemini output, no Gemini-generated text appears in the answer.

**Validates: Requirements 13.3, 13.4, 13.6, 13.9**

### Property 32: Ask cache returns identical answers

*For any* normalised question and unchanged match state, repeating the question returns a response deeply equal to the first and makes no additional Gemini call.

**Validates: Requirements 13.13**

### Property 33: Innings summary figures come from stored data

*For any* stored innings data, the template summary has exactly 3 highlights whose numeric figures all appear in the stored data; and *for any* summary with any figure altered, `validateSummary` fails and the template is used.

**Validates: Requirements 14.1, 14.2, 14.3, 14.4**

### Property 34: Signup, role and public user shape

*For any* valid email (3 to 254 characters, valid format) and password (8 to 72 characters), signup creates a user with role `fan` and a stored hash that differs from the password, regardless of any `role` in the body; *for any* invalid email or password it returns `VALIDATION` and creates no user; *for any* email that differs only by case from an existing one it returns `EMAIL_TAKEN`; and no response from any route contains `passwordHash`.

**Validates: Requirements 6.1, 6.2, 6.3, 6.7, 6.12**

### Property 35: Startup configuration validation

*For any* subset of required variables that is missing or empty, `validateConfig` reports exactly that set of names and `ok` is false; with all present it reports ok.

**Validates: Requirements 1.6**

### Property 36: Tab keyboard navigation

*For any* tab count and current index, Right Arrow moves to the next index with wrap from last to first, Left Arrow moves to the previous with wrap from first to last, Home moves to 0, and End moves to the last.

**Validates: Requirements 16.3**

### Property 37: Announcement filtering and order

*For any* sequence of displayed balls, the announcer queues messages only for wickets, boundaries (four or six) and over ends, in the order the events occurred, and discards none when several occur in one window.

**Validates: Requirements 16.4, 16.5**

### Property 38: Ball chip labelling

*For any* ball, the chip has a non-empty visible text label drawn from the allowed label set and an `aria-label` that contains the over number and the outcome in words.

**Validates: Requirements 16.6, 15.3**

### Property 39: Offline scorecard cache keeps the 10 most recently viewed

*For any* sequence of match views, the cache holds at most 10 matches and they are the 10 most recently viewed, with the least recently viewed evicted first.

**Validates: Requirements 17.2**

### Property 40: Push subscription upsert

*For any* sequence of subscription saves, `pushSubs` holds exactly one entry per distinct endpoint and the latest keys for that endpoint.

**Validates: Requirements 17.5**

### Property 41: Run progression series

*For any* innings balls, the cumulative-runs-per-over series is non-decreasing, has one point per completed over, and its last value equals the sum of `totalRuns` of those overs' balls.

**Validates: Requirements 17.11**

## Error Handling

| Area | Failure | Behaviour |
|---|---|---|
| Startup | Missing required config | Log every missing variable name, no listen, exit code 1 within 5 s |
| Startup | Index creation or seed failure | Abort with cause, accept no requests |
| Startup | `BALL_INTERVAL_MS` invalid | Use 2500, log a warning |
| Simulator | Ball_Store unreadable at restart | Bowl nothing, log error, retry every 5 s |
| Simulator | `insertBall` fails | State and Seq unchanged, nothing broadcast, next tick retries the same Seq |
| Simulator | `applyBall` returns an error | Log, discard the outcome, draw again on the next tick, state unchanged |
| REST | Zod failure | 400 VALIDATION with field list, no state change |
| REST | Unknown `/api` route or match | 404 NOT_FOUND JSON, never `index.html` |
| REST | Unexpected exception | 500 INTERNAL, no stack trace in body, stack logged server-side |
| REST | Mongo duplicate key `E11000` | Mapped to DUPLICATE (or EMAIL_TAKEN for `users.email`), original document unchanged |
| Auth | Wrong password or unknown email | 401 with identical body and message |
| Auth | Missing, malformed, tampered or expired JWT | 401 UNAUTHORIZED |
| Auth | Failed login limit | 429 RATE_LIMITED, successful logins not counted |
| WS | Unknown or missing matchId | Close 1008, no ball messages |
| WS | Backlog read fails | Close 1011, client reconnects with `lastSeq` |
| WS | `bufferedAmount` above 1 MiB | `terminate()` that socket only |
| WS | Malformed client message | Ignore, no close |
| Client | Gap fetch fails or leaves a gap | Show reconnecting, retry with backoff up to 5 times, store unchanged until success |
| Client | Socket closes | Exponential backoff with jitter; `online` and visible events bypass the delay |
| Gemini | Timeout, error, unparseable or budget exhausted | Moderation uses local result only (not cached); commentary uses library or template; ask uses rule matcher only; no retry of a failed batch |
| Chat | Gemini abuse check times out | Accept message based on local blocklist |
| Predictions | Over locked or not open | 409 LOCKED, existing predictions untouched |
| Push | Endpoint returns 404 or 410 | Delete the subscription, continue with the rest |
| Redis | Connection lost | Log, keep local clients, retry every 5 s, resume on reconnect |
| Summary | Innings data missing | Return `SUMMARY_UNAVAILABLE`, publish nothing |

Errors are created through `lib/errors.js` (`AppError(code, status, message, fields?)`). A single `errorHandler` turns `AppError`, `ZodError` and Mongo duplicate errors into the Error_Envelope. Anything else becomes `INTERNAL` with a generic message.

## Testing Strategy

### Approach

Both unit tests and property tests are used. Unit tests cover concrete examples, integration points and error paths. Property tests cover the universal properties above. Test IDs from the requirements (E1-E10, A1-A7, R1-R7, F1-F2, P1-P8, C1-C7, I1-I10, U1-U5) appear in test case names. If the original test sheet defines specific cases for those IDs, those definitions win and each is mapped to the closest component below.

| Layer | Tool | Scope |
|---|---|---|
| Engine, scoring, replay planner, validator, normaliser, limiter, backoff, parsers | Vitest plus fast-check | Properties 1-19, 21-26, 28, 35-41 |
| REST routes, auth, roles | Vitest plus Supertest with an in-memory or test-database Mongo and injected fakes | A, R, F IDs, Properties 14, 20, 23, 27, 34 |
| AI paths (commentary, ask, moderation, budget) | Vitest with a fake Gemini client (scripted success, timeout, error, garbage) | I IDs, Properties 29-33 |
| WebSocket hub | Vitest with real `ws` clients on an ephemeral port | Persist-before-broadcast, ping, backpressure, close codes |
| 50-client fan-out | `tests/realtime.mjs` | Req 19.5, 19.6 |
| UI | Playwright | U1-U5 plus keyboard, theme, reduced motion, reconnect |
| Infra and process | Manual or script | Indexes, deploy, TTL, README sections |

### Property-based testing

- Library: **fast-check** with Vitest. It is a test-only dependency and needs user approval before it is added (Req 20.4). Property tests are not implemented from scratch.
- Every property runs at least 100 iterations (`fc.assert(prop, { numRuns: 100 })`; Property 9 uses at least 100 generated cases as Req 19.7 requires).
- Each property is implemented by a single property-based test and carries a comment tag in the form **Feature: krikbuzz-live, Property {number}: {property_text}**.
- Generators: `arbOutcome`, `arbValidState` (built by folding generated outcomes through the engine, so it is always reachable), `arbSince(latest)` (0 to latest+10), `arbLiveArrivals`, `arbGeminiBatch` (valid, digit-bearing, long, foreign-name and missing lines), `arbObfuscatedBlocklistTerm`, `arbTimestamps` (monotone). A seeded rng and a fake clock are injected so failures are reproducible from the fast-check seed.

### Unit and integration test focus

- Engine: one test per E1-E10 for concrete cricket scenarios (wide, no-ball, bye, run out, over end, 4-over bowler cap, target chase end).
- Simulator: weights total 100, cycle rollover with a fake clock, resume from `max(seq)+1`, unreadable store retry.
- REST: route list smoke test, SPA fallback versus `/api` 404, error envelope shapes, same body for both login failures, JWT expiry of 7 days, login limiter with 5 failures per 15 minutes, admin 401 versus 403.
- Hub: close code 1008, close 1011 on backlog failure, `terminate()` on `bufferedAmount` above 1 MiB with others unaffected, ping interval at 25 s with a fake timer, single serialisation (spy on `JSON.stringify` count).
- Chat and moderation: Gemini timeout falls back to the local result and is not cached, cached result reused for identical normalised text, plain-text rendering test in Playwright with `<img onerror>` input.
- Ask: pipeline order spy (cache, matcher, Gemini), refusal text lists every Intent, no-data answer, guest 401 touches nothing.
- Push: mocked `web-push`, 410 deletes the subscription and continues.
- Redis: tested with a real Redis in a local container for Req 18, marked as an integration suite and skipped when `REDIS_URL` is not set.
- UI (Playwright): U1-U5 cover score block sticky position, over tape chips, tab keyboard use, state screens, "N new balls" control, catch-up banner, axe-core contrast and landmark checks, offline mode.
- Live smoke: after each phase, run the full suite and then test on the live link.

### Where property-based testing is not used

Infrastructure and wiring (index creation, deploy, TTL, Render, Atlas) use smoke and integration tests with one to three examples. UI layout and appearance use Playwright and snapshot checks. CRUD reads with no transformation (match list, health) use example tests. The Redis lock and failover use integration tests because the cost and external dependency make repeated random runs poor value.

### Phase gate

For each phase: run the full suite, paste the unedited console output with pass and fail counts into the commit record, commit only when 0 tests fail, and never delete, skip or loosen an existing assertion, case or test ID (Req 19.8 to 19.10).

## Phased Build Mapping

Each phase starts with a written plan and waits for approval before code (Req 20.2). Each phase ends with a full test run, a live-link check, a commit and a push.

| Phase | Scope | Design sections built | Requirements | Test IDs and properties |
|---|---|---|---|---|
| 0 | Skeleton and deploy: Express + static + `/api/health`, config validator, `.env.example`, SPA fallback, `/api` 404, Render deploy, pinger | Config, REST health, error handler | 1, 5.3 to 5.5, 5.7 to 5.8 | F1-F2 (health, fallback), Property 35 |
| 1 | Engine: `applyBall`, bowler selection, format helpers, 20-over innings | Cricket_Engine | 2 | E1-E10, Properties 1-8 |
| 2 | Models, indexes, seed, Simulator, Match_Queue, Ring_Buffer, hub with replay, `balls?since`, `tests/realtime.mjs`, client store and backoff skeleton | Data models, Simulator, Ball_Store, hub, REST balls | 3, 4, 5.6, 5.9, 5.10, 7, 8.1 to 8.11, 19.5 to 19.7 | R1-R7, Properties 9-19, `realtime.mjs` |
| 3 | Auth: signup, login, JWT, roles, rate limit, admin simulate route | Auth_Service, middleware | 6, 3.13, 3.14 | A1-A7, Property 34 |
| 4 | Match screen: tokens, score block, over tape, five tabs, states, a11y, "N new balls", catch-up banner | UI Design | 15, 16 | U1-U5 (part), Properties 36-38 |
| 5 | Predictions and leaderboard | Prediction_Service, Leaderboard_Service | 9, 10 | P1-P8, Properties 20-23 |
| 6 | Chat and moderation (local blocklist, Gemini abuse check) | Chat_Service, Moderation_Filter | 11 | C1-C7, Properties 24-27 |
| 7a | Commentary library, templates, validator | Commentary_Service | 12.1, 12.2, 12.5, 12.9 | I (part), Properties 28, 29 |
| 7b | Gemini client, budget, batching, presence gating, look-ahead | Gemini_Client, AI_Budget, batcher | 12.3 to 12.11 | I (part), Properties 29, 30 |
| 7c | Ask the match, intents, cache, summaries (G2) | Ask_Service, summary | 13, 14 | I (rest), Properties 31-33 |
| 8 | Polish: reduced motion, theme, error and edge states, performance, Playwright pass | UI Design, accessibility | 15, 16 | U1-U5 (full) |
| 9 | PWA, offline scorecard, web push, voice ask, chart, status page, Redis bridge (G1) | PWA, Push_Service, Redis bridge | 17, 18 | Properties 39-41, Redis integration |
| 10 | README (assumptions, limits, reconnect, AI safety, 100k analysis), secrets scan, final run on the live link | Docs, delivery | 19, 20 | Full suite |

Delivery constraints carried from Requirement 20: the repository is created after 21 December 2026 and submitted by 11:59 PM IST on 27 December 2026, the live link stays up until 23:59 IST on 31 January 2027, no secrets are committed, and `.env.example` is the only committed environment file. New libraries beyond the stack (`web-push`, `fast-check`, a Redis client, `axe-core`) are requested from the user before use.

### Role access note

Chat and Ask accept both `fan` and `admin` tokens (`requireRole('fan', 'admin')`). Predictions stay fan-only: the Admin controls the simulator, so an Admin prediction could influence scoring fairness. The web client shows the Chat and Ask forms to Admins and shows a short note instead of the bucket buttons on the Predict tab.
