const assert = require('node:assert/strict');
const test = require('node:test');
const { calendarDayRange, readCalendarTimezone } = require('./calendar-day.js');

test('calendar-day range respects 23-hour daylight-saving days', () => {
  assert.deepEqual(calendarDayRange('2026-03-08', 'America/New_York'), {
    start: '2026-03-08 05:00:00', end: '2026-03-09 04:00:00', endDate: '2026-03-09',
  });
});

test('calendar-day range respects 25-hour daylight-saving days', () => {
  assert.deepEqual(calendarDayRange('2026-11-01', 'America/New_York'), {
    start: '2026-11-01 04:00:00', end: '2026-11-02 05:00:00', endDate: '2026-11-02',
  });
});

test('calendar-day range respects a half-hour daylight-saving transition', () => {
  assert.deepEqual(calendarDayRange('2024-10-06', 'Australia/Lord_Howe'), {
    start: '2024-10-05 13:30:00', end: '2024-10-06 13:00:00', endDate: '2024-10-07',
  });
});

test('calendar timezone reads only the account timezone and falls back when absent', async () => {
  let query;
  assert.equal(await readCalendarTimezone('27', async (sql) => { query = sql; return ''; }, 'UTC'), 'UTC');
  assert.match(query, /SELECT zona_horaria FROM preferencias_usuario WHERE usuario_id=27/);
});

test('calendar timezone rejects invalid user IDs before querying', async () => {
  let queried = false;
  await assert.rejects(readCalendarTimezone('1 OR 1=1', async () => { queried = true; }, 'UTC'), /calendar_user_invalid/);
  assert.equal(queried, false);
});

test('saved account timezone takes precedence over the client fallback', async () => {
  let query;
  const timezone = await readCalendarTimezone('27', async (sql) => {
    query = sql;
    return 'America/Mexico_City';
  }, 'UTC');
  assert.equal(timezone, 'America/Mexico_City');
  assert.match(query, /WHERE usuario_id=27/);
});
