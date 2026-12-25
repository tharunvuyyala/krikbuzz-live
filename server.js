const http = require('node:http'), fs = require('node:fs'), crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { WebSocketServer } = require('ws');
const C = require('./cricket'), AI = require('./ai');

const SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
const db = new DatabaseSync(process.env.DB_PATH || 'krikbuzz.db');
db.exec(`
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, email TEXT UNIQUE, name TEXT, pass TEXT, role TEXT);
CREATE TABLE IF NOT EXISTS balls(seq INTEGER PRIMARY KEY, game INT, innings INT, over_no INT, total INT, data TEXT, commentary TEXT);
CREATE TABLE IF NOT EXISTS overs(game INT, innings INT, over_no INT, runs INT, PRIMARY KEY(game,innings,over_no));
CREATE TABLE IF NOT EXISTS predictions(uid INT, game INT, innings INT, over_no INT, bucket TEXT, UNIQUE(uid,game,innings,over_no));
CREATE TABLE IF NOT EXISTS chat(id INTEGER PRIMARY KEY, uid INT, name TEXT, text TEXT, ts INT);
CREATE TABLE IF NOT EXISTS commentary_jobs(seq INTEGER PRIMARY KEY, attempts INT NOT NULL DEFAULT 0, next_attempt INT NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS commentary_state(id INTEGER PRIMARY KEY CHECK(id=1), attempts INT NOT NULL DEFAULT 0, next_attempt INT NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS innings_summaries(game INT, innings INT, data TEXT NOT NULL, created_at INT NOT NULL, PRIMARY KEY(game,innings));
CREATE TABLE IF NOT EXISTS summary_jobs(game INT, innings INT, attempts INT NOT NULL DEFAULT 0, next_attempt INT NOT NULL DEFAULT 0, PRIMARY KEY(game,innings));
INSERT OR IGNORE INTO commentary_jobs(seq) SELECT seq FROM balls WHERE commentary IS NULL;
INSERT OR IGNORE INTO commentary_state(id) VALUES(1);`);
const run = (q, ...a) => db.prepare(q).run(...a), all = (q, ...a) => db.prepare(q).all(...a), get = (q, ...a) => db.prepare(q).get(...a);

const fail = (status, error) => { throw Object.assign(new Error(error), { status }); };
const hash = (p, salt = crypto.randomBytes(16).toString('hex')) => `${salt}:${crypto.scryptSync(p, salt, 32).toString('hex')}`;
const same = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const sign = s => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');
const token = id => { const p = Buffer.from(JSON.stringify({ id, exp: Date.now() + 864e5 })).toString('base64url'); return `${p}.${sign(p)}`; };
function auth(req) {
  const [p, s] = (req.headers.authorization || '').replace(/^Bearer /, '').split('.');
  if (!p || !s || !same(s, sign(p))) fail(401, 'Log in first');
  const { id, exp } = JSON.parse(Buffer.from(p, 'base64url'));
  return (exp > Date.now() && get('SELECT id,email,name,role FROM users WHERE id=?', id)) || fail(401, 'Log in again');
}
const hits = new Map();
function limit(key, max, ms) {
  const now = Date.now(), list = (hits.get(key) || []).filter(t => now - t < ms);
  if (list.length >= max) fail(429, 'Too fast. Wait a few seconds.');
  hits.set(key, [...list, now]);
}
if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD)
  run("INSERT OR IGNORE INTO users(email,name,pass,role) VALUES(?,?,?,'admin')", process.env.ADMIN_EMAIL.toLowerCase(), 'Admin', hash(process.env.ADMIN_PASSWORD));

const parse = r => ({ ...JSON.parse(r.data), seq: r.seq, commentary: r.commentary });
let last = (r => r ? parse(r) : null)(get('SELECT * FROM balls ORDER BY seq DESC LIMIT 1'));
const since = n => all('SELECT * FROM balls WHERE seq>? ORDER BY seq', n).map(parse);
const clients = new Set();
function broadcast(msg) {
  const s = JSON.stringify(msg);
  for (const ws of clients) ws.bufferedAmount > 1e6 ? ws.terminate() : ws.send(s);
}
const state = () => ({ score: C.scoreView(last), open: C.openOver(last), lastSeq: last?.seq || 0 });

const COMMENTARY_BATCH_DELAY_MS = 4000;
let commentaryRunning = false, commentaryTimer = null;
function scheduleCommentary(delay = 0) {
  if (commentaryTimer) return;
  commentaryTimer = setTimeout(() => {
    commentaryTimer = null;
    drainCommentary();
  }, delay);
  commentaryTimer.unref?.();
}
let summaryRunning = false, summaryTimer = null;
function scheduleSummary(delay = 0) {
  if (summaryTimer) return;
  summaryTimer = setTimeout(() => {
    summaryTimer = null;
    drainSummaries();
  }, delay);
  summaryTimer.unref?.();
}
function highlightLines(facts, notes) {
  const byKey = new Map(notes.map(n => [n.key, n.text]));
  return facts.highlights.map(h => {
    if (h.key === 'top_scorer')
      return { title: `Top scorer: ${h.player} - ${h.value} runs`, detail: byKey.get(h.key) };
    if (h.key === 'top_wicket_taker')
      return { title: h.player ? `Top wicket-taker: ${h.player} - ${h.value} wickets` : 'No wickets fell', detail: byKey.get(h.key) };
    return { title: `Highest-scoring over: ${h.over} - ${h.value} runs`, detail: byKey.get(h.key) };
  });
}
async function drainSummaries() {
  if (summaryRunning) return;
  summaryRunning = true;
  try {
    const now = Date.now();
    const jobs = all('SELECT * FROM summary_jobs WHERE next_attempt<=? ORDER BY game,innings LIMIT 1', now);
    if (!jobs.length) {
      const next = get('SELECT MIN(next_attempt) AS at FROM summary_jobs')?.at;
      if (next !== null && next !== undefined) scheduleSummary(Math.max(0, next - now));
      return;
    }
    const job = jobs[0];
    const balls = all('SELECT * FROM balls WHERE game=? AND innings=? ORDER BY seq', job.game, job.innings).map(parse);
    try {
      const facts = C.inningsHighlights(balls);
      const notes = await AI.inningsSummary(facts);
      const summary = {
        game: facts.game, innings: facts.innings, team: facts.team,
        score: `${facts.runs}/${facts.wickets}`, overs: facts.overs,
        highlights: highlightLines(facts, notes)
      };
      run('INSERT OR REPLACE INTO innings_summaries(game,innings,data,created_at) VALUES(?,?,?,?)',
        job.game, job.innings, JSON.stringify(summary), Date.now());
      run('DELETE FROM summary_jobs WHERE game=? AND innings=?', job.game, job.innings);
      broadcast({ type: 'innings_summary', summary });
    } catch (error) {
      console.error('Innings summary failed:', error);
      const attempt = job.attempts + 1;
      run('UPDATE summary_jobs SET attempts=?,next_attempt=? WHERE game=? AND innings=?',
        attempt, Date.now() + Math.min(1000 * (2 ** Math.min(attempt - 1, 8)), 300000),
        job.game, job.innings);
    }
  } finally {
    summaryRunning = false;
    if (all('SELECT 1 FROM summary_jobs LIMIT 1').length) scheduleSummary(0);
  }
}
async function drainCommentary() {
  if (commentaryRunning || !process.env.LLM_KEY) return;
  commentaryRunning = true;
  try {
    const now = Date.now();
    const retry = get('SELECT attempts,next_attempt FROM commentary_state WHERE id=1');
    if (retry.next_attempt > now) {
      scheduleCommentary(retry.next_attempt - now);
      return;
    }
    const jobs = all(`SELECT j.seq,j.attempts,b.data FROM commentary_jobs j
      JOIN balls b USING(seq) WHERE j.next_attempt<=? ORDER BY j.seq LIMIT 8`, now);
    if (!jobs.length) {
      const next = get('SELECT MIN(next_attempt) AS at FROM commentary_jobs')?.at;
      if (next !== null && next !== undefined) scheduleCommentary(Math.max(0, next - now));
      return;
    }
    const balls = jobs.map(r => ({ ...JSON.parse(r.data), seq: r.seq }));
    try {
      const results = await AI.commentaryBatch(balls);
      for (const result of results) {
        run('UPDATE balls SET commentary=? WHERE seq=?', result.text, result.seq);
        run('DELETE FROM commentary_jobs WHERE seq=?', result.seq);
        broadcast({ type: 'commentary', seq: result.seq, text: result.text });
      }
      run('UPDATE commentary_state SET attempts=0,next_attempt=0 WHERE id=1');
    } catch (error) {
      console.error('Commentary batch failed:', error.status || error.message);
      const attempt = retry.attempts + 1;
      const delay = AI.retryDelay(attempt, error.retryAfterMs);
      const nextAttempt = Date.now() + delay;
      run('UPDATE commentary_state SET attempts=?,next_attempt=? WHERE id=1', attempt, nextAttempt);
      for (const job of jobs) {
        run('UPDATE commentary_jobs SET attempts=?,next_attempt=? WHERE seq=?',
          job.attempts + 1, nextAttempt, job.seq);
      }
      scheduleCommentary(delay);
    }
  } finally {
    commentaryRunning = false;
    if (all('SELECT 1 FROM commentary_jobs LIMIT 1').length) scheduleCommentary(COMMENTARY_BATCH_DELAY_MS);
  }
}

function tick() {
  const b = C.nextBall(last);
  b.seq = (last?.seq || 0) + 1;
  db.exec('BEGIN');
  try {
    run('INSERT INTO balls(seq,game,innings,over_no,total,data) VALUES(?,?,?,?,?,?)', b.seq, b.game, b.innings, b.over, b.total, JSON.stringify(b));
    run('INSERT INTO commentary_jobs(seq) VALUES(?)', b.seq);
    if (b.end) run('INSERT OR IGNORE INTO summary_jobs(game,innings) VALUES(?,?)', b.game, b.innings);
    if (b.overEnd) run('INSERT OR REPLACE INTO overs SELECT game,innings,over_no,SUM(total) FROM balls WHERE game=? AND innings=? AND over_no=?', b.game, b.innings, b.over);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  last = b;
  broadcast({ ...b, view: C.scoreView(b), open: C.openOver(b) });
  scheduleCommentary(COMMENTARY_BATCH_DELAY_MS);
  if (b.end) scheduleSummary();
}

function leaderboard() {
  const totals = {};
  for (const r of all('SELECT u.id,u.name,p.bucket,o.runs FROM predictions p JOIN overs o USING(game,innings,over_no) JOIN users u ON u.id=p.uid')) {
    totals[r.id] ||= { name: r.name, points: 0 };
    totals[r.id].points += C.points(r.bucket, r.runs);
  }
  return Object.values(totals).sort((a, b) => b.points - a.points).slice(0, 20);
}

async function route(req, url, body) {
  const path = url.pathname, m = path.match(/^\/api\/matches\/([^/]+)\/(\w+)$/), is = (method, p) => req.method === method && path === p;
  if (is('GET', '/api/health')) return { status: 'ok' };
  if (is('GET', '/api/auth/me')) {
    const user = auth(req);
    return { user: { id: user.id, email: user.email, name: user.name, role: user.role } };
  }
  if (is('POST', '/api/auth/signup') || is('POST', '/api/auth/login')) {
    limit('auth:' + req.socket.remoteAddress, 100, 60000);
    const { email, password, name } = body, mail = String(email || '').trim().toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(mail) || typeof password !== 'string' || password.length < 6 || password.length > 100) fail(400, 'Enter a valid email and a password of 6+ characters');
    if (path.endsWith('signup')) {
      if (!String(name || '').trim()) fail(400, 'Enter your name');
      if (get('SELECT 1 FROM users WHERE email=?', mail)) fail(409, 'Email already registered');
      run("INSERT INTO users(email,name,pass,role) VALUES(?,?,?,'fan')", mail, String(name).trim().slice(0, 40), hash(password));
    }
    const u = get('SELECT * FROM users WHERE email=?', mail);
    if (!u || !same(u.pass, hash(password, u.pass.split(':')[0]))) fail(401, 'Wrong email or password');
    return { token: token(u.id), user: { id: u.id, email: u.email, name: u.name, role: u.role } };
  }
  if (is('GET', '/api/matches')) return { matches: [{ id: 'demo', teams: C.TEAMS.map(t => t.name), status: 'live', ...state() }] };
  if (is('GET', '/api/matches/demo/summaries'))
    return { summaries: all('SELECT data FROM innings_summaries ORDER BY game,innings').map(r => JSON.parse(r.data)) };
  if (!m || m[1] !== 'demo') fail(404, 'Not found');
  const action = `${req.method} ${m[2]}`;
  if (action === 'GET balls') return { balls: since(Number(url.searchParams.get('since')) || 0) };
  if (action === 'GET leaderboard') return { leaderboard: leaderboard() };
  if (!['POST predictions', 'POST chat', 'POST ask', 'POST simulate'].includes(action)) fail(404, 'Not found');
  const user = auth(req);
  if (action === 'POST simulate') {
    if (user.role !== 'admin') fail(403, 'Admins only');
    tick(); return { seq: last.seq };
  }
  if (action === 'POST predictions') {
    const { innings, over, bucket } = body, open = C.openOver(last);
    if (!C.BUCKETS.includes(bucket) || !Number.isInteger(over) || !Number.isInteger(innings)) fail(400, 'Invalid prediction');
    if (innings !== open.innings || over !== open.over) fail(409, `That over is locked. Open: innings ${open.innings}, over ${open.over}`);
    try { run('INSERT INTO predictions VALUES(?,?,?,?,?)', user.id, open.game, innings, over, bucket); }
    catch { fail(409, 'You already predicted this over'); }
    return { ok: true };
  }
  if (action === 'POST chat') {
    const text = String(body.text || '').trim();
    if (!text || text.length > 300) fail(400, 'Message must be 1-300 characters');
    limit('chat:' + user.id, 5, 10000);
    if (await AI.isAbusive(text)) fail(422, 'Message blocked: keep it friendly');
    const msg = { name: user.name, text, ts: Date.now() };
    run('INSERT INTO chat(uid,name,text,ts) VALUES(?,?,?,?)', user.id, msg.name, text, msg.ts);
    broadcast({ type: 'chat', ...msg });
    return msg;
  }
  const q = String(body.question || '').trim();
  if (!q || q.length > 200) fail(400, 'Ask a question of up to 200 characters');
  limit('ask:' + user.id, 5, 10000);
  const intent = await AI.classify(q);
  const balls = last ? all('SELECT * FROM balls WHERE game=? ORDER BY seq', last.game).map(parse) : [];
  return { answer: AI.answer(intent, balls, C.scoreView(last)) };
}

const server = http.createServer(async (req, res) => {
  const send = (code, data, type = 'application/json') => { res.writeHead(code, { 'Content-Type': type }); res.end(data); };
  try {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/') return send(200, fs.readFileSync(__dirname + '/public/index.html'), 'text/html; charset=utf-8');
    let raw = '';
    for await (const chunk of req) { raw += chunk; if (raw.length > 4096) fail(413, 'Too large'); }
    let body = {};
    try { body = JSON.parse(raw || '{}') || {}; } catch { fail(400, 'Invalid JSON'); }
    send(200, JSON.stringify(await route(req, url, body)));
  } catch (e) {
    if (!e.status) console.error(e);
    send(e.status || 500, JSON.stringify({ error: e.status ? e.message : 'Server error' }));
  }
});

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1024 });
wss.on('connection', (ws, req) => {
  const q = new URL(req.url, 'http://x').searchParams;
  if (q.get('matchId') !== 'demo') return ws.close(1008, 'Unknown match');
  ws.on('error', () => {});
  ws.on('close', () => clients.delete(ws));
  // No await between replay and subscribe, so no ball can slip between them.
  for (const b of since(Number(q.get('since')) || 0)) ws.send(JSON.stringify(b));
  ws.send(JSON.stringify({ type: 'state', ...state(), chat: all('SELECT name,text,ts FROM chat ORDER BY id DESC LIMIT 30').reverse() }));
  clients.add(ws);
});

if (require.main === module) {
  server.listen(process.env.PORT || 3000, () => console.log('Krikbuzz Live is up'));
  scheduleCommentary();
  scheduleSummary();
  setInterval(tick, 2000);
}
module.exports = { server, tick, drainCommentary };
