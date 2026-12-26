const assert = require('node:assert/strict');
const test = require('node:test');
const jwt = require('jsonwebtoken');

process.env.JWT_SECRET = 'server-validation-test-secret';
process.env.DATABASE_URL = 'postgresql://roommate_user:roommate_pass@127.0.0.1:1/roommate_test';
delete process.env.GEMINI_API_KEY;
delete process.env.GEMINI_MODEL;

const app = require('../src/app');
const userId = '550e8400-e29b-41d4-a716-446655440000';
const token = jwt.sign({ id: userId }, process.env.JWT_SECRET);

async function listen() {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  return server;
}

test('invalid resource ids and request field types return 400 before database access', async t => {
  const server = await listen();
  t.after(() => new Promise(resolve => server.close(resolve)));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json'
  };

  for (const [method, suffix] of [
    ['GET', 'not-a-uuid'],
    ['PUT', 'not-a-uuid'],
    ['PATCH', 'not-a-uuid/complete'],
    ['DELETE', 'not-a-uuid']
  ]) {
    const response = await fetch(`${baseUrl}/api/chores/${suffix}`, {
      method,
      headers,
      ...(method === 'PUT' ? { body: JSON.stringify({ title: 'Updated chore' }) } : {})
    });
    assert.equal(response.status, 400, `${method} ${suffix}`);
  }

  for (const body of [
    { title: 5 },
    { title: 'Vacuum', cost_cents: -1 },
    { title: 'Vacuum', cost_cents: 1.5 },
    { title: 'Vacuum', assigned_to: 'not-a-uuid' }
  ]) {
    const response = await fetch(`${baseUrl}/api/chores`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body)
    });
    assert.equal(response.status, 400);
  }
});