# Krikbuzz Live: Architecture

Krikbuzz Live is a live cricket match centre. One simulated match ("demo", Hyderabad Falcons vs Coastal Chargers) is played ball by ball, 24/7, and streamed to every fan over WebSockets. Fans predict overs, chat, and ask questions answered from the stored balls. The stack is MongoDB, Express, React and Node, with native `ws`, Redis, Gemini and Groq.

Live: https://krikbuzz-live-t38c.onrender.com

---

## 1. System diagram

```mermaid
flowchart TB
    subgraph Client["Browser: React PWA (mobile-first)"]
        UI["Screens and tabs<br/>Live, Scorecard, Predict, Chat, Summary<br/>Ask the match assistant"]
        Store["matchStore<br/>(dedupe by seq, gap detection)"]
        WSC["WebSocket client<br/>(backoff, since= replay)"]
        SW["Service worker<br/>(app shell + last 10 scorecards)"]
        Static["Fixed data<br/>Finished and Upcoming matches"]
    end

    subgraph Render["One Render web service: node server/src/cluster.js (WORKERS=2)"]
        subgraph W0["Worker w0: holds the simulator lock"]
            API0["Express: React build + /api"]
            HUB0["WebSocket hub + ring buffer (500 balls)"]
            SIM["Simulator → engine → save → publish"]
            HOOKS["afterBall hooks:<br/>prediction scoring, summaries,<br/>wicket push, Groq commentary"]
        end
        subgraph W1["Worker w1: standby"]
            API1["Express: React build + /api"]
            HUB1["WebSocket hub + ring buffer"]
            FWD["Forwards predictions and<br/>admin actions to w0"]
        end
    end

    Redis[("Redis Cloud<br/>pub/sub, simulator lock,<br/>rate limits, presence, RPC")]
    Mongo[("MongoDB Atlas<br/>users, balls, predictions,<br/>chats, commentary, aiUsage, ...")]
    Gemini["Gemini gemini-3.1-flash-lite<br/>Ask intents, innings summaries"]
    Groq["Groq<br/>gpt-oss-120b: fresh commentary<br/>gpt-oss-20b: chat moderation"]
    Push["Web Push services<br/>(VAPID)"]

    UI --> Store
    WSC --> Store
    UI -- "HTTPS /api" --> API0 & API1
    WSC -- "WSS /ws?matchId=demo&since=N" --> HUB0 & HUB1
    SW -. caches .- UI
    Static -. bundled .- UI

    SIM --> Mongo
    SIM -- publish ball --> Redis
    Redis -- every message --> HUB0 & HUB1
    FWD -- RPC --> Redis
    API0 & API1 --> Mongo
    API0 & API1 -- limits --> Redis
    HOOKS --> Gemini & Groq & Push
    API0 & API1 -- "Ask, moderation" --> Gemini & Groq
```

The same picture as plain text:

```
  Browser (React PWA)
     |  HTTPS /api                 |  WSS /ws?matchId=demo&since=N
     v                             v
+------------------------------------------------------------------+
|  ONE Render web service: node server/src/cluster.js              |
|   worker w0 (simulator lock)             worker w1 (standby)     |
|   Express + /api, WS hub, ring buffer    Express + /api, WS hub  |
|   Simulator -> engine -> save -> publish forwards predict and    |
|   AI hooks (Groq, summaries, push)       simulate to w0          |
+------------------|----------------------------------|------------+
                   +-------------> Redis <-----------+
                   |   pub/sub, lock, limits, presence, RPC
          MongoDB Atlas (users, balls, predictions, chat, ...)
       Gemini (Ask, summaries)   Groq (commentary, moderation)
```

### Components

| Part | Where | Job |
| --- | --- | --- |
| Cricket engine | `server/src/engine/` | Pure `applyBall(state, outcome) → {ok, state, ball}`. No I/O, never mutates its input. |
| Simulator | `server/src/sim/simulator.js` | A tick every 2,500 ms: sample an outcome, apply it, attach commentary, save, broadcast. Admin actions start, pause, step, wicket and reset run through the same per-match queue. |
| Scorecard | `server/src/sim/scorecard.js` | Rebuilds batting, bowling, extras and fall of wickets by replaying stored balls through the engine, so it can never disagree with the live score. |
| WebSocket hub | `server/src/ws/hub.js`, `ringBuffer.js` | Subscribe first, replay from `since`, then go live without gaps or duplicates. Serialises each message once. |
| Redis bridge | `server/src/ws/redisBridge.js` | Ball and chat pub/sub, the simulator lock, presence, and RPC from the standby to the lock holder. |
| Services | `server/src/services/` | Auth, predictions, scoring, leaderboard, chat, Ask, push. |
| AI | `server/src/ai/` | Commentary library and validator, Groq detail commentary, moderation, Ask intents, summaries, daily budgets. |
| Web app | `web/src/` | React screens, tabs, WebSocket client, store, service worker (`web/public/sw.js`). |
| Fixed matches | `web/src/data/`, `scripts/generate-static-matches.mjs` | 6 finished and 5 upcoming matches, played once through the same engine (seeded) and shipped with the frontend. |

---

## 2. Key flows

### One ball, end to end

```mermaid
sequenceDiagram
    participant T as Simulator tick (w0)
    participant E as Engine
    participant M as MongoDB
    participant R as Redis
    participant H as Hubs (w0, w1)
    participant F as Fans
    participant A as afterBall hooks

    T->>E: applyBall(state, sampled outcome)
    E-->>T: new state + ball
    T->>T: attach library commentary line
    T->>M: insert ball (unique matchId + seq)
    T->>R: publish ball
    R-->>H: ball (each instance)
    H->>F: one JSON string, sent to every socket
    T-)A: score predictions, summary, push, Groq batch (not awaited)
```

The ball is saved **before** it is broadcast, so any ball a fan has seen can be replayed later. AI work and scoring run after the broadcast and never delay the next ball.

### Reconnect without missing a ball

1. The client remembers the last `seq` and reconnects to `/ws?matchId=demo&since=<lastSeq>`.
2. The hub subscribes the socket first and buffers live balls for it.
3. It reads the backlog after `since` from the ring buffer (last 500 balls) or from MongoDB in pages of 500.
4. It sends the backlog, flushes the buffer skipping any `seq` already sent, and switches to live, with no `await` between the last two steps.
5. On the client, a ball with `seq > lastSeq + 1` triggers `GET /api/matches/:id/balls?since=<lastSeq>` before it reports "caught up".

A fresh page starts from the current cycle (`cycleStartSeq`), and `/status` starts from `lastSeq`, so neither replays days of history.

### Prediction

While over N−1 is bowled, over N is open. The first delivery of over N locks it. The check and the insert run inside the simulator's per-match queue on the lock holder, and a unique index allows one prediction per fan per over. A request that reaches the standby is forwarded over Redis. Scoring runs after the sixth legal ball with one `updateMany` filtered on `points: null`, so it is safe to run twice.

### Chat

Signed in → 1 to 200 characters → rate limit (5 per 10 s, shared in Redis) → local multilingual filter → Groq moderation (1.5 s timeout, cached, daily cap) → store and broadcast. Blocked messages get 422 and are never stored.

### Ask the match

Gemini only classifies the question into one intent from a closed list and may return a player name. The name is matched against the squads, the server runs the query over the stored balls and fills a fixed sentence, and the answer lists its evidence `seq` values. The model never supplies a number.

---

## 3. Data model

```mermaid
erDiagram
    USERS ||--o{ PREDICTIONS : makes
    USERS ||--o{ CHATS : posts
    USERS ||--o{ PUSHSUBS : subscribes
    MATCHES ||--o{ BALLS : has
    MATCHES ||--o{ PREDICTIONS : for
    MATCHES ||--o{ CHATS : in
    PLAYERS ||--o{ BALLS : "bats or bowls"

    USERS {
        ObjectId _id
        string email "unique, lowercase"
        string name
        string passwordHash "bcrypt"
        string role "fan | admin"
        date createdAt
    }
    MATCHES {
        string _id "demo"
        string teamA
        string teamB
        string status
        int currentCycle
        int lastSeq
    }
    PLAYERS {
        string _id "f1..f11, c1..c11"
        string team
        string name
        string kind "batter | bowler | wicketkeeper"
        int order
    }
    BALLS {
        string matchId
        int seq "unique with matchId"
        int cycle
        int innings
        int over "1-based"
        int ball
        bool legal
        string batterId
        string bowlerId
        int runs
        int extras
        string extraType
        int totalRuns
        bool wicket
        object dismissal
        object score
        string commentary
        string commentarySource "ai | template"
        string aiCommentary
        date createdAt "TTL 7 days"
    }
    PREDICTIONS {
        ObjectId userId
        string matchId
        int cycle
        int innings
        int over
        string bucket "0-5 | 6-10 | 11+"
        int points "null until scored"
        int actualRuns
        bool void
    }
    CHATS {
        string matchId
        ObjectId userId
        string name
        string text
        date createdAt "TTL 24 h"
    }
    COMMENTARY {
        string key "batterId:bowlerId:outcome, unique"
        array lines
    }
    AIUSAGE {
        string _id "YYYY-MM-DD, groq:..., groq-mod:..."
        int count
    }
    PUSHSUBS {
        string endpoint "unique"
        object keys
        ObjectId userId
    }
```

| Collection | Key indexes | Notes |
| --- | --- | --- |
| `users` | `email` unique | Passwords hashed with bcrypt; JWT (HS256) for sessions. |
| `matches` | | One document, `demo`. `lastSeq` and `currentCycle` move with the simulator. |
| `players` | | The 22 fictional players, seeded on boot. |
| `balls` | `(matchId, seq)` unique; `createdAt` TTL 7 days | The source of truth. Scorecards, Ask answers, summaries and replay are all computed from it. |
| `predictions` | `(userId, matchId, cycle, innings, over)` unique | The index settles two simultaneous requests: one 201, one 409. |
| `chats` | `createdAt` TTL 24 h | The latest 50 are served. |
| `commentary` | `key` unique | The AI commentary library: 1,759 keys, 5,213 lines. |
| `aiUsage` | | Per-day AI call counts, so a restart does not reset the caps. |
| `pushSubs` | `endpoint` unique | Removed when the push service returns 404 or 410. |

Rules the data model relies on:

- `seq` rises by one per delivery and never resets, across cycles and restarts. On boot the simulator reads the highest `seq`, replays the current cycle to rebuild the exact state, and continues from `max(seq) + 1`.
- The match loops in "cycles" (two innings each). The "this match" leaderboard is the current cycle; all-time covers every cycle.
- Leaderboard points are summed from scored predictions; there is no running counter that could drift.
- Innings summaries are not stored. They are built from the balls when an innings ends and kept in each instance's memory.

**Not in the database.** Redis holds only short-lived shared state (pub/sub channels, the simulator lock, rate-limit windows, presence), prefixed with the MongoDB database name. The Finished and Upcoming matches are fixed JSON in `web/src/data/`; `GET /api/matches` returns only the live match.

---

## 4. Trade-offs

| Decision | Chosen | Rejected | Why |
| --- | --- | --- | --- |
| Realtime transport | Native `ws` | Socket.IO | The contract is a plain `/ws?matchId=&since=` socket; Socket.IO's own protocol would not match it. |
| Missed balls | Permanent `seq`, save before broadcast, replay from `since` (ring buffer, then MongoDB) | Fire-and-forget broadcast | A fan who drops never misses or duplicates a ball. Costs one database write before each send. |
| Scaling on a free plan | 2 Node `cluster` workers in one Render service, plus Redis Cloud free | Two Render services, paid scaling, Docker | Shows real multi-instance behaviour (shared pub/sub, lock failover, shared limits) at no cost. Both workers share one machine, so this protects against a process crash, not a machine failure. |
| One simulator | Redis lock (`SET NX PX`, 10 s, renewed every 3 s) | Run it everywhere | Two simulators would write conflicting balls. A standby takes over in about 10 s with no gap in `seq`. |
| Prediction lock | Decided on the lock holder, inside the simulator's queue | Client clock or any instance | A late request can't slip in after the first delivery of the over. Standby requests take one extra Redis round trip. |
| Scorecard | Replay stored balls through the engine | Store running totals | It can never disagree with the live score. Costs CPU per request, bounded by one cycle. |
| Instant commentary | AI library generated once with Gemini (58 requests), validated and committed | A model call per ball; Groq qwen | Every ball gets an AI line instantly and for free. Groq's free plan allows 100 requests a day per model, and qwen got cricket wrong. Lines repeat over long sessions. |
| Fresh commentary | Groq in batches of 20 balls, only while someone watches, capped at 95 a day | Per-ball calls; a Gemini look-ahead batcher (removed) | Fits the free quota. The richer line arrives after its batch. |
| Ask | The model picks an intent; code computes the answer | The model writes the answer | The model can't invent a statistic. Questions outside the intent list get a polite refusal. |
| Moderation | Local filter, then Groq `gpt-oss-20b` with a 1.5 s timeout, Gemini as fallback | Gemini first | Gemini took 0.67 to 4.3 s, too slow for the timeout; Groq measured 0.28 to 0.47 s. |
| Data contract | Edit the routes and shapes in place to match the brief | An adapter layer | One shape everywhere; no translation code to keep in sync. |
| Finished and Upcoming matches | Fixed JSON in the frontend, generated with the real engine | New API routes and collections | `GET /api/matches` stays exactly as the contract says, and the pages load with no server work. The data never changes over time. |
| Database | MongoDB Atlas M0 with unique and TTL indexes | Application-level checks | Indexes enforce the rules (one ball per `seq`, one prediction per over, unique email) even under races. M0 limits size and throughput, hence the TTLs. |

### Known limits of this design

- At very large scale, WebSocket fan-out on one JavaScript thread breaks first: at one ball every 2.5 s, 100,000 fans means 40,000 sends a second (calculated, not measured; the largest test was 50 clients). The path out is more hub instances behind Redis, a separate simulator worker, and a CDN for REST reads.
- Render's proxy reuses a few long-lived connections, so HTTP requests mostly reach one worker; WebSockets are spread across both.
- Redis Cloud free has no TLS or persistence. Nothing is lost when Redis restarts, because MongoDB holds every ball and limits fall back to memory.
- Render's free service can restart at any time, and AI features stop for the day when the free quotas run out (the app falls back to the library, templates and the local filter).
