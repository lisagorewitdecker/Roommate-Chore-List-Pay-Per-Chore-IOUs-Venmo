const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = 'server-app-test-secret';
process.env.DATABASE_URL = 'postgresql://roommate_user:roommate_pass@127.0.0.1:1/roommate_test';

let importListenCalls = 0;
const originalListen = http.Server.prototype.listen;
http.Server.prototype.listen = function (...args) {
  importListenCalls += 1;
  return this;
};
const app = require('../src/app');
http.Server.prototype.listen = originalListen;

async function listen() {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  return server;
}

test('importing the app does not start a listener', () => {
  assert.equal(importListenCalls, 0);
});

test('server health, not-found, auth, rate-limit headers, and IOU validation work without a database', async t => {
  const server = await listen();
  t.after(() => new Promise(resolve => server.close(resolve)));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const health = await fetch(`${baseUrl}/health`);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).status, 'ok');
  assert.equal(health.headers.get('x-ratelimit-limit'), '100');

  const missing = await fetch(`${baseUrl}/missing`);
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: 'Route not found.' });

  const unauthenticated = await fetch(`${baseUrl}/api/ledger/iou`, { method: 'POST' });
  assert.equal(unauthenticated.status, 401);
  const invalidToken = await fetch(`${baseUrl}/api/ledger/iou`, {
    method: 'POST',
    headers: { Authorization: 'Bearer invalid-token' }
  });
  assert.equal(invalidToken.status, 401);

  const token = jwt.sign({ id: 1 }, process.env.JWT_SECRET);
  for (const body of [
    { to_user: '1', amount_cents: 100 },
    { to_user: '2', amount_cents: 1.5 },
    { to_user: '2', amount_cents: '100' }
  ]) {
    const invalidIou = await fetch(`${baseUrl}/api/ledger/iou`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    });
    assert.equal(invalidIou.status, 400);
  }
});