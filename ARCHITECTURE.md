# Architecture

```text
Browser
  | HTTP API + /ws
  v
server.js (one Node process)
  |- cricket.js  pure simulation, scoring, prediction, and innings-stat helpers
  |- ai.js       optional LLM requests, local moderation fallback, grounded answers
  |- node:sqlite users, balls, overs, predictions, chat,
                  commentary_jobs, commentary_state, summary_jobs, innings_summaries
```

Node.js 22.13+ supplies `node:sqlite`; `ws` is the only external runtime dependency. HTTP and WebSocket traffic share the same server. When run directly, the process emits a simulated ball every two seconds.

## SQLite data model

| Table | Key fields and purpose |
| --- | --- |
| `users` | `id` primary key; unique `email`; `name`, scrypt `pass` hash, and `role` (`fan` or `admin`). |
| `balls` | `seq` primary key; `game`, `innings`, `over_no`, `total`, JSON `data`, nullable `commentary`. The sequence supports replay. |
| `overs` | Composite primary key `(game, innings, over_no)`; completed-over `runs` used for prediction scoring. |
| `predictions` | `(uid, game, innings, over_no)` unique constraint; stores the user's `bucket`. |
| `chat` | `id` primary key; `uid`, display `name`, `text`, and timestamp `ts`. |
| `commentary_jobs` | Ball `seq` primary key with per-job `attempts` and `next_attempt`; failed work remains queued. |
| `commentary_state` | Singleton row (`id=1`) with shared retry `attempts` and `next_attempt`, preventing fresh jobs from bypassing LLM backoff. |
| `summary_jobs` | Composite primary key `(game, innings)` with retry state for unfinished summaries. |
| `innings_summaries` | Composite primary key `(game, innings)`; serialized summary `data` and `created_at`. |

## Ball and commentary flow

1. `cricket.nextBall` produces the next ball and updated score.
2. `server.tick` starts a SQLite transaction, inserts the ball and its commentary job, queues an innings summary if the ball ends the innings, updates completed-over totals, and commits.
3. After commit, the server updates in-memory `last` and broadcasts the ball. AI work never blocks this broadcast.
4. The worker allows a 4-second collection window (up to 8 balls per request). Success stores each line and sends a separate `commentary` WebSocket event. A failed or invalid batch stays queued; a SQLite-backed global cooldown prevents new balls from bypassing backoff. Delay starts at one second, doubles to a 256-second cap, and honors a longer provider `Retry-After`. Provider requests time out after four seconds.

Commentary requests use only the stored ball's players, runs, extra, and wicket flag; the generated line is rejected if it contains digits or exceeds the length limit. A missing LLM configuration leaves the durable jobs queued rather than generating AI text. Set a valid provider configuration to drain the queue.

## Innings summaries

An innings end inserts a durable `(game, innings)` summary job in the same transaction as the final ball. The background worker reads that innings' stored ball records and `cricket.inningsHighlights` computes the final score, leading batter, leading wicket-taker, and highest-scoring over. The model may provide short descriptions for exactly those three highlights; the application supplies all displayed names and numeric values. Invalid descriptions or an unavailable model use deterministic descriptions. Local summary-processing failures retry with exponential backoff capped at 300 seconds. The completed summary is stored in `innings_summaries`, exposed by `GET /api/matches/demo/summaries`, and broadcast as an `innings_summary` event.

## HTTP contract

| Method and path | Access | Purpose |
| --- | --- | --- |
| `GET /api/health` | Public | Health status. |
| `GET /api/matches` | Public | Demo match and current score/state. |
| `GET /api/matches/demo/balls?since=<seq>` | Public | Stored balls after a sequence. |
| `GET /api/matches/demo/leaderboard` | Public | Points from completed overs. |
| `GET /api/matches/demo/summaries` | Public | Stored innings summaries. |
| `POST /api/auth/signup` | Public, rate-limited | Create a fan account and receive a token. |
| `POST /api/auth/login` | Public, rate-limited | Verify credentials and receive a token. |
| `GET /api/auth/me` | Bearer token | Validate token and return account details. |
| `POST /api/matches/demo/predictions` | Bearer token | Predict the next unstarted over. |
| `POST /api/matches/demo/chat` | Bearer token | Moderate, save, and broadcast chat. |
| `POST /api/matches/demo/ask` | Bearer token | Answer a supported current-match question. |
| `POST /api/matches/demo/simulate` | Admin bearer token | Emit one ball. |

Tokens are HMAC-signed and expire after one day. The browser stores a token in local storage and revalidates it through `/api/auth/me` after page load. Without a configured `JWT_SECRET`, the server creates a random startup secret, so stored tokens will not survive a server restart.

## WebSocket and replay

Clients connect to `/ws?matchId=demo&since=<last-seq>`. The server validates the match ID, synchronously sends all newer stored balls and a state message, then adds the socket to the broadcast set. There is no `await` between replay and subscription, avoiding a live-ball gap. Ball sequence numbers let clients discard duplicates after reconnect. The server terminates a client whose buffered output exceeds 1 MB.

Messages include ball records, a state snapshot with recent chat, chat entries, delayed commentary, and saved innings summaries. WebSocket connections are public for the demo match; match IDs are not credentials.

## Authentication, moderation, and limits

Passwords are salted and hashed with `scrypt`. Accounts have `fan` or `admin` roles; an initial admin is inserted if `ADMIN_EMAIL` and `ADMIN_PASSWORD` are configured. Predictions are unique per user/game/innings/over; points are calculated from completed-over totals.

Rate limits are in-memory: 100 signup/login requests per IP per minute, 5 chat messages per user per 10 seconds, and 5 Ask requests per user per 10 seconds. They reset at process restart and are not shared across instances. Additional caps are 4,096 JavaScript string code units per HTTP request body, 1 KiB per WebSocket payload, 100 characters per password, 40 per display name, 300 per chat message, and 200 per Ask question. Each WebSocket receives at most 30 recent chat entries; the browser retains at most 60 ball rows.

Local moderation checks known English/Hindi terms, common obfuscations, and selected threat/hate phrases before attempting an LLM check. This fallback is not context-aware or exhaustive. If the LLM is missing, times out, or fails, messages not caught by local rules are allowed. The LLM response is treated as untrusted; only a response beginning with `BLOCK` blocks a message.

Ask's model selects from a fixed intent list. The code queries stored ball records and computes all numeric answers. Rule-based classification is the fallback when the LLM is unavailable. Unsupported questions are refused; supported intent selection may still be wrong.

## UI and voice

The browser UI consumes HTTP and WebSocket data, reports connectivity/errors, provides empty/loading messages, and uses text-only DOM insertion for user/model content. Voice input uses browser SpeechRecognition when present and permission is granted; typed questions always remain available.

## Deployment and trade-offs

Use one WebSocket-capable Node instance and persistent storage for `DB_PATH`. SQLite calls, timers, simulator, background workers, socket fan-out, and in-memory rate limits belong to this process. This is a demo-scale single-instance architecture, not a distributed deployment. Redis pub/sub, cross-process simulation coordination, shared rate limits, and database replication are not implemented. The 50-client `load.js` utility is a short smoke test, not a capacity benchmark; remote use requires authorization.

AI assistants wrote application code and documentation for this project. Human review and production testing remain necessary.
