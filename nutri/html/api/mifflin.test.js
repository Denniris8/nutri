const assert = require('node:assert/strict');
const test = require('node:test');
const { insertMifflinTmbSql } = require('./mifflin.js');

test('Mifflin estimate is limited to supported profile data and does not replace BIA', () => {
  const sql = insertMifflinTmbSql('27', { weightChanged: true });
  assert.match(sql, /u\.sexo IN \('masculino','femenino'\)/);
  assert.match(sql, /u\.edad BETWEEN 19 AND 78/);
  assert.match(sql, /b\.fuente='bia' AND b\.peso_kg=w\.peso_kg/);
});
