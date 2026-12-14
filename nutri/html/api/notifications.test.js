const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { notificationInsertSql, readNotifications, markNotificationRead, markVisibleNotificationsRead } = require('./notifications.js');

const textSql = (value) => `CONVERT(0x${Buffer.from(value).toString('hex')} USING utf8mb4)`;

test('visible alerts use one scoped update and reject invalid ids before querying', async () => {
  const queries = [];
  const options = { userId: '27', dbQuery: async (sql) => { queries.push(sql); return '2'; } };
  assert.equal(await markVisibleNotificationsRead({ ...options, ids: ['1', '2', '1'] }), true);
  assert.match(queries[0], /UPDATE notificaciones_usuario .*WHERE usuario_id=27 AND id IN \(1,2\);/);
  await assert.rejects(markVisibleNotificationsRead({ ...options, ids: ['1 OR 1=1'] }), { status: 400 });
  await assert.rejects(markVisibleNotificationsRead({ ...options, ids: Array.from({ length: 51 }, (_, index) => String(index + 1)) }), { status: 400 });
  assert.equal(queries.length, 1);
});

test('individual alert read is scoped to its user and rejects invalid IDs without querying', async () => {
  const queries = [];
  const options = { userId: '27', notificationId: '88', dbQuery: async (sql) => { queries.push(sql); return '1'; } };
  assert.equal(await markNotificationRead(options), true);
  assert.match(queries[0], /WHERE id=88 AND usuario_id=27/);
  assert.equal(await markNotificationRead({ ...options, dbQuery: async (sql) => { queries.push(sql); return '0'; } }), false);
  assert.equal(await markNotificationRead({ ...options, notificationId: '0' }), false);
  assert.equal(await markNotificationRead({ ...options, userId: '0' }), false);
  assert.equal(await markNotificationRead({ ...options, userId: '9'.repeat(21) }), false);
  assert.equal(queries.length, 2);
});

test('notification list and full unread total share one read-only snapshot and connection', async () => {
  let calls = 0;
  const result = await readNotifications({ userId: '27', dbQuery: async (sql) => {
    calls += 1;
    assert.match(sql, /START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY/);
    assert.match(sql, /ORDER BY creado_en DESC,id DESC LIMIT 50/);
    assert.match(sql, /SELECT COUNT\(\*\).*usuario_id=27 AND leida_en IS NULL;/);
    return `${JSON.stringify({ id: '1', title: 'Aviso' })}\nunreadCount\n75`;
  } });
  assert.equal(calls, 1);
  assert.deepEqual(result, { notifications: [{ id: '1', title: 'Aviso' }], unreadCount: 75 });
  assert.deepEqual(await readNotifications({ userId: '27', dbQuery: async () => 'unreadCount\n0' }),
    { notifications: [], unreadCount: 0 });
  await assert.rejects(readNotifications({ userId: '27', dbQuery: async () => '' }), /notification_read_failed/);
});

test('notification insert is bound to the authenticated user and escaped text', () => {
  const sql = notificationInsertSql({ userId: '27', category: 'comida', state: 'requiere_respuesta', title: 'Pregunta', message: "¿Cuántos gramos?'; DROP TABLE usuarios;", textSql });
  assert.match(sql, /VALUES \(27,/);
  assert.match(sql, /UTC_TIMESTAMP\(3\)/);
  assert.ok(!sql.includes("DROP TABLE usuarios"));
});

test('notification insert rejects invalid users and states', () => {
  assert.throws(() => notificationInsertSql({ userId: '1 OR 1=1', category: 'comida', state: 'guardado', title: 'A', message: 'B', textSql }));
  assert.throws(() => notificationInsertSql({ userId: '1', category: 'comida', state: 'unknown', title: 'A', message: 'B', textSql }));
});

test('synthetic alert seed is restricted to dummy accounts and visibly labeled', () => {
  const migration = readFileSync(path.resolve(__dirname, '../../mysql/migrations/0002_notificacion_dummy.sql'), 'utf8');
  assert.match(migration, /WHERE es_prueba=1/);
  assert.match(migration, /\[DATO SINTÉTICO DE PRUEBA\]/);
});
