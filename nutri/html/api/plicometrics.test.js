const assert = require('node:assert/strict');
const test = require('node:test');
const { savePlicometric } = require('./plicometrics.js');

test('records a safe diagnostic when saving plicometry fails', async () => {
  const replies = [];
  const errors = [];
  await savePlicometric({
    response: {},
    data: { fecha: '2026-12-10', tricepsMm: 10 },
    userId: 24,
    dbQuery: async () => { throw Object.assign(new Error('private database detail'), { code: 'ER_FAILURE' }); },
    textSql: (value) => `'${value}'`,
    json: (_response, status, body) => replies.push({ status, body }),
    recordError: async (error) => errors.push(error),
  });

  assert.equal(replies[0].status, 503);
  assert.deepEqual(replies[0].body, { error: 'No se pudo guardar el registro de plicómetro.' });
  assert.equal(errors[0].code, 'ER_FAILURE');
});

test('preserves the safe response when diagnostic recording also fails', async () => {
  const replies = [];
  await savePlicometric({
    response: {},
    data: { fecha: '2026-12-10', tricepsMm: 10 },
    userId: 24,
    dbQuery: async () => { throw new Error('private database detail'); },
    textSql: (value) => `'${value}'`,
    json: (_response, status, body) => replies.push({ status, body }),
    recordError: async () => { throw new Error('diagnostic storage unavailable'); },
  });

  assert.equal(replies[0].status, 503);
  assert.deepEqual(replies[0].body, { error: 'No se pudo guardar el registro de plicómetro.' });
});
