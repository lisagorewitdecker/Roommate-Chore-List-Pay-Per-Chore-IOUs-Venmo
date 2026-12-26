const assert = require('node:assert/strict');
const http = require('node:http');
const test = require('node:test');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = 'server-app-test-secret';
process.env.DATABASE_URL = 'postgresql://roommate_user:roommate_pass@127.0.0.1:1/roommate_test';
delete process.env.GEMINI_API_KEY;
delete process.env.GEMINI_MODEL;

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

  const userId = '550e8400-e29b-41d4-a716-446655440000';
  const token = jwt.sign({ id: userId }, process.env.JWT_SECRET);
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json'
  };
  for (const body of [
    { to_user: userId, amount_cents: 100 },
    { to_user: '550e8400-e29b-41d4-a716-446655440001', amount_cents: 1.5 },
    { to_user: '550e8400-e29b-41d4-a716-446655440001', amount_cents: 2147483648 },
    { to_user: '550e8400-e29b-41d4-a716-446655440001', amount_cents: '100' },
    { to_user: 'not-a-uuid', amount_cents: 100 }
  ]) {
    const invalidIou = await fetch(`${baseUrl}/api/ledger/iou`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body)
    });
    assert.equal(invalidIou.status, 400);
  }

  const invalidPaidId = await fetch(`${baseUrl}/api/ledger/not-a-uuid/paid`, {
    method: 'PATCH',
    headers
  });
  assert.equal(invalidPaidId.status, 400);

  const invalidReminder = await fetch(`${baseUrl}/api/reminders`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ transaction_id: 'not-a-uuid', to_user: '550e8400-e29b-41d4-a716-446655440001' })
  });
  assert.equal(invalidReminder.status, 400);

  const invalidRegister = await fetch(`${baseUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: {}, email: 'person@example.com', password: 'password' })
  });
  assert.equal(invalidRegister.status, 400);

  const invalidLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'person@example.com', password: { value: 'password' } })
  });
  assert.equal(invalidLogin.status, 400);

  const aiUnavailable = await fetch(`${baseUrl}/api/ai/suggest-chores`, {
    method: 'POST',
    headers
  });
  assert.equal(aiUnavailable.status, 503);
});