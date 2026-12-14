const assert = require('node:assert/strict');
const test = require('node:test');
const { encryptGarminCredentials } = require('./integration-credentials.js');
const { readGarminEmail, savePreferences } = require('./preferences.js');

test('invalid preference timezone is rejected before querying the database', async () => {
  let queries = 0;
  const response = {};
  await savePreferences({
    request: { headers: { 'x-client-timezone': 'Mars/Olympus' } },
    response,
    data: {
      patronAlimentario: 'omnivoro', deviceMode: 'ninguno',
      allergiesStatus: 'ninguna_conocida', medicationsStatus: 'ninguno',
    },
    userId: '27',
    dbQuery: async () => { queries += 1; return ''; },
    textSql: (value) => `'${value}'`,
    json: (res, status, body) => { res.status = status; res.body = body; },
    secret: 'test-jwt-secret-must-be-at-least-32-bytes',
  });
  assert.equal(response.status, 400);
  assert.equal(queries, 0);
});

test('preference persistence failure is reported without changing its safe response', async () => {
  const response = {};
  let recorded = false;
  await savePreferences({
    request: { headers: { 'x-client-timezone': 'UTC' } },
    response,
    data: { patronAlimentario: 'omnivoro', deviceMode: 'ninguno', allergiesStatus: 'ninguna_conocida', medicationsStatus: 'ninguno' },
    userId: '27', dbQuery: async () => { throw new Error('private database detail'); },
    textSql: (value) => `'${value}'`,
    json: (res, status, body) => { res.status = status; res.body = body; },
    recordError: async (error) => { recorded = error.message === 'private database detail'; },
    secret: 'test-jwt-secret-must-be-at-least-32-bytes',
  });
  assert.equal(recorded, true);
  assert.equal(response.status, 503);
  assert.deepEqual(response.body, { error: 'No se pudieron guardar las preferencias.' });
});

test('reads only the authenticated user Garmin email from encrypted credentials', async () => {
  const secret = 'test-jwt-secret-must-be-at-least-32-bytes';
  const encrypted = encryptGarminCredentials('owner@example.com', 'private-password', secret);
  let sql;
  const email = await readGarminEmail({
    userId: '27', secret,
    dbQuery: async (query) => {
      sql = query;
      return `${encrypted.ciphertext}\t${encrypted.nonce}\t${encrypted.authTag}\t1`;
    },
  });
  assert.match(sql, /WHERE usuario_id=27 AND proveedor='garmin'/);
  assert.equal(email, 'owner@example.com');
  assert.doesNotMatch(JSON.stringify({ email }), /private-password/);
});

test('returns null when the user has no stored Garmin credentials', async () => {
  assert.equal(await readGarminEmail({ userId: '27', dbQuery: async () => '' }), null);
});
