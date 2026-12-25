# Krikbuzz Live

A single-process Node.js cricket score simulator and fan app. It uses HTTP, WebSockets, SQLite, and an optional OpenAI-compatible LLM service.

## Run locally

Requirements: Node.js 22.13 or newer.

```sh
npm ci
npm test
npm start
```

Open `http://localhost:3000`. The simulator emits a ball every two seconds. By default SQLite writes to `krikbuzz.db`; set `DB_PATH=:memory:` for an ephemeral local run.

For local environment variables, copy `.env.example` to `.env`, fill in only the values you need, and start with `node --env-file=.env server.js`. Do not commit `.env`. Railway variables are configured in the Railway dashboard; `npm start` is used there.

## Configuration

Configure these as environment variables in the host (Railway, for example); never put API keys, passwords, or production secrets in source control.

| Variable | Purpose |
| --- | --- |
| `PORT` | HTTP/WebSocket listen port; defaults to `3000`. |
| `DB_PATH` | SQLite file path; defaults to `krikbuzz.db`. Use a persistent Railway volume for deployed data. |
| `JWT_SECRET` | Stable signing secret for one-day login tokens. If omitted, a random secret is created at startup, invalidating existing tokens on restart. |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | Create the initial admin account when both are set. The password must be 6-100 characters. |
| `LLM_URL` | Full OpenAI-compatible chat-completions endpoint. |
| `LLM_KEY` | LLM provider API key. |
| `LLM_MODEL` | Model name expected by that endpoint. |

LLM requests time out after four seconds. Generated AI commentary and LLM-assisted moderation require a working provider configuration. Without `LLM_KEY`, commentary jobs remain stored and do not drain, moderation uses local rules only, Ask falls back to strict question patterns, and innings summaries use deterministic descriptions. Keep the provider key outside the repository.

## API and live updates

Public read endpoints:

* `GET /api/health`
* `GET /api/matches`
* `GET /api/matches/demo/balls?since=<seq>`
* `GET /api/matches/demo/leaderboard`
* `GET /api/matches/demo/summaries`

Account endpoints:

* `POST /api/auth/signup` and `POST /api/auth/login` return a one-day bearer token.
* `GET /api/auth/me` validates the bearer token and returns the current user.

Authenticated match actions:

* `POST /api/matches/demo/predictions`
* `POST /api/matches/demo/chat`
* `POST /api/matches/demo/ask`
* `POST /api/matches/demo/simulate` (admins only)

The browser connects to `/ws?matchId=demo&since=<seq>`. It receives stored balls after that sequence, then a state message. New balls, chat, delayed commentary, and saved innings summaries are sent as WebSocket events. Reconnect replay uses SQLite sequence numbers; the UI also drops duplicate balls.

## Current limits

* Signup and login share an in-memory per-IP limit of 100 requests per minute. Chat and Ask each allow 5 requests per user per 10 seconds. These limits reset on restart and are not shared across instances.
* Passwords must be 6-100 characters; display names are limited to 40 characters. Chat messages are 1-300 characters and Ask questions are 1-200 characters.
* HTTP request bodies are limited to 4,096 JavaScript string code units. WebSocket payloads are limited to 1 KiB. A socket is terminated when its buffered output exceeds 1 MB.
* A client receives up to 30 recent chat entries at connection. The browser displays up to 60 balls in its feed.
* Commentary waits up to 4 seconds to batch balls (maximum 8 per request). Failed jobs stay queued; a SQLite-backed shared cooldown pauses all new commentary requests, retries start at one second, double to a 256-second cap, and honor a longer `Retry-After`. The queue is on SQLite, so use persistent storage. If no LLM key is configured, the commentary worker waits and the queue does not drain.
* Chat's local fallback checks known English/Hindi terms, obfuscations, and selected threats/hate phrases; it is not comprehensive or context-aware. If the LLM is missing or unavailable, messages not caught by those rules are allowed. An LLM can improve moderation only when configured and available.
* Summary jobs are stored in SQLite and retry local processing failures with exponential backoff capped at 300 seconds. LLM failure normally produces deterministic descriptions instead of blocking the summary.
* Ask supports a fixed set of current-match questions. Code computes all answer numbers from stored balls; an LLM may choose an intent but cannot calculate the result. It can still choose the wrong supported intent.
* Voice input depends on browser speech-recognition support and microphone permission. Typing remains available.

## Deploy and scale

Deploy one instance on a host that supports WebSockets and attach persistent storage for `DB_PATH`. The simulator, SQLite access, rate limits, job workers, and socket fan-out all run in one Node process. This design is not horizontally scalable: multiple instances would have separate in-memory state and limits. Redis pub/sub, shared rate limiting, and a shared database are not implemented.

## Tests and load check

`npm test` runs Node's built-in test runner, including API/auth/role, scoring, prediction, moderation, chat-limit, Ask, and WebSocket replay checks.

`node load.js http://localhost:3000` opens 50 WebSocket clients for 20 seconds and reports connections, complete ball deliveries (excluding the final potentially in-flight ball), and delivery spread. Only run this against deployments you own or are authorized to test. This is a small smoke check, not a capacity benchmark.

## Manual test accounts

No shared test credentials are committed. `npm test` creates temporary accounts with generated passwords in an in-memory database. To manually test a fan account, use **Sign up** in the app. Admin-only simulation requires setting `ADMIN_EMAIL` and `ADMIN_PASSWORD` in a private local or Railway environment before startup. Do not put test or production passwords in this repository.

## Feature status

| Feature | Status |
| --- | --- |
| Simulated live score, ball feed, chat, predictions, and leaderboard | Implemented |
| WebSocket replay and reconnect | Implemented and tested |
| AI commentary | Requires a valid LLM configuration; jobs persist and back off on failures |
| Chat moderation | Local rules always run; LLM moderation is optional. The local rules are not comprehensive |
| Ask the match | Fixed supported intents; answer numbers are computed from stored balls |
| Innings summaries | Stored with three code-computed highlights; AI descriptions fall back to deterministic text |
| Voice input | Uses browser SpeechRecognition when supported and permission is granted; typing remains available |
| Multi-instance / Redis | Not implemented |
| Manual screen-reader verification | Not completed |

## AI usage log

* **Coding assistance:** AI assistants helped write and revise application code, tests, and documentation. The project owner provided requirements and stepwise feedback.
* **Runtime LLM features (optional):** the configured provider receives ball data for commentary, chat text for moderation, questions for intent classification, and computed highlight facts for summary descriptions.
* **Grounding:** scoring and displayed numeric answers/highlights are computed by application code. The LLM does not calculate those numbers.
* **Fallbacks:** when the LLM is unavailable, local chat rules and deterministic summary descriptions remain available; commentary jobs stay queued until the provider is available.

Review the implementation and test it before relying on it in production.
