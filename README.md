# Krikbuzz Live

## What this is

Krikbuzz Live is a real-time cricket match centre. One Node.js service serves the React build, the `/api` REST endpoints and the `/ws` WebSocket from a single HTTP server and a single port.

A simulator bowls a demo match (fictional Hyderabad Falcons v Coastal Chargers) one ball every `BALL_INTERVAL_MS` and starts a new match cycle as soon as one ends, so the product is always live. Fans get:

- a live match screen (score, over tape, scorecard, commentary, chart, status page)
- over-by-over run predictions and a leaderboard
- match chat
- AI commentary, an "Ask" box and a match summary, all guarded against invented numbers
- an installable PWA with an offline scorecard and web push

Stack: Node.js (ES modules), Express, `ws`, Mongoose on MongoDB Atlas, Zod, React with Vite, Tailwind and React Router. Tests use Vitest, fast-check, Supertest and Playwright.

## Assumptions and limits

- The match data is simulated. No real match feed is used, and all teams and players are fictional.
- The service runs as one instance on Render's free tier. The instance sleeps when idle, so an external pinger must call `GET /api/health` every 5 to 10 minutes. That route does no database or AI call.
- MongoDB Atlas M0 is assumed (512 MB, small connection limit). The app uses `maxPoolSize` 10. Balls expire after 7 days and chat messages after 24 hours (TTL indexes, deletion is approximate and runs about once a minute).
- The AI is optional. Without `GEMINI_API_KEY`, or when the daily cap is used up or Gemini fails, commentary comes from a pre-built library and templates, and Ask answers only the questions the keyword matcher can classify.
- Chat messages are limited to the rules in the code (length, rate limit, blocklist). Ask questions are limited to 300 characters.
- Failed logins are limited to 5 per 15 minutes per IP and per email.
- Demo cycles never end. Ball `seq` numbers keep growing across cycles and are never reset.

## Setup

Requirements: Node.js 20.6 or later (the `--env-file` flag), a MongoDB database (Atlas or local).

```bash
npm install
cp .env.example .env        # then edit .env with your own values
node --env-file=.env server/src/index.js
```

The server needs `npm run build` first if you want it to serve the web app. For web development, run `npm run dev:web` as well.

```bash
npm run build               # builds the React app into web/dist
npm start                   # same as node server/src/index.js, reads variables from the environment
```

If a required variable is missing, the server logs the missing names, does not listen and exits with a non-zero code.

### Scripts

| Command | What it does |
| --- | --- |
| `npm test` | Vitest unit, property and API tests (single run) |
| `npm run test:e2e` | Playwright browser tests, including accessibility checks |
| `npm run test:realtime` | `tests/realtime.mjs`: 50 concurrent WebSocket clients must each receive every ball in order within 1 second |
| `npm run check:library` | Checks that every commentary library line passes the validator |
| `npm run build:library` | Rebuilds the commentary library file |
| `npm run backfill:commentary` | Fills missing commentary for stored balls (reads `.env`) |
| `node scripts/generate-vapid.mjs` | Prints a new VAPID key pair for web push. Put the values in your environment, never in git |
| `node scripts/generate-icons.mjs` | Regenerates the PWA icons |

### Environment variables

`.env.example` lists the names with placeholder values. Real values go in a local `.env` (git-ignored) or in the Render dashboard.

Required:

| Name | Purpose |
| --- | --- |
| `MONGODB_URI` | MongoDB connection string |
| `JWT_SECRET` | Key used to sign login tokens |
| `ADMIN_EMAIL` | Email of the Admin user created on first start |
| `ADMIN_PASSWORD` | Password of the Admin user created on first start. Set it yourself; it is not documented here |

Optional:

| Name | Purpose |
| --- | --- |
| `PORT` | HTTP port. Render sets it, so leave it unset there. Default 3000 |
| `GEMINI_API_KEY` | Google AI Studio key. Without it the AI features use library and template fallbacks |
| `GEMINI_MODEL` | Real Gemini model name, for example `gemini-2.0-flash`. A wrong name returns HTTP 404 and falls back |
| `AI_DAILY_CAP` | Maximum Gemini calls per UTC day (default 500) |
| `GROQ_API_KEY` | Groq key for the optional detailed commentary. Without it each ball keeps its default line only |
| `GROQ_MODEL` | Groq model name (default `openai/gpt-oss-120b`) |
| `GROQ_DAILY_CAP` | Maximum Groq calls per UTC day (default 900) |
| `DETAIL_BATCH` | Balls per Groq detailed-commentary request (default 20) |
| `GROQ_MODERATION_MODEL` | Groq model for chat moderation (default `openai/gpt-oss-20b`). Without a Groq key, Gemini moderates |
| `MODERATION_DAILY_CAP` | Maximum moderation calls per UTC day (default 1000); after that the local filter decides alone |
| `BALL_INTERVAL_MS` | Milliseconds between simulated balls. Integer 500 to 3000, default 2500. Anything else uses the default and logs a warning |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | Web push keys from `generate-vapid` |
| `VAPID_SUBJECT` | Contact for push services, a `mailto:` address |
| `REDIS_URL` | Turns on the multi-instance mode (see Scaling notes). Unset means single instance, in-process broadcast |
| `WORKERS` | Hub instances started by `npm start` (default 1). More than 1 needs `REDIS_URL` |

## Deploy to Render (free web service)

1. Push the repository to GitHub.
2. In Render, create a Blueprint from the repo. `render.yaml` defines one free web service.
   - Build: `npm ci --include=dev && npm run build`
   - Start: `npm start` (runs `server/src/cluster.js`: `WORKERS` instances when `REDIS_URL` is set, else one)
3. Set the variables marked `sync: false` in `render.yaml` in the Render dashboard. Use `.env.example` as the list of names. Never commit real values.
4. Keep the instance awake by pinging `GET /api/health` from an external uptime service every 5 to 10 minutes.

## Phased delivery

The project was built in 11 phases. Each phase ended with a full test run, a check on the live link, and a commit.

| Phase | Content |
| --- | --- |
| 0 | Skeleton, health route, SPA fallback, Render deploy |
| 1 | Cricket engine: pure `applyBall`, extras, wickets, overs, bowler rules |
| 2 | Mongo models and indexes, seed data, demo simulator, ring buffer, replay, WebSocket hub |
| 3 | Sign-up, login, roles (Fan, Admin), rate limits, simulate route for Admin |
| 4 | Match screen, themes, over tape, scorecard, accessibility basics |
| 5 | Over predictions, scoring and leaderboard |
| 6 | Match chat with moderation and presence |
| 7 | AI: (a) Gemini commentary with validator and fallbacks, (b) chat moderation and the Ask box, (c) match summary |
| 8 | Polish: reduced motion, error and edge states, performance, full Playwright pass |
| 9 | PWA, offline scorecard, web push, voice ask, chart, status page, Redis bridge |
| 10 | This README, secrets scan, final run on the live link |

## How a reconnecting fan receives the missed balls

Every ball has a `seq` number that increases by one. The client remembers the last `seq` it received and connects to `/ws?matchId=<id>&since=<lastSeq>`.

On the server (`server/src/ws/hub.js`):

1. The hub subscribes the socket first. From that moment, live balls for the socket are held in a buffer and not sent.
2. It reads the backlog after `since`. If the in-memory ring buffer (the last 500 balls of the match) covers `since`, the backlog comes from there. Otherwise it is read from MongoDB in pages of 500.
3. It sends the backlog in order, then the buffered live balls, skipping any `seq` at or below the last one already sent. Then the socket switches to live delivery.

Because the hub subscribes before it reads, and skips already-sent `seq` values, a ball produced during the replay is neither lost nor sent twice.

A `since` that is missing, not an integer, negative or above the latest `seq` is treated as "latest", so the client gets only new balls.

The client also protects itself. If a live ball arrives with a gap in `seq`, or the socket has just reconnected, it calls `GET /api/matches/:id/balls?since=<lastSeq>`, merges the result, and only then reports "caught up". It retries with backoff if the fetch fails, and shows the reconnecting state until the gap is closed.

## How the AI is prevented from inventing statistics

The AI never supplies a number or a player the app has not already checked. Several layers apply:

- **Commentary validator** (`server/src/ai/validator.js`). A Gemini line is rejected if it is empty or longer than 120 characters, contains any digit, contains a number word (for example "four", "fifty", "third"), or contains a capitalised name that is not in the squad and not in a short list of common words. A rejected line is replaced by a library line or a template line.
- **Ask uses fixed answer templates.** Gemini does not write answers. It only classifies a question and returns an Intent from a closed list: `CURRENT_SCORE`, `RUN_RATE`, `LAST_WICKET`, `TOP_SCORER`, `PLAYER_RUNS`, `PLAYER_WICKETS`, `BEST_BOWLER`, `BOUNDARY_COUNT`, `EXTRAS_TOTAL`, `LAST_OVER`. The reply is validated with Zod (`server/src/ai/ask/intents.js`). Anything outside the list, or with extra fields, is refused.
- **Player ids come from the squads.** For player intents, the server resolves the player name in the question against the squad lists. An id returned by Gemini is never trusted.
- **The answer is computed from stored balls.** The server runs the query for the Intent on the stored balls and fills a fixed template. The reply includes the evidence (the ball `seq` values), and the client can show the balls behind it.
- **Summaries are validated against stored figures.** A Gemini summary is accepted only if the figures it states match the match data. Otherwise the app publishes a template summary built from the data.
- **Fallback order for commentary:** validated Gemini line, then the pre-built library line, then a template line. `npm run check:library` checks the library with the same validator.
- **Labelling.** The "AI" label is shown only for lines with `source: "gemini"`, which means they passed validation. Library and template lines carry no AI label.
- **Cost and safety limits.** `AI_DAILY_CAP` limits Gemini calls per UTC day. Calls have short timeouts and fall back on any error.

## Scaling notes

### What breaks first at 100,000 concurrent fans

The single Node process doing WebSocket fan-out breaks first. Everything else (Mongo reads for replay, the ring buffer, the simulator) is cheap by comparison. The reasons come from the code:

- Each ball is serialised once (`JSON.stringify` in `hub.broadcast`), which is already the cheapest design. But every fan still needs its own `socket.send`. At one ball every 2.5 seconds, 100,000 fans means about 40,000 sends per second on one JavaScript thread, plus a copy of the 100,000-entry subscriber set on each broadcast.
- Other messages (chat, presence, prediction window, leaderboard, commentary) use the same path, so the real rate is higher than the ball rate.
- `tickPing` runs every 25 seconds and loops over every client in one synchronous pass, sending an application ping and a protocol ping to each. With 100,000 clients that pass alone blocks the event loop for a noticeable time.
- Each socket holds a file descriptor, a kernel send buffer and per-socket JavaScript objects (client state, buffered array, presence entry). At this count the open-file limit and the memory of a free instance are reached before CPU is.
- Serialisation per socket is already done once per message, so there is no per-socket serialisation cost left to remove.

What you would see:

- Delivery lag grows past the 1 second target, and `tests/realtime.mjs` style checks fail.
- Clients show ping timeouts. The hub terminates a socket after 2 missed ping cycles, and clients enter "reconnecting" and reconnect together.
- Slow sockets whose `bufferedAmount` exceeds 1 MiB are terminated, so the count of terminations rises. Each reconnect adds replay work and makes the lag worse.
- `/api/health` responses slow down, because the same event loop serves them. On Render this can trigger restarts.
- Memory climbs toward the instance limit, or accepts fail with `EMFILE` (too many open files).

Mitigation, in order:

1. Keep the serialise-once broadcast. Do not add per-client formatting to the send path.
2. Set `REDIS_URL` and run several instances behind a load balancer. Each instance then fans out to its own sockets only.
3. Move the simulator (or a real score feed) to a dedicated worker instance, so that the web instances only fan out.
4. Move presence counts to Redis, so each instance does not need the global view.
5. Move MongoDB off M0 and add a read replica for replay reads.
6. Spread the ping pass over time (for example in slices) and, if needed, send fewer non-ball messages to inactive tabs.

### Provider quota versus the app cap

`AI_DAILY_CAP` resets at 00:00 UTC, because the app counts per UTC day. The Gemini provider's own free quota day resets at midnight Pacific time. Check your provider limit in Google AI Studio and keep `AI_DAILY_CAP` below it, otherwise Gemini can reject calls while the app still thinks it has budget. The app falls back to the library and templates in that case.

### Running more than one instance

Setting `REDIS_URL` turns on the Redis bridge:

- The simulator persists a ball, then publishes it to one Redis channel. Every instance, including the publisher, receives it and broadcasts to its own sockets, so each client gets each ball once.
- Only one instance runs the simulator. It holds a Redis lock with a 30-second expiry, renewed every 10 seconds. If the holder stops, another instance takes over within 45 seconds and continues from the highest stored `seq`.
- If Redis is lost, instances keep serving their sockets, log an error and retry every 5 seconds. Clients recover missed balls through the `since` replay.
- Sticky sessions are not needed. A reconnecting client can land on any instance, because each instance keeps its own ring buffer (filled from the Redis subscription) and falls back to MongoDB.
- The ring buffer is per instance, not shared.

Follow-up, not built: the match queue exists only inside the simulator instance. Admin simulate actions and prediction submissions go to whichever instance receives them. For a safe multi-instance setup they must be forwarded to the lock holder, or made safe through MongoDB-level atomicity. The unique `(matchId, seq)` index already blocks duplicate balls.

## Known limitations

- A new client that connects with `since=0` replays the whole stored history of the match. This grows with the 7-day TTL and has no cap, and the first connection of a fresh web client (last seen `seq` of 0) takes this path. Only a missing or invalid `since` skips the replay.
- The scorecard shows the current innings only.
- Run-out naming for the non-striker is imperfect: when the non-striker is run out, the batter named for the dismissal may not be the one who was actually out.
- Chat moderation fails open when Gemini is unavailable. Only the local blocklist and rules apply then.
- Rate limiters (login, chat, Ask) are in memory and per process. They reset on restart and are not shared between instances.
- The multi-instance mode has the follow-up gap described above (match queue, admin simulate, predictions).
- Presence counts are per instance.
- Render's free tier sleeps without pings, and a cold start can take a while.

## Security

No secret is committed. `.env` is git-ignored and `.env.example` contains placeholders only. Do not paste real keys, tokens or the admin password into the README, issues or commits.
