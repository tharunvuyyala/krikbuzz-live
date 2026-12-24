process.env.DB_PATH = ':memory:';
const test = require('node:test'), assert = require('node:assert');
const C = require('./cricket'), AI = require('./ai'), { server, tick } = require('./server');

test('extras do not count as legal balls', () => {
  const b = C.nextBall(null, () => 0);
  assert.equal(b.extra, 'wd'); assert.equal(b.score.legal, 0); assert.equal(b.score.runs, 1);
});
test('prediction points and grounding', () => {
  assert.deepEqual([4, 8, 12].map(r => C.points('0-5', r)), [10, 3, 0]);
  assert.equal(AI.rules('Who will win?').intent, 'unknown');
});
test('HTTP contract and replay', async t => {
  await new Promise(r => server.listen(0, r)); t.after(() => server.close());
  const url = `http://localhost:${server.address().port}`;
  const post = (p, body, tok) => fetch(url + p, { method: 'POST', headers: { Authorization: `Bearer ${tok}` }, body: JSON.stringify(body) });
  assert.equal((await (await fetch(url + '/api/health')).json()).status, 'ok');
  const { token } = await (await post('/api/auth/signup', { email: 'a@b.co', password: 'secret1', name: 'A' })).json();
  assert.equal((await post('/api/matches/demo/simulate', {}, token)).status, 403);
  const pick = { innings: 1, over: 1, bucket: '0-5' };
  assert.equal((await post('/api/matches/demo/predictions', pick, token)).status, 200);
  assert.equal((await post('/api/matches/demo/predictions', pick, token)).status, 409);
  tick(); tick();
  const { balls } = await (await fetch(url + '/api/matches/demo/balls?since=1')).json();
  assert.deepEqual(balls.map(b => b.seq), [2]);
});
