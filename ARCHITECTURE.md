# Architecture

    Browser  <-- HTTP + WebSocket -->  server.js (one Node process)
                                        |- cricket.js  simulator and scoring rules (pure)
                                        |- ai.js       commentary, moderation, Q&A
                                        |- SQLite      users, balls, overs, predictions, chat

**Ball flow:** timer (2 s) -> next ball -> store with `seq` -> broadcast -> commentary generated afterwards and sent as a separate message.

**Reconnect:** the client sends its last `seq`; the server replays newer balls, then subscribes the socket, with no `await` in between.

**Predictions:** only the next unstarted over accepts picks. A unique key blocks duplicates. Points are computed from completed overs.

**Trade-offs:** one process and SQLite keep it simple but limit it to a single instance. Scaling out would need Redis pub/sub, a separate simulator, shared rate limits and Postgres.
