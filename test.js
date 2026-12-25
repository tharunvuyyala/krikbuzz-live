const crypto = require('node:crypto');
process.env.DB_PATH = ':memory:';
process.env.ADMIN_EMAIL = `admin-${crypto.randomUUID()}@example.test`;
process.env.ADMIN_PASSWORD = crypto.randomBytes(24).toString('hex');
const test = require('node:test'), assert = require('node:assert');
const C = require('./cricket'), AI = require('./ai'), { server, tick } = require('./server');
const WebSocket = require('ws');

test('extras do not count as legal balls', () => {
  const b = C.nextBall(null, () => 0);
  assert.equal(b.extra, 'wd'); assert.equal(b.score.legal, 0); assert.equal(b.score.runs, 1);
});
test('scoring reaches the innings limit using legal balls', () => {
  let ball = null;
  for (let i = 0; i < 120; i++) ball = C.nextBall(ball, () => 0.5);
  assert.equal(ball.score.legal, 120);
  assert.equal(ball.score.runs, 120);
  assert.equal(ball.end, true);
  assert.equal(C.scoreView(ball).overs, '20.0');
});
test('prediction points and grounding', () => {
  assert.deepEqual([4, 8, 12].map(r => C.points('0-5', r)), [10, 3, 0]);
  assert.equal(AI.rules('Who will win?').intent, 'unknown');
});
test('Ask uses exact supported question rules before LLM classification', async () => {
  const originalFetch = global.fetch, originalEnv = { LLM_KEY: process.env.LLM_KEY, LLM_URL: process.env.LLM_URL, LLM_MODEL: process.env.LLM_MODEL };
  process.env.LLM_KEY = 'test-key'; process.env.LLM_URL = 'https://llm.invalid'; process.env.LLM_MODEL = 'test';
  let requests = 0;
  global.fetch = async () => {
    requests++;
    return {
      ok: true, headers: { get: () => null },
      json: async () => ({ choices: [{ message: { content: '{"intent":"unknown"}' } }] })
    };
  };
  try {
    const supported = [
      ['Who is top scorer?', 'top_scorer'],
      ['Who is the top scorer?', 'top_scorer'],
      ['Who is top run scorer?', 'top_scorer'],
      ['Who is the top run scorer?', 'top_scorer'],
      ['Who is top wicket taker?', 'top_wicket_taker'],
      ['Who is the top wicket-taker?', 'top_wicket_taker'],
      ['Who has the most wickets?', 'top_wicket_taker']
    ];
    for (const [question, intent] of supported)
      assert.equal((await AI.classify(question)).intent, intent, question);
    assert.equal(requests, 0);
  } finally {
    global.fetch = originalFetch;
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
test('commentary batches validate every ball and expose retry timing', async () => {
  assert.equal(AI.retryDelay(1), 1000);
  assert.equal(AI.retryDelay(3), 4000);
  assert.equal(AI.retryDelay(9), 256000);
  assert.equal(AI.retryDelay(2, 10000), 10000);
  const originalFetch = global.fetch, originalEnv = { LLM_KEY: process.env.LLM_KEY, LLM_URL: process.env.LLM_URL, LLM_MODEL: process.env.LLM_MODEL };
  process.env.LLM_KEY = 'test-key'; process.env.LLM_URL = 'https://llm.invalid'; process.env.LLM_MODEL = 'test';
  try {
    global.fetch = async () => ({
      ok: true, headers: { get: () => null },
      json: async () => ({ choices: [{ message: { content: '[{"seq":1,"text":"A crisp single."},{"seq":2,"text":"The bowler responds."}]' } }] })
    });
    const balls = [{ seq: 1, batter: 'A', bowler: 'B', runs: 1 }, { seq: 2, batter: 'C', bowler: 'D', runs: 0 }];
    assert.deepEqual(await AI.commentaryBatch(balls), [
      { seq: 1, text: 'A crisp single.' }, { seq: 2, text: 'The bowler responds.' }
    ]);
    global.fetch = async () => ({
      ok: false, status: 429, headers: { get: name => name === 'retry-after' ? '2' : null }
    });
    await assert.rejects(AI.commentaryBatch(balls), error => error.status === 429 && error.retryAfterMs === 2000);
    global.fetch = async () => ({
      ok: false, status: 429, headers: { get: name => name === 'retry-after' ? 'not-a-date' : null }
    });
    await assert.rejects(AI.commentaryBatch(balls), error => error.status === 429 && error.retryAfterMs === 0);
  } finally {
    global.fetch = originalFetch;
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
test('offline moderation blocks abusive content and allows ordinary cricket chat', async () => {
  const key = process.env.LLM_KEY;
  delete process.env.LLM_KEY;
  try {
    for (const text of ['f u c k you', 'I will kill you', 'mar dunga', 'send nudes', 'all Muslims should die'])
      assert.equal(await AI.isAbusive(text), true, `expected block for: ${text}`);
    assert.equal(await AI.isAbusive('Four runs, great shot!'), false);
  } finally {
    if (key === undefined) delete process.env.LLM_KEY; else process.env.LLM_KEY = key;
  }
});
test('innings highlights calculate totals from stored ball records', () => {
  const balls = [
    { game: 1, innings: 1, team: 'A', batter: 'Batter A', bowler: 'Bowler A', runs: 4, total: 4, wicket: false, over: 1,
      score: { runs: 4, wickets: 0, legal: 1 } },
    { game: 1, innings: 1, team: 'A', batter: 'Batter B', bowler: 'Bowler A', runs: 0, total: 1, extra: 'wd', wicket: false, over: 1,
      score: { runs: 5, wickets: 0, legal: 1 } },
    { game: 1, innings: 1, team: 'A', batter: 'Batter A', bowler: 'Bowler B', runs: 2, total: 2, wicket: false, over: 2,
      score: { runs: 7, wickets: 0, legal: 2 } },
    { game: 1, innings: 1, team: 'A', batter: 'Batter B', bowler: 'Bowler B', runs: 0, total: 0, wicket: true, over: 2,
      score: { runs: 7, wickets: 1, legal: 3 } }
  ];
  assert.deepEqual(C.inningsHighlights(balls), {
    game: 1, innings: 1, team: 'A', runs: 7, wickets: 1, overs: '0.3',
    highlights: [
      { key: 'top_scorer', player: 'Batter A', value: 6 },
      { key: 'top_wicket_taker', player: 'Bowler B', value: 1 },
      { key: 'highest_over', over: 1, value: 5 }
    ]
  });
});
test('innings summary falls back when the model adds numbers', async () => {
  const originalFetch = global.fetch, originalEnv = { LLM_KEY: process.env.LLM_KEY, LLM_URL: process.env.LLM_URL, LLM_MODEL: process.env.LLM_MODEL };
  process.env.LLM_KEY = 'test-key'; process.env.LLM_URL = 'https://llm.invalid'; process.env.LLM_MODEL = 'test';
  global.fetch = async () => ({
    ok: true, headers: { get: () => null },
    json: async () => ({ choices: [{ message: { content: '[{"key":"top_scorer","text":"Scored 42."},{"key":"top_wicket_taker","text":"Took the most wickets."},{"key":"highest_over","text":"The highest-scoring over."}]' } }] })
  });
  try {
    const highlights = [
      { key: 'top_scorer', player: 'A', value: 5 },
      { key: 'top_wicket_taker', player: null, value: 0 },
      { key: 'highest_over', over: 1, value: 5 }
    ];
    const result = await AI.inningsSummary({ highlights });
    assert.deepEqual(result.map(h => h.key), highlights.map(h => h.key));
    assert.equal(result.some(h => /\d/.test(h.text)), false);
  } finally {
    global.fetch = originalFetch;
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
test('HTTP contract and replay', async t => {
  await new Promise(r => server.listen(0, r)); t.after(() => server.close());
  const savedLlmKey = process.env.LLM_KEY;
  delete process.env.LLM_KEY;
  t.after(() => {
    if (savedLlmKey === undefined) delete process.env.LLM_KEY;
    else process.env.LLM_KEY = savedLlmKey;
  });
  const url = `http://localhost:${server.address().port}`;
  const post = (p, body, tok) => fetch(url + p, { method: 'POST', headers: { Authorization: `Bearer ${tok}` }, body: JSON.stringify(body) });
  assert.equal((await (await fetch(url + '/api/health')).json()).status, 'ok');
  assert.deepEqual((await (await fetch(url + '/api/matches/demo/summaries')).json()).summaries, []);
  assert.equal((await fetch(url + '/api/auth/me')).status, 401);
  const password = crypto.randomBytes(18).toString('hex');
  assert.equal((await post('/api/auth/signup', { email: 'not-an-email', password, name: 'A' })).status, 400);
  const signup = { email: 'a@b.co', password, name: 'A' };
  const { token } = await (await post('/api/auth/signup', signup)).json();
  const session = await (await fetch(url + '/api/auth/me', { headers: { Authorization: `Bearer ${token}` } })).json();
  assert.equal(session.user.email, signup.email);
  assert.equal(session.user.name, signup.name);
  assert.equal(session.user.role, 'fan');
  assert.equal((await post('/api/auth/signup', signup)).status, 409);
  assert.equal((await post('/api/auth/login', { email: signup.email, password: 'wrong-password-value' })).status, 401);
  assert.equal((await post('/api/auth/login', { email: signup.email, password })).status, 200);
  assert.equal((await fetch(url + '/api/auth/me', { headers: { Authorization: 'Bearer invalid.token' } })).status, 401);
  const adminLogin = await (await post('/api/auth/login', {
    email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD
  })).json();
  assert.equal(adminLogin.user.role, 'admin');
  assert.equal((await post('/api/matches/demo/simulate', {}, token)).status, 403);
  const moderationPassword = crypto.randomBytes(18).toString('hex');
  const moderatorTestUser = await (await post('/api/auth/signup', {
    email: 'chat-test@example.co', password: moderationPassword, name: 'Chat test'
  })).json();
  assert.equal((await post('/api/matches/demo/chat', { text: 'I will kill you' }, moderatorTestUser.token)).status, 422);
  const pick = { innings: 1, over: 1, bucket: '0-5' };
  assert.equal((await post('/api/matches/demo/predictions', pick)).status, 401);
  assert.equal((await post('/api/matches/demo/predictions', { ...pick, bucket: 'invalid' }, token)).status, 400);
  assert.equal((await post('/api/matches/demo/predictions', pick, token)).status, 200);
  assert.equal((await post('/api/matches/demo/predictions', pick, token)).status, 409);
  for (let i = 0; i < 5; i++)
    assert.equal((await post('/api/matches/demo/chat', { text: 'Four runs, great shot!' }, token)).status, 200);
  assert.equal((await post('/api/matches/demo/chat', { text: 'One more cheer!' }, token)).status, 429);
  tick(); tick();
  const { balls } = await (await fetch(url + '/api/matches/demo/balls?since=1')).json();
  assert.deepEqual(balls.map(b => b.seq), [2]);
  assert.equal((await post('/api/matches/demo/predictions', pick, token)).status, 409);
  assert.equal((await post('/api/matches/demo/ask', { question: 'Who is the top scorer?' })).status, 401);
  const ask = await (await post('/api/matches/demo/ask', { question: 'Who is the top scorer?' }, token)).json();
  assert.match(ask.answer, /Top scorer in this match:/);
  const refused = await (await post('/api/matches/demo/ask', { question: 'Who will win?' }, token)).json();
  assert.match(refused.answer, /can't answer/i);
  const wsReplay = since => new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:${server.address().port}/ws?matchId=demo&since=${since}`);
    const seen = [];
    ws.on('message', data => {
      const message = JSON.parse(data);
      if (message.type === 'ball') seen.push(message.seq);
      if (message.type === 'state') { ws.close(); resolve(seen); }
    });
    ws.on('error', reject);
  });
  const replay = await wsReplay(1);
  assert.deepEqual(replay, [2]);
  tick();
  const reconnected = await wsReplay(replay[replay.length - 1]);
  assert.deepEqual(reconnected, [3]);
  assert.equal((await post('/api/matches/demo/simulate', {}, adminLogin.token)).status, 200);
  const originalNextBall = C.nextBall, savedApiKey = process.env.LLM_KEY;
  delete process.env.LLM_KEY;
  C.nextBall = () => ({
    type: 'ball', game: 99, innings: 1, over: 1, ball: 1, team: 'Test XI',
    batter: 'Striker', bowler: 'Bowler', runs: 4, extra: null, total: 4,
    wicket: false, overEnd: true, end: true,
    score: { runs: 4, wickets: 0, legal: 1, target: null }
  });
  try {
    tick();
    await new Promise(resolve => setTimeout(resolve, 30));
    const { summaries } = await (await fetch(url + '/api/matches/demo/summaries')).json();
    const saved = summaries.find(summary => summary.game === 99);
    assert.ok(saved);
    assert.equal(saved.highlights.length, 3);
    assert.match(saved.highlights[0].title, /Striker.*4 runs/);
  } finally {
    C.nextBall = originalNextBall;
    if (savedApiKey === undefined) delete process.env.LLM_KEY; else process.env.LLM_KEY = savedApiKey;
  }
  const key = process.env.LLM_KEY;
  delete process.env.LLM_KEY;
  try {
    for (let i = 0; i < 400; i++) tick();
    let summaries = [];
    for (let i = 0; i < 40 && !summaries.length; i++) {
      summaries = (await (await fetch(url + '/api/matches/demo/summaries')).json()).summaries;
      if (!summaries.length) await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.ok(summaries.length, 'expected a completed innings summary to be stored');
    assert.equal(summaries[0].highlights.length, 3);
    const html = await (await fetch(url + '/')).text();
    assert.match(html, /Innings summaries/);
    assert.match(html, /loadSummaries/);
  } finally {
    if (key === undefined) delete process.env.LLM_KEY; else process.env.LLM_KEY = key;
  }
});
