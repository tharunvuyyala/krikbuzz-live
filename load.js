// Usage: node load.js https://your-live-link   (50 clients, 20 s)
const WebSocket = require('ws');
const base = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
(async () => {
  const since = (await (await fetch(base + '/api/matches')).json()).matches[0].lastSeq;
  const seen = new Map(); let open = 0;
  const clients = Array.from({ length: 50 }, () => {
    const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/ws?matchId=demo&since=${since}`);
    ws.on('open', () => open++);
    ws.on('message', d => { const m = JSON.parse(d); if (m.type === 'ball') (seen.get(m.seq) || seen.set(m.seq, []).get(m.seq)).push(Date.now()); });
    return ws;
  });
  setTimeout(() => {
    const rows = [...seen.values()].slice(0, -1);
    console.log({ open, balls: rows.length, complete: rows.every(t => t.length === 50), maxSpreadMs: Math.max(...rows.map(t => Math.max(...t) - Math.min(...t))) });
    clients.forEach(c => c.close());
  }, 20000);
})();
