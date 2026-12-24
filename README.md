# Krikbuzz Live

## Run
    npm install && npm test && npm start     # Node 22.13+, http://localhost:3000

Environment: `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `DB_PATH`, `PORT`, and for AI `LLM_URL` (full chat-completions URL), `LLM_KEY`, `LLM_MODEL`.
Without an LLM key: template commentary, word-list moderation, strict-pattern Q&A.

Deploy as ONE instance on a host that supports WebSockets, with a persistent disk for `DB_PATH`.

## Walkthrough notes
**Missed balls:** every ball is stored with `seq`. The client reconnects with its last `seq`; the server replays newer rows and subscribes the socket in the same synchronous block, so there is no gap. The client drops duplicates.

**Invented stats:** the LLM only picks a query from a fixed list; code computes every number. Commentary containing digits is replaced by a template. Limits: the model can pick the wrong query, and commentary wording is not fact-checked beyond that.

**At 100,000 fans:** first the single Node process (fan-out, sockets, memory, egress); also reconnect storms replaying from SQLite on the same thread. Next steps: several WebSocket nodes fed by Redis pub/sub, one separate simulator, Postgres, a recent-ball cache, jittered reconnects, and Redis-backed rate limits.

## Not done
Redis scaling (G1), innings summary (G2), bonus features. Moderation falls back to the word list if the LLM is down. A token is held in memory only, so reload logs you out.
