const assert = require('node:assert/strict');
const Module = require('node:module');
const test = require('node:test');

function importWithMocks(modulePath, database, extraMocks = {}) {
  const databasePath = require.resolve('../src/config/database');
  const controllerPath = require.resolve(modulePath);
  const previousDatabase = require.cache[databasePath];
  const previousController = require.cache[controllerPath];
  const databaseModule = new Module(databasePath);
  databaseModule.filename = databasePath;
  databaseModule.loaded = true;
  databaseModule.exports = database;
  require.cache[databasePath] = databaseModule;

  const mockPaths = [];
  for (const [name, exports] of Object.entries(extraMocks)) {
    const mockPath = require.resolve(name);
    const previous = require.cache[mockPath];
    const mockModule = new Module(mockPath);
    mockModule.filename = mockPath;
    mockModule.loaded = true;
    mockModule.exports = exports;
    require.cache[mockPath] = mockModule;
    mockPaths.push([mockPath, previous]);
  }

  delete require.cache[controllerPath];
  try {
    return require(controllerPath);
  } finally {
    if (previousDatabase) require.cache[databasePath] = previousDatabase;
    else delete require.cache[databasePath];
    for (const [mockPath, previous] of mockPaths) {
      if (previous) require.cache[mockPath] = previous;
      else delete require.cache[mockPath];
    }
    if (previousController) require.cache[controllerPath] = previousController;
    else delete require.cache[controllerPath];
  }
}

function response() {
  return {
    statusCode: 200,
    body: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  };
}

test('chore updates reject empty bodies and report missing rows', async () => {
  let databaseCalls = 0;
  const database = () => {
    databaseCalls += 1;
    return {
      where() { return this; },
      update() { return Promise.resolve(0); },
      first() { return Promise.resolve(undefined); }
    };
  };
  const chores = importWithMocks('../src/models/chores', database);

  const emptyResponse = response();
  await chores.update({ params: { id: '550e8400-e29b-41d4-a716-446655440000' }, body: {} }, emptyResponse);
  assert.equal(emptyResponse.statusCode, 400);
  assert.equal(databaseCalls, 0);

  const missingResponse = response();
  await chores.update({
    params: { id: '550e8400-e29b-41d4-a716-446655440000' },
    body: { title: 'Changed' }
  }, missingResponse);
  assert.equal(missingResponse.statusCode, 404);
});

test('IOU recipient foreign-key errors return 404', async () => {
  const database = () => ({
    insert() {
      return {
        returning() {
          return Promise.reject({ code: '23503' });
        }
      };
    }
  });
  const ledger = importWithMocks('../src/models/ledger', database);
  const res = response();

  await ledger.createIOU({
    user: { id: '550e8400-e29b-41d4-a716-446655440000' },
    body: {
      to_user: '550e8400-e29b-41d4-a716-446655440001',
      amount_cents: 100
    }
  }, res);

  assert.equal(res.statusCode, 404);
  assert.deepEqual(res.body, { error: 'Recipient not found.' });
});

test('duplicate-email registration races return 409', async () => {
  const database = () => ({
    where() { return this; },
    first() { return Promise.resolve(undefined); },
    insert() { return this; },
    returning() { return Promise.reject({ code: '23505' }); }
  });
  const auth = importWithMocks('../src/models/auth', database, {
    bcrypt: { hash: async () => 'hashed-password' }
  });
  const res = response();

  await auth.register({
    body: { name: 'Roommate', email: 'person@example.com', password: 'password' }
  }, res);

  assert.equal(res.statusCode, 409);
  assert.deepEqual(res.body, { error: 'Email already registered.' });
});

test('due reminders are restricted to the authenticated user', async () => {
  const userId = '550e8400-e29b-41d4-a716-446655440000';
  const scope = [];
  let updated;
  const database = (table) => ({
    where(column, value) {
      if (column === 'payment_reminders.from_user') scope.push(['from_user', value]);
      if (typeof column === 'function') column.call(this);
      return this;
    },
    andWhere(callback) {
      callback.call(this);
      return this;
    },
    orWhere(column, value) {
      if (column === 'payment_reminders.to_user') scope.push(['to_user', value]);
      return this;
    },
    whereExists(callback) {
      callback.call(this);
      return this;
    },
    select() { return this; },
    from() { return this; },
    whereColumn() { return this; },
    update(values) {
      updated = { table, values };
      return Promise.resolve(1);
    },
    then(resolve, reject) {
      return Promise.resolve([{ id: 'reminder-1' }]).then(resolve, reject);
    }
  });
  database.raw = () => '1';
  const reminders = importWithMocks('../src/services/reminders', database);
  const res = response();

  await reminders.sendDueReminders({ user: { id: userId } }, res);

  assert.deepEqual(scope, [['from_user', userId], ['to_user', userId]]);
  assert.equal(updated.table, 'payment_reminders');
  assert.equal(updated.values.status, 'sent');
  assert.ok(updated.values.sent_at instanceof Date);
  assert.equal(res.body.sent, 1);
});

test('AI uses configured/default models and returns malformed model output without a 500', async t => {
  const originalApiKey = process.env.GEMINI_API_KEY;
  const originalModel = process.env.GEMINI_MODEL;
  t.after(() => {
    if (originalApiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalApiKey;
    if (originalModel === undefined) delete process.env.GEMINI_MODEL;
    else process.env.GEMINI_MODEL = originalModel;
  });

  process.env.GEMINI_API_KEY = 'test-key';
  process.env.GEMINI_MODEL = 'configured-test-model';
  let text = 'no JSON provided';
  const models = [];
  class MockGoogleGenerativeAI {
    getGenerativeModel({ model }) {
      models.push(model);
      return {
        generateContent: async () => ({ response: { text: () => text } })
      };
    }
  }
  const database = () => {
    const query = {
      select() { return this; },
      where() { return this; },
      orWhere() { return this; },
      join() { return this; },
      andWhere(callback) { callback.call(this); return this; },
      whereIn() { return this; },
      then(resolve, reject) { return Promise.resolve([]).then(resolve, reject); }
    };
    return query;
  };
  database.raw = () => '';
  const ai = importWithMocks('../src/services/ai', database, {
    '@google/generative-ai': { GoogleGenerativeAI: MockGoogleGenerativeAI }
  });

  const suggestionsResponse = response();
  await ai.suggestChores({}, suggestionsResponse);
  assert.equal(suggestionsResponse.statusCode, 200);
  assert.deepEqual(suggestionsResponse.body, { suggestions: [], raw: text });
  assert.equal(models[0], 'configured-test-model');

  text = '[malformed JSON]';
  const malformedSuggestionsResponse = response();
  await ai.suggestChores({}, malformedSuggestionsResponse);
  assert.equal(malformedSuggestionsResponse.statusCode, 200);
  assert.deepEqual(malformedSuggestionsResponse.body, { suggestions: [], raw: text });

  delete process.env.GEMINI_MODEL;
  text = '{malformed JSON}';
  const fairSplitResponse = response();
  await ai.fairSplit({ user: { id: '550e8400-e29b-41d4-a716-446655440000' } }, fairSplitResponse);
  assert.equal(fairSplitResponse.statusCode, 200);
  assert.deepEqual(fairSplitResponse.body, { analysis: null, raw: text });
  assert.equal(models.at(-1), 'gemini-3.8-flash');
});