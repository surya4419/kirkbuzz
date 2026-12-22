# Requirements Document

## Introduction

Krikbuzz Live is a real-time cricket match centre. One Node.js service serves the React build, the `/api` REST endpoints and the `/ws` WebSocket on a single HTTP server. The service runs on one Render free instance, kept awake by an external ping of `/api/health`.

An always-running demo match (id `demo`) is driven by a simulator that bowls one ball every 2.5 seconds in looping cycles. Fans follow the ball stream, predict the next over's runs, chat, and ask questions about the match. AI commentary and "Ask the match" use Gemini with deterministic fallbacks, so the live feed never depends on an external service.

Stack: MongoDB Atlas M0, Express, React (Vite, Tailwind, React Router), Node.js JavaScript ES modules, native `ws`, Zod, Mongoose, bcryptjs, JWT, Gemini API, Vitest, Supertest, Playwright.

Mandatory scope is M1-M7. Good-to-have scope is G1-G2. Bonus scope is wicket push notifications, an offline PWA scorecard and voice ask.

Assumptions:
- No free hits, super overs or DLS are modelled.
- All team and player data is fictional.
- Test IDs A1-A7, E1-E10, F1-F2, R1-R7, P1-P8, C1-C7, I1-I10, U1-U5 and `tests/realtime.mjs` are acceptance tests for the criteria below.
- The G1 requirement (Redis pub/sub across two instances) is a later-phase item.
- Delivery is phased (Phases 0-10). Each phase has a plan approved by the user before code, and is committed and pushed after testing on the live link.
- Chat messages expire after 24 hours; failed-login limit is 5 per 15 minutes per IP and email; the AI daily count resets at 00:00 UTC (the provider's own quota day resets at midnight Pacific, so check your limit); the maximum commentary line length is 120 characters; Ask questions are limited to 300 characters.

## Glossary

- **Krikbuzz_Server**: The single Node.js process that serves the React build, the REST API and the WebSocket endpoint.
- **REST_API**: The Express routes under `/api`.
- **WS_Gateway**: The WebSocket server at `/ws`, built on the `ws` library.
- **Simulator**: The component that generates the demo match deliveries at `BALL_INTERVAL_MS` intervals.
- **Cricket_Engine**: The pure function module exposing `applyBall(state, outcome)` that returns `{state, ball}`.
- **Match_Queue**: The per-match serial queue through which the Simulator, prediction locking and admin simulation all run.
- **Ball_Store**: The `balls` MongoDB collection plus the in-memory ring buffer of the last 500 balls per match.
- **Ring_Buffer**: The in-memory store of the last 500 balls of a match.
- **Seq**: The integer sequence number of a ball. Seq increases by one per delivery and never resets.
- **Cycle**: One full run of the demo match. The demo match loops through cycles.
- **Delivery**: One ball bowled, legal or illegal.
- **Legal_Ball**: A delivery that is not a wide or a no-ball.
- **Auth_Service**: The signup, login, JWT and role middleware components.
- **Guest**: A visitor with no token.
- **Fan**: An authenticated user with role `fan`.
- **Admin**: An authenticated user with role `admin`.
- **Prediction_Service**: The component that accepts, locks and scores over predictions.
- **Prediction_Window**: The period during which predictions for the next over are open.
- **Bucket**: A run range for an over: `0-5`, `6-10` or `11+`.
- **Leaderboard_Service**: The component that ranks users by prediction points.
- **Chat_Service**: The component that handles chat messages.
- **Moderation_Filter**: The local normalised blocklist (English, Hindi/Hinglish, Telugu) plus the Gemini abuse check.
- **Commentary_Service**: The component that selects, generates and validates ball commentary.
- **Commentary_Library**: The pre-seeded JSON commentary lines keyed `batterId:bowlerId:outcome`.
- **Commentary_Validator**: The component that rejects commentary lines containing digits, number words, foreign names or lines that are too long.
- **Gemini_Client**: The wrapper around the Gemini API, with timeouts and the daily budget.
- **AI_Budget**: The daily count of Gemini calls stored in `aiUsage`, capped by `AI_DAILY_CAP`.
- **Ask_Service**: The "Ask the match" component.
- **Intent**: A member of the fixed list of question types the Ask_Service can answer.
- **Evidence_List**: The list of ball Seq values that support an answer.
- **Web_Client**: The React mobile-first PWA.
- **Match_Store_Client**: The client-side state holding `lastSeq` and received balls.
- **Over_Tape**: The signature UI element showing the balls of the current over as chips.
- **Presence_Tracker**: The component that tracks connected viewers and exposes `someoneWatching()`.
- **Push_Service**: The component that sends web push notifications using VAPID keys.
- **Service_Worker**: The PWA service worker.
- **Config**: The environment variables `MONGODB_URI`, `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `GEMINI_API_KEY`, `GEMINI_MODEL`, `AI_DAILY_CAP` (default 500), `COMMENTARY_BATCH` (default 6), `BALL_INTERVAL_MS` (default 2500), VAPID keys and `REDIS_URL`.
- **Error_Envelope**: The JSON error body `{error:{code,message}}`.

## Requirements

### Requirement 1: Single-service hosting and health

**User Story:** As an operator, I want one Node service to host the whole app, so that deployment fits one free Render instance.

#### Acceptance Criteria

1. WHEN the Krikbuzz_Server starts successfully, THE Krikbuzz_Server SHALL serve the React build, the REST_API and the WS_Gateway from one HTTP server listening on a single port read from the Config.
2. WHEN a client sends GET `/api/health`, THE REST_API SHALL respond within 500 milliseconds with status 200 and a JSON body that reports the service status as "ok".
3. WHEN a client sends a GET request for a path that does not begin with `/api` and does not match a static file in the React build, THE Krikbuzz_Server SHALL respond with status 200 and the content of the React `index.html`.
4. THE Krikbuzz_Server SHALL read all secrets and settings from Config environment variables and SHALL NOT contain secret values in committed source files.
5. THE Krikbuzz_Server SHALL be accompanied by a committed `.env.example` file that lists the name of every Config variable and contains no secret value.
6. IF a required Config variable is missing or empty at startup, THEN THE Krikbuzz_Server SHALL write a log entry naming each missing variable, SHALL NOT start listening on any port, and SHALL exit with a non-zero exit code within 5 seconds.
7. WHEN a client sends GET `/api/health`, THE REST_API SHALL respond without sending any request to the AI provider, including while the AI provider is unreachable.
8. IF a client sends a GET request to a path beginning with `/api` that matches no REST_API route, THEN THE REST_API SHALL respond with a 404 status and a JSON error body, and SHALL NOT return the React `index.html`.

### Requirement 2: Cricket engine rules

**User Story:** As a fan, I want accurate scoring, so that the scorecard matches real cricket.

#### Acceptance Criteria

1. THE Cricket_Engine SHALL expose `applyBall(state, outcome)` as a pure function that returns `{state, ball}` for a valid outcome, and does not mutate its inputs. Two calls with identical inputs SHALL return deeply equal results.
2. WHEN a wide or a no-ball is applied, THE Cricket_Engine SHALL add 1 extra run plus any runs scored off the delivery to the team total, record these runs as extras, and leave the Legal_Ball count unchanged.
3. WHEN a bye is applied, THE Cricket_Engine SHALL add the bye runs (1 to 6) to the team total as extras, not add them to the batter's runs, and increment the Legal_Ball count by 1.
4. WHEN a wicket is applied, THE Cricket_Engine SHALL increment the team's wicket count by 1, record the dismissal type, and mark the dismissed batter as out.
5. WHEN a run out is applied, THE Cricket_Engine SHALL increment the team's wicket count by 1 and SHALL NOT credit the wicket to the bowler's wicket tally.
6. THE Cricket_Engine SHALL display overs as `floor(legalBalls/6).(legalBalls%6)`, for example `3.4` for 22 Legal_Balls.
7. WHEN legalBalls is greater than 0, THE Cricket_Engine SHALL compute run rate as `runs*6/legalBalls` rounded to 2 decimal places. WHEN legalBalls is 0, THE Cricket_Engine SHALL display a run rate of `0.00`.
8. WHEN a delivery yields an odd number of runs (1, 3, or 5) that are run by the batters, THE Cricket_Engine SHALL swap striker and non-striker.
9. WHEN the sixth Legal_Ball of an over is applied, THE Cricket_Engine SHALL swap striker and non-striker, in addition to any swap under criterion 8 for that delivery, and select the next bowler.
10. IF a bowler has bowled 4 overs (24 Legal_Balls), THEN THE Cricket_Engine SHALL exclude that bowler from selection for the remainder of the innings.
11. THE Cricket_Engine SHALL NOT select the bowler of the previous over as the bowler of the next over.
12. WHEN 10 wickets have fallen, 20 overs (120 Legal_Balls) are complete, or the chasing team's total exceeds the target, THE Cricket_Engine SHALL set the innings status to ended and reject further outcomes for that innings.
13. FOR ALL valid states and outcomes, THE Cricket_Engine SHALL keep the sum of all batter runs plus extras equal to the team total after each applied ball.
14. IF an outcome is invalid for the current state (including an outcome applied after the innings has ended, a run value outside 0 to 6, or an unknown outcome type), THEN THE Cricket_Engine SHALL return an error indicating the reason and SHALL return the input state unchanged.
15. IF no eligible bowler remains when the next bowler must be selected, THEN THE Cricket_Engine SHALL return an error indicating that no bowler is available and SHALL return the input state unchanged.

### Requirement 3: Demo match simulator

**User Story:** As a visitor, I want a live match at any time, so that I can always see the product working.

#### Acceptance Criteria

1. WHEN the Krikbuzz_Server starts, THE Simulator SHALL begin the demo match with id `demo` within 5 seconds of server start.
2. THE Simulator SHALL bowl one delivery every `BALL_INTERVAL_MS` milliseconds, defaulting to 2500 when `BALL_INTERVAL_MS` is unset, and SHALL accept integer values from 500 to 3000.
3. IF `BALL_INTERVAL_MS` is set to a non-integer value or a value outside 500 to 3000, THEN THE Simulator SHALL use the default of 2500 milliseconds and report a configuration warning at startup.
4. THE Simulator SHALL draw each delivery outcome with these weights: dot 33%, single 34%, two 8%, three 1%, four 11%, six 5%, wicket 4.5%, extras 3.5%, so that the weights total 100%.
5. WHEN the demo match completes both innings, THE Simulator SHALL start a new Cycle within 5 seconds, and SHALL continue starting new Cycles without a limit on the number of Cycles.
6. THE Simulator SHALL increase Seq by exactly one per delivery and SHALL NOT reset Seq between Cycles.
7. WHEN the Krikbuzz_Server restarts, THE Simulator SHALL resume from `max(seq)+1` read from the Ball_Store.
8. IF the Ball_Store contains no balls for the demo match at restart, THEN THE Simulator SHALL start with Seq 1.
9. IF the Ball_Store cannot be read at restart, THEN THE Simulator SHALL NOT bowl any delivery, SHALL report an error, and SHALL retry the read every 5 seconds until it succeeds.
10. THE Simulator SHALL keep the gap between consecutive broadcast balls at 3 seconds or less, including across Cycle boundaries.
11. THE Simulator SHALL run every delivery through the Match_Queue.
12. THE Simulator SHALL use fictional teams Hyderabad Falcons (players f1-f11) and Coastal Chargers (players c1-c11), with the Falcons batting first and bowlers rotating 4 overs each.
13. WHEN the Admin calls POST `/api/matches/:id/simulate` with a valid simulation action, THE Simulator SHALL apply the requested simulation action through the Match_Queue and return a success response.
14. IF the Admin calls POST `/api/matches/:id/simulate` with an unknown match id or an unsupported simulation action, THEN THE Simulator SHALL reject the request with an error response indicating the cause and leave match state and Seq unchanged.

### Requirement 4: Match data model and persistence

**User Story:** As an operator, I want a defined data model, so that data stays consistent and bounded.

#### Acceptance Criteria

1. THE Krikbuzz_Server SHALL store data in exactly the collections `users`, `matches`, `players`, `balls`, `predictions`, `chats`, `commentary`, `aiUsage` and `pushSubs`.
2. THE Krikbuzz_Server SHALL define a TTL index on `balls` that expires each document 7 days (604,800 seconds) after its creation timestamp.
3. THE Krikbuzz_Server SHALL define a TTL index on `chats` that expires each document 24 hours (86,400 seconds) after its creation timestamp.
4. THE Krikbuzz_Server SHALL define a unique index on `(matchId, seq)` in `balls`.
5. THE Krikbuzz_Server SHALL define a unique index on `users.email`.
6. THE Krikbuzz_Server SHALL define a unique index on `(userId, matchId, innings, over)` in `predictions`.
7. WHEN the Krikbuzz_Server starts and every one of the collections listed in criterion 1 is empty or absent, THE Krikbuzz_Server SHALL seed one fictional match, its two teams, 11 players per team, and one Admin user whose email is `ADMIN_EMAIL` and whose password is `ADMIN_PASSWORD`.
8. WHEN the Krikbuzz_Server starts, THE Krikbuzz_Server SHALL create all indexes defined in criteria 2 to 6 before it accepts requests, and creating an index that already exists SHALL leave the existing index and its data unchanged.
9. IF a write violates a unique index defined in criteria 4 to 6, THEN THE Krikbuzz_Server SHALL reject the write with an error indicating a duplicate key and SHALL leave the existing document unchanged.
10. IF `ADMIN_EMAIL` or `ADMIN_PASSWORD` is unset or empty during seeding, or index creation fails at startup, THEN THE Krikbuzz_Server SHALL abort startup with an error indicating the cause and SHALL NOT accept requests.

### Requirement 5: REST contract and errors

**User Story:** As an API consumer, I want a stable contract, so that organiser tests and clients keep working.

#### Acceptance Criteria

1. THE REST_API SHALL expose GET `/api/health`, POST `/api/auth/signup`, POST `/api/auth/login`, GET `/api/matches`, GET `/api/matches/:id`, GET `/api/matches/:id/balls?since=N`, POST predictions, GET leaderboard, GET and POST chat, POST ask and POST simulate.
2. THE REST_API SHALL keep contract route names, field names and message types unchanged across all phases.
3. IF an error occurs while handling a request, THEN THE REST_API SHALL respond with the Error_Envelope, a status code from criterion 4, and an error code from criterion 4.
4. THE REST_API SHALL use these error codes and statuses: VALIDATION 400, UNAUTHORIZED 401, FORBIDDEN 403, NOT_FOUND 404, EMAIL_TAKEN 409, LOCKED 409, DUPLICATE 409, ABUSE 422, RATE_LIMITED 429.
5. IF a request body fails Zod validation, THEN THE REST_API SHALL respond with status 400, code VALIDATION, and an Error_Envelope identifying each failing field, and SHALL leave server state unchanged.
6. WHEN GET `/api/matches/:id/balls?since=N` is called with N as an integer from 0 to 2,147,483,647, THE REST_API SHALL return all balls with Seq greater than N in ascending Seq order, and an empty list if no ball has Seq greater than N.
7. IF GET `/api/matches/:id` references an unknown match, THEN THE REST_API SHALL respond with status 404 and code NOT_FOUND.
8. IF an unexpected server error occurs, THEN THE REST_API SHALL respond with status 500 and an Error_Envelope that excludes stack traces, and SHALL leave previously persisted data unchanged.
9. IF the `since` query parameter of GET `/api/matches/:id/balls` is present and is not an integer from 0 to 2,147,483,647, THEN THE REST_API SHALL respond with status 400 and code VALIDATION.
10. IF GET `/api/matches/:id/balls` references an unknown match, THEN THE REST_API SHALL respond with status 404 and code NOT_FOUND.

### Requirement 6: Authentication and roles

**User Story:** As a fan, I want an account, so that I can predict, chat and ask.

#### Acceptance Criteria

1. WHEN a signup is submitted with an email of 3 to 254 characters in valid email format and a password of 8 to 72 characters, THE Auth_Service SHALL create a user with role `fan`, hash the password with bcryptjs, and respond with `{token,user}`.
2. IF the signup email already exists (compared case-insensitively), THEN THE Auth_Service SHALL respond with 409 and code EMAIL_TAKEN and SHALL NOT create or modify any user record.
3. IF a signup is submitted with a missing or malformed email, or a password outside 8 to 72 characters, THEN THE Auth_Service SHALL respond with 400 and code VALIDATION identifying the invalid fields, and SHALL NOT create a user.
4. WHEN valid credentials are submitted to login, THE Auth_Service SHALL respond with `{token,user}`.
5. IF login credentials are wrong or the email is not registered, THEN THE Auth_Service SHALL respond with 401 and code UNAUTHORIZED using the same response body and message for both cases, so the response does not reveal which field was wrong.
6. THE Auth_Service SHALL issue JWTs that expire 7 days (604,800 seconds) after issue.
7. THE Auth_Service SHALL derive the user role only from the stored user record and ignore any role in the request body.
8. THE Auth_Service SHALL apply `requireAuth` before `requireRole('admin')` on admin routes.
9. IF a request to a protected route has a missing, malformed, tampered, or expired token, THEN THE Auth_Service SHALL respond with 401 and code UNAUTHORIZED.
10. IF a Fan calls an admin route with a valid token, THEN THE Auth_Service SHALL respond with 403 and code FORBIDDEN.
11. IF failed login attempts from one client IP address and email combination exceed 5 within a 15-minute window, THEN THE Auth_Service SHALL respond with 429 and code RATE_LIMITED to further login attempts for that combination until the window expires, and SHALL NOT count successful logins toward the limit.
12. THE REST_API SHALL never return password hashes in any response.
13. WHERE the user is a Guest, THE Web_Client SHALL allow viewing matches, scorecards and balls without signing in.

### Requirement 7: WebSocket ball stream

**User Story:** As a fan, I want each ball pushed instantly, so that I see the match live.

#### Acceptance Criteria

1. WHEN a client connects to `/ws?matchId=demo&since=N` for a known match, THE WS_Gateway SHALL accept the connection and begin streaming messages for that match within 1 second of the connection being established.
2. WHEN a ball is broadcast, THE WS_Gateway SHALL send a ball message containing the fields `type`, `seq`, `matchId`, `cycle`, `innings`, `over`, `ball`, `delivery`, `legal`, `batter`, `nonStriker`, `bowler`, `runs`, `extras`, `extraType`, `totalRuns`, `wicket`, `dismissal`, `score{runs,wickets,overs,runRate,target}`, `commentary`, `commentarySource` and `timestamp`.
3. THE WS_Gateway SHALL support the message types `ball`, `commentary`, `chat`, `prediction_window`, `leaderboard`, `presence` and `ping`.
4. WHEN a ball is produced, THE WS_Gateway SHALL persist the ball to the Ball_Store before broadcasting it.
5. IF persisting a ball to the Ball_Store fails, THEN THE WS_Gateway SHALL NOT broadcast that ball to any client and SHALL report the failure to the ball producer.
6. WHEN a message is broadcast, THE WS_Gateway SHALL serialise the message exactly once and send the same serialised string to all connected clients of that match.
7. WHILE a client is connected, THE WS_Gateway SHALL send a ping message to that client every 25 seconds, with a tolerance of ±1 second.
8. IF a client's `bufferedAmount` exceeds 1 MB (1,048,576 bytes), THEN THE WS_Gateway SHALL close that connection and continue broadcasting to all other clients without interruption.
9. THE WS_Gateway SHALL accept connections without a per-IP connection cap.
10. WHILE 50 clients are connected, THE WS_Gateway SHALL deliver each broadcast ball to every connected client within 1 second of the broadcast.
11. WHEN a client connects with a valid `since=N`, THE WS_Gateway SHALL subscribe the client first and buffer live balls, then obtain the backlog of balls with Seq greater than N from the Ring_Buffer, or from the Ball_Store when the Ring_Buffer does not cover Seq N+1.
12. WHEN the backlog is obtained, THE WS_Gateway SHALL send the backlog in ascending Seq order, then flush the buffered live balls while skipping any Seq already sent.
13. IF obtaining the backlog fails, THEN THE WS_Gateway SHALL close the connection with an internal-error close code, so that the client can reconnect with its last received Seq.
14. FOR ALL connections with any `since` value, THE WS_Gateway SHALL deliver a gapless, duplicate-free, strictly ascending Seq sequence for the connection's lifetime.
15. IF `since` is missing, is not a non-negative integer, or is greater than the latest Seq, THEN THE WS_Gateway SHALL treat `since` as the latest Seq and send no backlog.
16. IF `matchId` is missing or references an unknown match, THEN THE WS_Gateway SHALL close the connection with close code 1008 (policy violation) and send no ball messages.
17. THE Ring_Buffer SHALL hold the last 500 balls of each match and SHALL discard the oldest ball when a 501st ball is added.

### Requirement 8: WebSocket client resilience

**User Story:** As a fan on a poor network, I want missed balls recovered automatically, so that my feed never has gaps.

#### Acceptance Criteria

1. THE Match_Store_Client SHALL track `lastSeq` as the highest Seq received for the current match, with an initial value of 0 when no ball has been received.
2. WHEN the connection opens, THE Web_Client SHALL connect with `since=lastSeq`.
3. IF a received ball has Seq greater than `lastSeq + 1`, THEN THE Web_Client SHALL fetch the missing balls from GET `/api/matches/:id/balls?since=lastSeq` and merge them with the received ball in ascending Seq order, so that the store contains each Seq from `lastSeq + 1` through the received Seq exactly once.
4. IF the gap fetch in criterion 3 fails or returns a response that leaves a Seq gap, THEN THE Web_Client SHALL show the reconnecting state, retry the fetch using the backoff in criterion 6 for at most 5 attempts, and keep the already-stored balls and `lastSeq` unchanged until the fetch succeeds.
5. IF a received ball has Seq less than or equal to `lastSeq`, THEN THE Match_Store_Client SHALL discard the ball, leaving the stored balls and `lastSeq` unchanged.
6. WHEN the connection closes unexpectedly, THE Web_Client SHALL attempt to reconnect with exponential backoff starting at 0.5 seconds, doubling after each failed attempt, capped at 10 seconds, with random jitter of up to ±20% of each delay, and SHALL reset the delay to 0.5 seconds after a successful connection.
7. WHEN the browser fires `online`, or fires `visibilitychange` with the page becoming visible, and the connection is down, THE Web_Client SHALL start a reconnection attempt within 100 milliseconds, bypassing any pending backoff delay.
8. WHILE the connection is down, THE Web_Client SHALL show a reconnecting state, and SHALL show it within 1 second of detecting the disconnect.
9. WHEN reconnection completes and all balls with Seq greater than the previous `lastSeq` have been merged into the store, THE Web_Client SHALL replace the reconnecting state with a caught-up state.
10. WHEN a Web_Client tab becomes visible or hidden, THE Web_Client SHALL send a visibility message to the WS_Gateway indicating the new visibility state within 1 second.
11. THE Presence_Tracker SHALL expose `someoneWatching()` returning true only while at least one connected client has reported a visible state, and false when no clients are connected or all connected clients have reported hidden.

### Requirement 9: Over predictions

**User Story:** As a fan, I want to predict the next over's runs, so that I can compete for points.

#### Acceptance Criteria

1. WHEN a Fan submits a prediction for the next over of a live match, THE Prediction_Service SHALL accept the prediction if its Bucket is exactly one of `0-5`, `6-10` or `11+`, and SHALL return a confirmation to the Fan indicating the accepted Bucket and over number.
2. IF a Fan submits a prediction with a Bucket that is not one of `0-5`, `6-10` or `11+`, THEN THE Prediction_Service SHALL respond with 400 and code VALIDATION and store no prediction.
3. WHEN the first delivery of an over is processed through the Match_Queue, THE Prediction_Service SHALL lock predictions for that over based on the engine state, and SHALL reject every submission for that over processed after the lock.
4. IF a prediction is submitted for a current, locked, past or far-future over, THEN THE Prediction_Service SHALL respond with 409 and code LOCKED, and SHALL leave any existing predictions unchanged.
5. IF a Fan submits a second prediction for an over for which that Fan already has a prediction, THEN THE Prediction_Service SHALL respond with 409 and code DUPLICATE, and SHALL retain the first prediction unchanged.
6. IF a Guest submits a prediction, THEN THE Prediction_Service SHALL respond with 401 and code UNAUTHORIZED, and SHALL store no prediction.
7. WHEN an over completes, THE Prediction_Service SHALL count the runs of the over as the sum of runs plus extras of all deliveries in the over, and SHALL score each prediction for that over as follows: 10 points when the Bucket contains the over's runs, 3 points when the Bucket is adjacent to the Bucket containing the over's runs (`0-5` and `6-10` are adjacent, `6-10` and `11+` are adjacent, `0-5` and `11+` are not adjacent), and 0 points otherwise.
8. WHEN the scoring step runs more than once for the same over, THE Prediction_Service SHALL award points for each prediction at most once, so that each Fan's total points after the repeated run equal the total after the first run.
9. WHEN a new Prediction_Window opens, THE WS_Gateway SHALL broadcast a `prediction_window` message to all connected clients subscribed to the match, and the message SHALL identify the over number that the window covers.

### Requirement 10: Leaderboard

**User Story:** As a fan, I want to see rankings, so that I can compare with others.

#### Acceptance Criteria

1. WHEN a leaderboard request without a scope is received, THE Leaderboard_Service SHALL return users ordered by all-time points in descending order, with each entry containing rank, user identifier, display name, and points, limited to a maximum of 100 entries.
2. WHERE the `this match` scope is requested with a valid match identifier, THE Leaderboard_Service SHALL return users ordered by points earned in that match only in descending order, limited to a maximum of 100 entries, and SHALL exclude users with 0 points in that match.
3. WHEN two users have equal points, THE Leaderboard_Service SHALL assign them the same rank and order them by earliest account creation time, then by ascending user identifier, so that the order is identical on every request while the points are unchanged.
4. WHEN scoring changes any user's points, THE WS_Gateway SHALL broadcast a `leaderboard` message to all connected clients within 2 seconds of the change.
5. IF the `this match` scope is requested with a match identifier that does not exist or is missing, THEN THE Leaderboard_Service SHALL respond with 404 and code NOT_FOUND and SHALL return no leaderboard entries.
6. IF no users have points in the requested scope, THEN THE Leaderboard_Service SHALL return an empty leaderboard and indicate success.

### Requirement 11: Realtime chat

**User Story:** As a fan, I want to chat during the match, so that I can share the moment.

#### Acceptance Criteria

1. WHEN an authenticated Fan posts a message of 1 to 200 characters that passes moderation, THE Chat_Service SHALL store the message and broadcast a `chat` message to all clients connected to that match within 1 second of receipt.
2. IF a message is empty, contains only whitespace, or is longer than 200 characters, THEN THE Chat_Service SHALL respond with 400 and code VALIDATION, and SHALL NOT store or broadcast the message.
3. IF a user posts a 6th message within a rolling 10-second window, THEN THE Chat_Service SHALL respond with 429, code RATE_LIMITED and a `Retry-After` header giving the whole seconds remaining until the user can post again, and SHALL NOT store or broadcast the message.
4. IF a Guest posts a message, THEN THE Chat_Service SHALL respond with 401 and code UNAUTHORIZED, and SHALL NOT store or broadcast the message.
5. WHEN a message is submitted for moderation, THE Moderation_Filter SHALL normalise the text by converting to lower case, removing accents, collapsing runs of 3 or more identical characters to 2, and mapping common character substitutions (for example `@` to `a`, `0` to `o`, `$` to `s`, `1` to `i`) before matching against the blocklist.
6. THE Moderation_Filter SHALL maintain blocklist terms for English, Hindi/Hinglish (Latin-script and Devanagari) and Telugu (Telugu script and Latin transliteration).
7. IF the normalised message matches a blocklist term, THEN THE Chat_Service SHALL respond with 422 and code ABUSE, and SHALL NOT store or broadcast the message or call Gemini_Client.
8. WHEN a message does not match the local blocklist, THE Moderation_Filter SHALL ask Gemini_Client for an abuse check with a 1.5 second timeout.
9. WHEN Gemini_Client returns an abuse result for a normalised text, THE Moderation_Filter SHALL cache that result keyed by the normalised text and reuse it for identical normalised text without calling Gemini_Client again.
10. IF Gemini_Client judges the message abusive, THEN THE Chat_Service SHALL respond with 422 and code ABUSE, and SHALL NOT store or broadcast the message.
11. IF Gemini_Client times out after 1.5 seconds or returns an error, THEN THE Moderation_Filter SHALL use the local blocklist result alone, SHALL NOT cache the failed result, and the Chat_Service SHALL accept the message.
12. THE Web_Client SHALL render chat messages as plain text, with no HTML interpretation, so that markup characters in a message are displayed literally.
13. WHEN a client calls GET chat for a match, THE Chat_Service SHALL return the most recent 50 messages of that match in ascending order of creation time.

### Requirement 12: AI commentary

**User Story:** As a fan, I want lively commentary on every ball, so that the feed feels human.

#### Acceptance Criteria

1. WHEN a ball is created, THE Commentary_Service SHALL select one commentary line from the Commentary_Library using the key `batterId:bowlerId:outcome` and attach it to the ball, with `commentarySource` set to `library`.
2. IF no Commentary_Library line exists for the key, THEN THE Commentary_Service SHALL generate one line from the dynamic templates, attach it to the ball, and set `commentarySource` to `template`.
3. WHILE the Presence_Tracker reports `someoneWatching()` as true, THE Commentary_Service SHALL request one Gemini commentary batch after every `COMMENTARY_BATCH` balls, where `COMMENTARY_BATCH` is a positive integer from 1 to 50.
4. WHILE `someoneWatching()` is false, THE Commentary_Service SHALL make 0 Gemini commentary calls.
5. THE Commentary_Validator SHALL reject any line that contains a digit (0-9), a number word (for example "one", "two", "twenty", "hundred"), a player name that is not in the squads of the current match, or more than the configured maximum length, where the maximum length is a positive integer number of characters (default 120).
6. IF a Gemini line fails validation, THEN THE Commentary_Service SHALL discard that line, use the library line or, if none exists, the template line for that ball, and set `commentarySource` accordingly. Lines from the same batch that pass validation SHALL remain usable.
7. IF a Gemini request fails, times out after 5 seconds, or returns an unparseable response, THEN THE Commentary_Service SHALL use library or template lines for the affected balls and SHALL NOT retry that batch.
8. WHEN a ball is created, THE Simulator SHALL broadcast the ball within 200 ms and SHALL NOT wait for any Gemini response.
9. WHEN a ball message is broadcast, THE Simulator SHALL set `commentarySource` to exactly one of `library`, `gemini` or `template`, and SHALL set it to `gemini` only if the attached line came from a Gemini response that passed validation.
10. WHEN the AI_Budget count reaches `AI_DAILY_CAP`, THE Gemini_Client SHALL make 0 Gemini calls until the next day starts (00:00 UTC), and THE Commentary_Service SHALL use library and template lines during that period.
11. WHEN a Gemini call completes, whether it succeeds or fails, THE Gemini_Client SHALL increment the current day's count in `aiUsage` by exactly 1.

### Requirement 13: Ask the match

**User Story:** As a fan, I want to ask questions about the match, so that I get answers grounded in real data.

#### Acceptance Criteria

1. WHEN a Fan posts a question of 1 to 300 characters, THE Ask_Service SHALL normalise the question, check the answer cache first, then the rule matcher, and call Gemini_Client for Intent classification only if the cache has no entry and the rule matcher finds no Intent.
2. IF a posted question is empty, contains only whitespace, or is longer than 300 characters, THEN THE Ask_Service SHALL respond with 400 and code VALIDATION indicating the allowed length, without querying the cache, the rule matcher, Gemini_Client, or MongoDB.
3. WHEN an Intent is determined, THE Ask_Service SHALL validate the Intent and its parameters with Zod before running any query.
4. IF Zod validation of the Intent or its parameters fails, THEN THE Ask_Service SHALL run no MongoDB query and SHALL respond with the refusal answer defined in criterion 7.
5. WHEN an Intent passes validation, THE Ask_Service SHALL run a MongoDB query for that Intent and fill a fixed answer template with the query results.
6. WHEN an answer is produced, THE Ask_Service SHALL respond with `{answer, grounded, evidence}` where `evidence` is the list of ball Seq values used, with 0 to 50 entries in ascending Seq order and no duplicates.
7. IF the question matches no supported Intent, THEN THE Ask_Service SHALL respond with a refusal answer that lists every supported Intent by name, with `grounded` false and an empty Evidence_List.
8. IF the question asks for predictions of future results or for data outside the match, THEN THE Ask_Service SHALL respond with a refusal answer stating that only data from the current match is supported, with `grounded` false and an empty Evidence_List.
9. THE Ask_Service SHALL exclude all Gemini-generated text from the answer, so that the answer contains only fixed template text and MongoDB query results.
10. IF a user asks a 6th question within a rolling 60-second window, THEN THE Ask_Service SHALL respond with HTTP 429 and code RATE_LIMITED, and SHALL NOT count the rejected request toward the answer cache or the Gemini call budget.
11. IF a Guest asks a question, THEN THE Ask_Service SHALL respond with HTTP 401 and code UNAUTHORIZED, without running the cache check, the rule matcher, Gemini_Client, or MongoDB queries.
12. IF Gemini_Client fails, times out after 5 seconds, or the AI_Budget is exhausted, THEN THE Ask_Service SHALL answer using the rule matcher alone, and if the rule matcher finds no Intent, SHALL respond with the refusal answer defined in criterion 7.
13. WHEN the same normalised question is repeated for the same match state, THE Ask_Service SHALL return the cached answer without a Gemini call, and the cached answer SHALL be identical to the original answer.
14. IF no ball has been bowled yet when a question is asked, THEN THE Ask_Service SHALL respond with an answer stating that there is no match data yet, with `grounded` false.

### Requirement 14: Innings summary (G2)

**User Story:** As a fan, I want an innings summary, so that I can catch up on what happened.

#### Acceptance Criteria

1. WHEN an innings ends, THE Commentary_Service SHALL produce a summary containing exactly 3 highlights within 5 seconds of the innings end event.
2. THE Commentary_Service SHALL populate every numeric figure in the summary (including runs, wickets, overs, and individual player scores) from stored match data for that innings.
3. WHEN a summary is generated, THE Commentary_Service SHALL compare each numeric figure in the summary against the stored match data and mark the summary as failing validation if any figure differs.
4. IF a generated summary fails validation, THEN THE Commentary_Service SHALL replace it with a template summary built only from stored match data, containing exactly 3 highlights, and SHALL deliver the template summary within 2 seconds of the validation failure.
5. IF stored match data for the innings is missing or unreadable, THEN THE Commentary_Service SHALL NOT publish a summary for that innings and SHALL return an error indication that the summary is unavailable, leaving previously stored match data unchanged.
6. WHILE `someoneWatching()` is false, THE Commentary_Service SHALL build the summary from the template without calling Gemini.

### Requirement 15: Web client screens and navigation

**User Story:** As a fan on a phone, I want a clear mobile interface, so that I can follow the match easily.

#### Acceptance Criteria

1. THE Web_Client SHALL provide seven screens: match list, match centre, sign in, sign up, profile, admin and 404.
2. WHILE the match centre is displayed, THE Web_Client SHALL keep the score block fixed at the top of the viewport, visible at all vertical scroll positions of the tab content.
3. WHILE the match centre is displayed and the current over has at least one delivery, THE Web_Client SHALL show the Over_Tape with exactly one text chip per delivery of the current over, in delivery order.
4. THE Web_Client SHALL provide five tabs in the match centre, in this order: Live, Scorecard, Predict, Chat and Ask, and SHALL display exactly one tab's content at a time.
5. THE Web_Client SHALL support a light theme and a dark theme, with all colours supplied through design tokens, and SHALL render headings and numerals in Barlow Condensed and body text in Figtree.
6. IF the user is not signed in as an Admin, THEN THE Web_Client SHALL omit the admin screen link from all navigation.
7. IF an unknown route is opened, THEN THE Web_Client SHALL show the 404 screen with a control that navigates to the match list.
8. IF an Admin-only route is opened by a user who is not an Admin, THEN THE Web_Client SHALL show the blocked state and SHALL NOT show admin content.
9. THE Web_Client SHALL show eight states, each visually and textually distinct from the others: loading, empty, error, reconnecting, caught-up, locked, rate-limited and blocked.
10. WHILE the user has scrolled up more than 80 px from the newest ball in the Live tab, THE Web_Client SHALL NOT auto-scroll when new balls arrive and SHALL show a "N new balls" control, where N is the count of balls that arrived since the user scrolled up.
11. WHEN the user activates the "N new balls" control, THE Web_Client SHALL scroll to the newest ball within 500 ms and SHALL hide the control.
12. WHEN the user opens a ball's proof view ("See the balls"), THE Web_Client SHALL show exactly the balls listed in the answer's Evidence_List, in the Evidence_List order.
13. WHEN a visitor returns to a match centre after being away for 60 seconds or more and at least one ball was missed, THE Web_Client SHALL show a "Catch me up" banner stating the number of balls missed and the current score.

### Requirement 16: Accessibility

**User Story:** As a user with accessibility needs, I want the app to be usable with assistive technology, so that I can follow the match.

#### Acceptance Criteria

1. THE Web_Client SHALL provide landmark regions for header, navigation, main content and footer on every page, and a skip link as the first focusable element on every page.
2. WHEN the user activates the skip link, THE Web_Client SHALL move keyboard focus to the main content region.
3. WHILE focus is on a tab in a tab list, THE Web_Client SHALL move focus to the next tab on Right Arrow and to the previous tab on Left Arrow, wrap from the last tab to the first and from the first to the last, and move focus to the first tab on Home and to the last tab on End.
4. WHEN a wicket, a boundary (four or six) or an over end occurs in the match being viewed, THE Web_Client SHALL announce it through an `aria-live` region within 1 second of the event being displayed, and SHALL NOT announce other balls.
5. WHEN multiple announceable events occur within the same 1-second window, THE Web_Client SHALL announce them in the order they occurred, without discarding any.
6. THE Web_Client SHALL show each ball chip with a visible text label for its outcome (for example "W", "4", "6", "0", "1", "Wd", "Nb") and an `aria-label` such as "Over 6.2, four runs", so that the outcome is identifiable without colour.
7. THE Web_Client SHALL meet a minimum contrast ratio of 4.5:1 for text under 18 pt (or under 14 pt bold) and 3:1 for larger text, in both the light theme and the dark theme.
8. THE Web_Client SHALL give every interactive control a touch target of at least 44 by 44 CSS pixels.
9. WHERE the user's system or browser setting prefers reduced motion, THE Web_Client SHALL disable all animations and transitions, and SHALL update content without motion.

### Requirement 17: PWA, offline and push (bonus)

**User Story:** As a fan, I want to install the app, see the last scorecard offline and get wicket alerts, so that I stay informed.

#### Acceptance Criteria

1. WHEN a user opens the Web_Client in a browser that supports installation, THE Web_Client SHALL provide a web app manifest and register a Service_Worker so that the browser offers the install option.
2. WHEN the Web_Client loads successfully, THE Service_Worker SHALL cache the app shell and the most recently received scorecard for each match the Fan has viewed, up to 10 matches, discarding the least recently viewed first.
3. WHILE the device is offline, THE Service_Worker SHALL serve the cached app shell and the last cached scorecard, and THE Web_Client SHALL display an indicator that the data is offline together with the time the scorecard was last updated.
4. IF the device is offline and no scorecard is cached for the requested match, THEN THE Web_Client SHALL display the app shell with a message indicating that no offline scorecard is available.
5. WHERE a Fan enables notifications and the browser grants permission, THE Push_Service SHALL store the push subscription in `pushSubs` within 2 seconds, replacing any existing entry with the same endpoint.
6. IF the Fan denies notification permission or the subscription fails to store, THEN THE Web_Client SHALL display a message indicating that notifications are not enabled and SHALL NOT create an entry in `pushSubs`.
7. WHEN a wicket falls, THE Push_Service SHALL send a web push notification signed with the VAPID keys to every stored subscription within 5 seconds of the wicket being recorded.
8. IF a push endpoint reports the subscription as expired, THEN THE Push_Service SHALL delete that subscription from `pushSubs` and SHALL continue sending to the remaining subscriptions.
9. WHERE the browser supports the Web Speech API, THE Web_Client SHALL offer voice input on the Ask tab.
10. IF voice input fails or microphone permission is denied, THEN THE Web_Client SHALL display an error message indicating the cause and keep the text input available with its existing content unchanged.
11. WHERE graph views are enabled, THE Web_Client SHALL show a run progression chart plotting cumulative runs against over number, built from stored balls for the selected innings.
12. WHEN the Fan opens the status page, THE Web_Client SHALL display the connection state (connected, reconnecting or disconnected) and the last Seq received, and SHALL update both values within 1 second of a change.

### Requirement 18: Horizontal scaling (G1)

**User Story:** As an operator, I want a path to multiple instances, so that the system can grow.

#### Acceptance Criteria

1. WHERE `REDIS_URL` is set, WHEN the Simulator produces a ball event, THE WS_Gateway SHALL publish the event to a single Redis channel shared by all instances.
2. WHERE `REDIS_URL` is set, WHEN a ball event arrives on the subscribed Redis channel, THE WS_Gateway SHALL broadcast the event to every WebSocket client connected to that instance within 500 ms of receipt, and each client SHALL receive the event exactly once.
3. WHERE `REDIS_URL` is set, THE Simulator SHALL run on exactly one instance at any time, determined by acquiring a Redis lock with a 30-second expiry that the holder renews every 10 seconds.
4. WHERE `REDIS_URL` is set, IF the instance holding the Simulator lock stops renewing it, THEN THE Krikbuzz_Server on another instance SHALL acquire the lock and start the Simulator within 45 seconds of the last renewal, and the new Simulator SHALL continue from the last published ball without skipping or repeating a ball.
5. WHERE `REDIS_URL` is set, IF the Redis connection is lost or cannot be established, THEN THE Krikbuzz_Server SHALL log an error, keep serving its connected WebSocket clients, retry the connection every 5 seconds, and resume publishing and subscribing once the connection is restored.
6. WHERE `REDIS_URL` is not set, THE Krikbuzz_Server SHALL run as a single instance, run the Simulator locally, and broadcast ball events to local WebSocket clients in-process without connecting to Redis.
7. THE README SHALL include a section that names the first component expected to fail at 100,000 concurrent fans, gives the reason, and lists the ordered scaling steps to address it, including enabling `REDIS_URL` and adding instances.

### Requirement 19: Testing and verification

**User Story:** As a maintainer, I want automated tests, so that behaviour is proven and not weakened.

#### Acceptance Criteria

1. THE test suite SHALL include Vitest tests for the Cricket_Engine in which each of test IDs E1-E10 is implemented by at least 1 test case, and each test ID appears in the name of its test case.
2. THE test suite SHALL include Supertest tests for the REST_API, auth and roles in which each of test IDs A1-A7, R1-R7 and F1-F2 is implemented by at least 1 test case, and each test ID appears in the name of its test case.
3. THE test suite SHALL include tests for predictions, chat and AI in which each of test IDs P1-P8, C1-C7 and I1-I10 is implemented by at least 1 test case, and each test ID appears in the name of its test case.
4. THE test suite SHALL include Playwright tests for the Web_Client in which each of test IDs U1-U5 is implemented by at least 1 test case, and each test ID appears in the name of its test case.
5. WHEN `tests/realtime.mjs` is run, THE test suite SHALL connect 50 concurrent clients, broadcast a sequence of balls, and exit with code 0 only if every one of the 50 clients receives every ball within 1000 milliseconds of the ball being published, and the sequence numbers each client receives are consecutive with no gaps and no duplicates.
6. IF any client in `tests/realtime.mjs` receives a ball later than 1000 milliseconds after publication, misses a ball, or receives a duplicate, THEN THE test suite SHALL exit with a non-zero code and print the client identifier and the offending ball sequence number.
7. THE test suite SHALL include a property test that, for any generated `since` value from 0 to the latest sequence number plus 10 and over at least 100 generated cases, the replayed sequence has consecutive sequence numbers starting at `since` + 1 with no gaps and no duplicates.
8. WHEN a phase is completed, THE maintainers SHALL run the full test suite and include the unedited console output, showing the counts of passed and failed tests, in the commit record before the phase is committed.
9. IF any test fails in the full test run for a phase, THEN THE maintainers SHALL NOT commit the phase until the run shows 0 failed tests.
10. WHEN fixing a failing test, THE maintainers SHALL keep every existing assertion, test case, and test ID in place, and SHALL NOT delete, skip, or loosen them, and SHALL change only the code under test unless the test itself is demonstrably incorrect.

### Requirement 20: Delivery process and documentation

**User Story:** As the project owner, I want a controlled phased delivery, so that I can approve each step and meet the deadline.

#### Acceptance Criteria

1. THE project SHALL be delivered in 11 sequentially numbered phases, Phase 0 to Phase 10, in this order: Phase 0 skeleton and deploy, Phase 1 engine, Phase 2 models/simulator/replay/WS, Phase 3 auth, Phase 4 match screen, Phase 5 predictions, Phase 6 chat, Phase 7 AI (steps a, b and c), Phase 8 polish, Phase 9 PWA/push/extras, Phase 10 README and final check.
2. WHEN a phase begins, THE developer SHALL present a written plan for that phase and SHALL NOT write code for that phase until the user has given explicit approval of the plan.
3. IF the user has not approved the plan for a phase, THEN THE developer SHALL make no code changes for that phase and SHALL continue to wait for approval.
4. IF a library not listed in the stack is needed, THEN THE developer SHALL ask the user and SHALL NOT add the library until the user has approved it.
5. WHEN the user has tested a phase on the live link, THE developer SHALL commit the phase's changes and push them to the public GitHub repository.
6. THE README SHALL list assumptions, limits and scaling notes, and SHALL NOT contain the admin password or any other secret value.
7. THE README SHALL contain a section explaining how a reconnecting fan receives the balls missed while disconnected.
8. THE README SHALL contain a section explaining how the AI is prevented from inventing statistics.
9. THE README SHALL contain a section naming the component that breaks first at 100,000 concurrent fans, the observable failure, and the mitigation.
10. THE repository SHALL contain no secrets (passwords, API keys, tokens, private keys) in any committed file or in its commit history, and SHALL contain `.env.example` as the only committed environment file, with placeholder values only.
11. THE live link SHALL be reachable and serve the application continuously from the submission time until 23:59 IST on 31 January 2027.
12. THE GitHub repository SHALL be created after 21 December 2026 and SHALL be submitted no later than 11:59 PM IST on Sunday 27 December 2026.
