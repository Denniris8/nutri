const assert = require('node:assert/strict');
const test = require('node:test');
const { performance } = require('node:perf_hooks');
const { applyFoodMacroReferences, foodItemIssues, normalizeFoodReply, parseFoodReferenceTime, parseFoodReply, pendingFoodItemSql, readFoodEntries, saveFoodEntry, shouldSkipFoodSelectionQuestion } = require('./food-entries.js');

test('does not reprompt which foods to save when the user already named complete foods', () => {
  const items = [{ name: 'Pollo', sourceText: '150 g de pollo', quantityGrams: 150,
    macroBasis: 'per_portion', macroStatus: 'estimado', macroSource: 'opencode_estimado',
    macros: { energyKcal: 165, proteinG: 31, carbohydrateG: 0, fatG: 4 } }];
  const options = { items, correctionIntent: false, activeTarget: null, asksAddition: false,
    requestedTime: null, foodReference: null, targetEntryId: null };
  assert.equal(shouldSkipFoodSelectionQuestion({ ...options, question: '¿Qué alimentos ibas a guardar o actualizar?' }), true);
  assert.equal(shouldSkipFoodSelectionQuestion({ ...options, items: [], question: '¿Qué alimentos ibas a guardar?' }), false);
  assert.equal(shouldSkipFoodSelectionQuestion({ ...options, correctionIntent: true, question: '¿Qué alimentos quieres actualizar?' }), false);
  assert.equal(shouldSkipFoodSelectionQuestion({ ...options, items: [{ ...items[0], quantityGrams: null }], question: '¿Qué alimentos quieres guardar?' }), false);
});

test('a confirmed repeat scales the selected portion from the owned record and writes a separate meal', async () => {
  const queries = [];
  const original = { entryId: '7', itemId: '8', name: 'Arroz', sourceText: '100 g de arroz', quantity: '100 g',
    quantityGrams: 100, basis: 'per_portion', macroSource: 'declarado_usuario', macroStatus: 'declarado',
    proteinG: 2, carbohydrateG: 28, fatG: 0, energyKcal: 120 };
  let result;
  await saveFoodEntry({ userId: '12', response: {}, data: { requestId: '00000000-0000-4000-8000-000000000001',
    fecha: '2026-12-01', descripcion: 'Repetir comida', repeat: { id: '7', sourceDate: '2026-11-30', portions: [{ id: '8', grams: 150 }] } },
    textSql: (value) => `'${value}'`, json: (_, status, body) => { result = { status, body }; },
    dbQuery: async (sql) => {
      queries.push(sql);
      if (sql.includes("SELECT 'records'")) return `records\n{"id":"7","state":"completado"}\nitems\n${JSON.stringify(original)}\nclarifications`;
      return '';
    } });
  assert.equal(result.status, 200);
  assert.equal(result.body.fecha, '2026-12-01');
  assert.match(queries[1], /e.usuario_id=12/);
  assert.match(queries[2], /'per_portion','declarado',180,180,3,42,0/);
  assert.match(queries[2], /WHERE e.id=@copy_id AND e.usuario_id=12;\nCOMMIT/);
});
const { deleteFoodOpenCodeSession, findOpenFoodFactsProduct, findUsdaFood, openCodeRequest, requestFoodDescription, withFoodOperationLock, withFoodSessionLock } = require('./opencode-food.js');

const sausageEggDescription = '30g salchicha d recreo kit, 100g tortillas d maíz 5 tortillas, 235g huevo revuelto cocido menos el peso de la salchicha 6 claras 2 yemas';

function insertedFoodRows(sql) {
  // Solo INSERT del servidor con texto hexadecimal y escalares; no es un intérprete SQL.
  return [...sql.matchAll(/INSERT INTO registros_comida_items\(([^)]+)\) VALUES \(([^;]+)\)/g)].map((match) => {
    const columns = match[1].split(',');
    const values = match[2].split(',');
    assert.equal(values.length, columns.length);
    return Object.fromEntries(columns.map((column, i) => {
      const value = values[i];
      const hex = value.match(/^CONVERT\(0x([a-f\d]*) USING utf8mb4\)$/i);
      if (hex) return [column, Buffer.from(hex[1], 'hex').toString()];
      if (/^null$/i.test(value)) return [column, null];
      if (/^'[^']*'$/.test(value)) return [column, value.slice(1, -1)];
      assert.ok(value.trim() && Number.isFinite(Number(value)), `Escalar SQL inesperado en ${column}`);
      return [column, Number(value)];
    }));
  });
}

test('el registro completo espera las operaciones de su cuenta sin bloquear otras cuentas ni el bloqueo interno de sesión', async () => {
  const events = [];
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const first = withFoodOperationLock('999993', async () => {
    events.push('first');
    await gate;
    await withFoodSessionLock('999993', async () => { events.push('session'); });
  });
  const second = saveFoodEntry({ userId: '999993', data: {}, response: {}, json: () => { events.push('second'); } });
  try {
    await withFoodOperationLock('999994', async () => { events.push('other'); });
    assert.deepEqual(events, ['first', 'other']);
  } finally {
    release();
    await Promise.all([first, second]);
  }
  assert.deepEqual(events, ['first', 'other', 'session', 'second']);
  await assert.rejects(withFoodOperationLock('999993', async () => { throw new Error('expected'); }), /expected/);
  await withFoodOperationLock('999993', async () => { events.push('recovered'); });
  assert.equal(events.at(-1), 'recovered');
});

test('la lectura diaria de comidas no trunca registros después de 100', async () => {
  let query = '';
  await readFoodEntries({ userId: '27', fecha: '2026-10-22', dbQuery: async (sql) => { query = sql; return ''; }, textSql: (value) => `'${value}'` });
  assert.doesNotMatch(query, /LIMIT\s+100/i);
});

test('rechaza energía 4-4-9 que excede DECIMAL(10,2) aunque cada macro quepa', () => {
  const item = {
    name: 'Alimento', sourceText: 'Alimento', quantityGrams: null, quantityText: null,
    macroBasis: 'per_portion', macroStatus: 'declarado', macroSource: 'declarado_usuario',
    macros: { energyKcal: 1, proteinG: 30000000, carbohydrateG: 30000000, fatG: 30000000 },
  };

  assert.ok(foodItemIssues(item).includes('stored_macro_bounds'));
});

test('redondea valores al guardar según la precisión decimal de MySQL', () => {
  const sql = pendingFoodItemSql(1, {
    sourceText: 'Alimento', name: 'Alimento', quantityText: '10.1239 g', quantityGrams: 10.1239,
    macroBasis: 'per_portion', macroStatus: 'declarado', macroSource: 'declarado_usuario',
    macros: { energyKcal: 1.235, proteinG: 1.235, carbohydrateG: 0.116, fatG: 0.05 },
  }, (value) => value == null ? 'NULL' : `'${String(value)}'`);

  assert.match(sql, /,10\.124,'declarado_usuario','declarado_usuario','per_portion','declarado',1\.24,5\.89,1\.24,0\.12,0\.05\)$/);
});

test('cancela la confirmación de fecha sin consultar comidas ni abrir OpenCode', async () => {
  const statements = [];
  const question = '¿Confirmas registrar esta comida en el día nutricional seleccionado (2026-10-29)?';
  const dbQuery = async (sql) => {
    statements.push(sql);
    if (sql.includes("SELECT 'timezone';")) return 'timezone\nUTC\ndraftDate\nprior';
    if (sql.includes('INSERT INTO registros_comidas(usuario_id')) return `501\n${JSON.stringify({ state: 'borrador_chat', fecha: '2026-10-29', description: 'Avena', question, targetEntryId: null })}`;
    if (sql.includes('SELECT JSON_OBJECT(\'role\',role,\'content\',contenido)') && !sql.includes("SELECT 'records';")) return '';
    return '';
  };
  let openCodeCalls = 0;
  const response = await new Promise((resolve) => saveFoodEntry({
    response: {}, data: { fecha: '2026-10-29', descripcion: 'No', requestId: '8e4d53e9-4268-4b45-8b12-1b510e8db22e', timezone: 'UTC' },
    userId: 999991, dbQuery, textSql: (value) => value == null ? 'NULL' : `'${String(value).replace(/'/g, "''")}'`,
    json: (_response, _status, body) => resolve(body), now: () => new Date('2026-10-30T01:00:00Z'),
    requestOpenCode: async () => { openCodeCalls += 1; throw new Error('OpenCode must not be called'); },
  }));

  assert.equal(response.state, 'cancelado');
  assert.equal(openCodeCalls, 0);
  assert.ok(statements.some((sql) => sql.includes('DELETE FROM registros_comidas')));
  assert.ok(!statements.some((sql) => sql.includes("SELECT 'records';")));
});

test('registra leche y whey con cantidades del mensaje tras respuesta inválida inicial', async () => {
  const description = '250 ml de leche Alpura Pro baja en grasa deslactosada y 31 g de proteína Gold Standard Whey chocolate el 2026-10-22';
  const savedItems = [
    { itemId: '1', name: 'Leche Alpura Pro baja en grasa deslactosada', quantity: '250 ml', quantityGrams: null, basis: 'per_portion', energyKcal: 111, proteinG: 9, carbohydrateG: 12, fatG: 3, macroStatus: 'estimado', macroSource: 'opencode_estimado' },
    { itemId: '2', name: 'Gold Standard Whey chocolate', quantity: '31 g', quantityGrams: 31, basis: 'per_portion', energyKcal: 117, proteinG: 24, carbohydrateG: 3, fatG: 1, macroStatus: 'estimado', macroSource: 'opencode_estimado' },
  ];
  const statements = [];
  let committed = false;
  const dbQuery = async (sql) => {
    statements.push(sql);
    if (sql.includes("SELECT 'timezone';")) return 'timezone\nUTC\ndraftDate\nprior';
    if (sql.includes('INSERT INTO registros_comidas(usuario_id')) return `501\n${JSON.stringify({ state: 'borrador_chat', fecha: '2026-10-22', description, question: null, targetEntryId: null })}`;
    if (sql.includes('SELECT session_id FROM sesiones_comidas_opencode')) return '';
    if (sql.includes('SELECT JSON_OBJECT(\'role\',role,\'content\',contenido)') && !sql.includes("SELECT 'records';")) return '';
    if (sql.includes("SELECT 'records';")) return committed ? [
      'records', JSON.stringify({ id: '501', fecha: '2026-10-22', createdAt: '2026-10-22T12:00:00Z', state: 'completado', description }),
      'items', ...savedItems.map((item) => JSON.stringify({ entryId: '501', ...item })), 'clarifications', 'messages',
    ].join('\n') : 'records\nitems\nclarifications';
    if (sql.includes('COMMIT')) { committed = true; return ''; }
    return '';
  };
  const replies = [
    [{ type: 'text', text: 'Necesito más información.' }],
    [{ type: 'text', text: JSON.stringify({
      action: 'new', targetEntryId: null, clarificationQuestion: null,
      items: [
        { sourceText: 'Leche Alpura Pro baja en grasa deslactosada', name: 'Leche Alpura Pro baja en grasa deslactosada', quantityGrams: null, quantityText: null, macroBasis: 'per_portion', macroStatus: 'estimado', macroSource: 'opencode_estimado', macros: { energyKcal: 111, proteinG: 9, carbohydrateG: 12, fatG: 3 } },
        { sourceText: 'Gold Standard Whey chocolate', name: 'Gold Standard Whey chocolate', quantityGrams: null, quantityText: null, macroBasis: 'per_portion', macroStatus: 'estimado', macroSource: 'opencode_estimado', macros: { energyKcal: 117, proteinG: 24, carbohydrateG: 3, fatG: 1 } },
      ],
    }) }],
  ];
  const requests = [];
  const requestOpenCode = async (method, path, body) => {
    if (method === 'POST' && path === '/session') return { status: 200, data: { id: 'ses_foodFlowTest123' } };
    if (method === 'POST' && path.endsWith('/message')) {
      requests.push(body);
      return { status: 200, data: { parts: replies.shift() } };
    }
    throw new Error(`Unexpected OpenCode request: ${method} ${path}`);
  };
  const responseBody = await new Promise((resolve) => saveFoodEntry({
    response: {}, data: { fecha: '2026-10-22', descripcion: description, requestId: '8e4d53e9-4268-4b45-8b12-1b510e8db22e', timezone: 'UTC' },
    userId: 999991, dbQuery, textSql: (value) => `'${String(value).replace(/'/g, "''")}'`, json: (_response, _status, body) => resolve(body), now: () => new Date('2026-10-22T12:00:00Z'),
    requestOpenCode,
  }));

  assert.equal(responseBody.state, 'completado');
  assert.ok(statements.some((sql) => sql.includes("SELECT 'records';")));
  assert.ok(!statements.some((sql) => sql.includes('FOOD_PERSISTENCE_VERIFY_FAILED')));
  assert.equal(requests.length, 2);
  const originalContext = JSON.parse(requests[0].parts[0].text);
  assert.equal(originalContext.initialDescription, description);
  assert.equal(requests[0].tools.websearch, undefined);
  assert.equal(requests[1].tools.websearch, undefined);
  assert.equal(requests[1].tools.webfetch, undefined);
  const insert = statements.find((sql) => sql.includes('INSERT INTO registros_comida_items('));
  assert.match(insert, /'250 ml',null/i);
  assert.match(insert, /'31 g',31/i);
  assert.match(insert, /111,111,9,12,3\)/i);
});

for (const searchCompleted of [true, false]) test(`porciones pesadas: conserva gramos y reintenta solo sin búsqueda completada (${searchCompleted})`, async () => {
  const description = sausageEggDescription;
  // Macros en cero: valores sintéticos para probar el flujo, no datos nutricionales.
  const itemSpecs = [
    ['Salchicha Recreo Kit', '30 g', 30, 0, 0, 0, 0],
    ['Tortillas de maíz', '100 g (5 tortillas)', 100, 0, 0, 0, 0],
    ['Huevo revuelto cocido (6 claras, 2 yemas)', '205 g', 205, 0, 0, 0, 0],
  ];
  let savedItems = [];
  const statements = [];
  const measurements = { db: [], openCode: [] };
  const elapsedMs = (startedAt) => Number((performance.now() - startedAt).toFixed(2));
  let committed = false;
  const dbQuery = async (sql) => {
    const startedAt = performance.now();
    const category = sql.includes("SELECT 'timezone';") ? 'initial' : sql.includes("SELECT 'records';") ? 'readback'
      : sql.includes('INSERT INTO registros_comidas(usuario_id') ? 'draft_write' : sql.includes('COMMIT') ? 'commit' : 'other';
    try {
      statements.push(sql);
      if (sql.includes("SELECT 'timezone';")) return 'timezone\nUTC\ndraftDate\nprior';
      if (sql.includes('INSERT INTO registros_comidas(usuario_id')) return `550\n${JSON.stringify({ state: 'borrador_chat', fecha: '2026-11-04', description, question: null, targetEntryId: null })}`;
      if (sql.includes('SELECT session_id FROM sesiones_comidas_opencode')) return '';
      if (sql.includes('SELECT JSON_OBJECT(\'role\',role,\'content\',contenido)') && !sql.includes("SELECT 'records';")) return '';
      if (sql.includes("SELECT 'records';")) return committed ? [
        'records', JSON.stringify({ id: '550', fecha: '2026-11-04', createdAt: '2026-11-04T12:00:00Z', state: 'completado', description }),
        'items', ...savedItems.map((item) => JSON.stringify({ entryId: '550', ...item })), 'clarifications', 'messages',
      ].join('\n') : 'records\nitems\nclarifications';
      if (sql.includes('COMMIT')) {
        savedItems = insertedFoodRows(sql).map((row, index) => {
          return { itemId: String(index + 1), name: row.nombre_alimento, quantity: row.cantidad_texto,
            quantityGrams: row.cantidad_g, basis: row.base_macros, energyKcal: row.energia_kcal,
            proteinG: row.proteina_g, carbohydrateG: row.carbohidratos_g, fatG: row.grasa_g,
            macroStatus: row.estado_macros, macroSource: row.fuente_macros };
        });
        committed = true;
        return '';
      }
      return '';
    } finally {
      measurements.db.push({ category, durationMs: elapsedMs(startedAt) });
    }
  };
  let analysisCalls = 0;
  const requestOpenCode = async (method, path, body) => {
    const startedAt = performance.now();
    try {
      if (method === 'POST' && path === '/session') return { status: 200, data: { id: 'ses_foodQuickEntryTest' } };
      if (method === 'POST' && path.endsWith('/message')) {
        analysisCalls += 1;
        const context = JSON.parse(body.parts[0].text);
        assert.equal(context.description, sausageEggDescription);
        assert.notEqual(context.genericEstimateApproved, true);
        if (analysisCalls === 1) {
          assert.equal(context.foodIdentificationFirstPass, true);
          assert.equal(body.tools.websearch, undefined);
          return { status: 200, data: { parts: [{ type: 'text', text: JSON.stringify({
            action: 'new', targetEntryId: null, clarificationQuestion: null,
            items: itemSpecs.map(([name, quantity]) => ({
              sourceText: name, name, quantityText: quantity, quantityGrams: null, macroBasis: 'per_100g',
              macroStatus: 'pendiente', macroSource: 'pendiente', sourceName: null, sourceUrl: null, sourceQuote: null,
              macros: { energyKcal: null, proteinG: null, carbohydrateG: null, fatG: null },
            })),
          }) }] } };
        }
        assert.notEqual(context.foodIdentificationFirstPass, true);
        assert.equal(body.tools.websearch, true);
        if (analysisCalls === 2 && !searchCompleted) {
          return { status: 200, data: { parts: [{ type: 'text', text: JSON.stringify({
            action: 'new', targetEntryId: null, clarificationQuestion: null,
            items: itemSpecs.map(([name, quantity, quantityGrams, energyKcal, proteinG, carbohydrateG, fatG]) => ({
              sourceText: name, name, quantityText: quantity, quantityGrams, macroBasis: 'per_100g',
              macroStatus: 'estimado', macroSource: 'opencode_estimado',
              sourceName: null, sourceUrl: null, sourceQuote: null,
              macros: { energyKcal, proteinG, carbohydrateG, fatG },
            })),
          }) }] } };
        }
        return { status: 200, data: { parts: [{ type: 'text', text: JSON.stringify({
          action: 'new', targetEntryId: null, clarificationQuestion: null,
          items: itemSpecs.map(([name, quantity, quantityGrams, energyKcal, proteinG, carbohydrateG, fatG]) => ({
            sourceText: name, name, quantityText: quantity, quantityGrams, macroBasis: 'per_100g', macroStatus: 'estimado', macroSource: 'opencode_estimado',
            sourceName: null, sourceUrl: null, sourceQuote: null,
            macros: { energyKcal, proteinG, carbohydrateG, fatG },
          })),
        }) }, { type: 'tool', name: 'websearch', state: { status: 'completed' } }] } };
      }
      if (method === 'DELETE') return { status: 204, data: {} };
      throw new Error(`Unexpected OpenCode request: ${method} ${path}`);
    } finally {
      measurements.openCode.push({ method, path, durationMs: elapsedMs(startedAt) });
    }
  };
  const flowStartedAt = performance.now();
  const responseBody = await new Promise((resolve) => saveFoodEntry({
    response: {}, data: { fecha: '2026-11-04', descripcion: description, requestId: '8e4d53e9-4268-4b45-8b12-1b510e8db230', timezone: 'UTC' },
    userId: 999991, dbQuery, textSql: (value) => value == null ? 'NULL' : `CONVERT(0x${Buffer.from(String(value)).toString('hex')} USING utf8mb4)`, json: (_response, _status, body) => resolve(body), now: () => new Date('2026-11-04T12:00:00Z'),
    requestOpenCode,
  }));

  assert.equal(responseBody.state, 'completado');
  assert.equal(analysisCalls, searchCompleted ? 2 : 3);
  assert.equal(responseBody.records[0].items.length, 3);
  assert.deepEqual(responseBody.records[0].items.map(({ name, quantityGrams }) => [name, quantityGrams]), [
    ['Salchicha Recreo Kit', 30], ['Tortillas de maíz', 100], ['Huevo revuelto cocido (6 claras, 2 yemas)', 205],
  ]);
  assert.ok(statements.some((sql) => sql.includes('INSERT INTO registros_comida_items(')));
  assert.deepEqual(Object.keys(responseBody.records[0].items[0]).filter((key) => /Kcal$|G$/.test(key)).sort(), ['carbohydrateG', 'energyKcal', 'fatG', 'proteinG']);
  assert.ok(statements.every((sql) => !sql.includes('analisis_progreso_eventos')), 'El progreso de comidas debe permanecer en memoria, sin escrituras MySQL');
  assert.ok(measurements.db.some(({ category }) => category === 'commit'));
  assert.ok(measurements.db.some(({ category }) => category === 'readback'));
  console.log(JSON.stringify({
    measurement: 'food-entry-mocked-flow', totalMs: elapsedMs(flowStartedAt),
    db: { calls: measurements.db.length, totalMs: Number(measurements.db.reduce((total, call) => total + call.durationMs, 0).toFixed(2)), callsByStage: measurements.db },
    openCode: { calls: measurements.openCode.length, prompts: analysisCalls, totalMs: Number(measurements.openCode.reduce((total, call) => total + call.durationMs, 0).toFixed(2)), callsByOperation: measurements.openCode },
    note: 'DB/OpenCode simulados; las duraciones no representan latencia de producción.',
  }));
});

for (const failReadback of [false, true]) test(`historial sin modelo y confirmación guardada con fallo de lectura=${failReadback}`, async () => {
  const description = 'Pollo 200 g; Arroz 100 g';
  const statements = [];
  const known = [
    { name: 'Pollo', grams: 100, energyKcal: 160, proteinG: 20, carbohydrateG: 20, fatG: 0 },
    { name: 'Arroz', grams: 100, energyKcal: 130, proteinG: 2, carbohydrateG: 26, fatG: 2 },
  ].map((food) => ({ ...food, macroStatus: 'declarado', macroSource: 'declarado_usuario' }));
  let savedItems = [];
  let completed = false;
  let modelCalls = 0;
  let result;
  await saveFoodEntry({
    userId: '999995', response: {},
    data: { descripcion: description, fecha: '2026-11-10', timezone: 'UTC', requestId: '123e4567-e89b-42d3-a456-426614174005' },
    now: () => new Date('2026-11-10T12:00:00Z'),
    textSql: (value) => value == null ? 'NULL' : `CONVERT(0x${Buffer.from(String(value)).toString('hex')} USING utf8mb4)`,
    json: (_response, status, body) => { result = { status, ...body }; },
    requestOpenCode: async () => { modelCalls += 1; throw new Error('No debe llamarse al modelo para coincidencias completas'); },
    dbQuery: async (sql) => {
      statements.push(sql);
      if (sql.includes("SELECT 'timezone';")) return 'timezone\nUTC\ndraftDate\nprior';
      if (sql.includes('INSERT INTO registros_comidas(usuario_id')) return `555\n${JSON.stringify({ state: 'borrador_chat', fecha: '2026-11-10', description, question: null, targetEntryId: null })}`;
      if (sql.includes("JSON_OBJECT('name',i.nombre_alimento,'grams'")) return known.map((food) => JSON.stringify(food)).join('\n');
      if (sql.includes("SELECT 'records';")) {
        assert.ok(completed, 'El atajo no necesita consultar las comidas del día antes de guardar');
        if (failReadback) throw new Error('simulated_readback_failure');
        return ['records', JSON.stringify({ id: '555', state: 'completado', fecha: '2026-11-10' }),
          'items', ...savedItems.map((item) => JSON.stringify(item)), 'clarifications', 'messages',
          JSON.stringify({ role: 'assistant', content: 'Guardado' })].join('\n');
      }
      if (sql.includes('COMMIT')) {
        completed = true;
        savedItems = insertedFoodRows(sql).map((row, i) => ({ entryId: '555', itemId: String(i + 1), name: row.nombre_alimento,
          quantityGrams: row.cantidad_g, energyKcal: row.energia_kcal, proteinG: row.proteina_g,
          carbohydrateG: row.carbohidratos_g, fatG: row.grasa_g }));
      }
      return '';
    },
  });
  assert.equal(result.status, 200);
  assert.equal(result.state, 'completado');
  assert.equal(modelCalls, 0);
  if (failReadback) {
    assert.equal(result.refreshRequired, true);
    assert.equal(result.fecha, '2026-11-10');
    assert.equal(result.entryId, '555');
    assert.equal(result.requestId, '123e4567-e89b-42d3-a456-426614174005');
    assert.match(result.message, /no es necesario reenviar/);
    return;
  }
  assert.deepEqual(result.records[0].items.map(({ quantityGrams, energyKcal }) => [quantityGrams, energyKcal]), [[200, 320], [100, 130]]);
  assert.deepEqual(result.messages, [{ role: 'assistant', content: 'Guardado' }]);
  assert.equal(statements.filter((sql) => sql.includes("SELECT 'records';")).length, 1);
  const commit = statements.find((sql) => sql.includes('COMMIT'));
  assert.match(commit, /INTO @food_energia_kcal,@food_energia_449_kcal,@food_proteina_g,@food_carbohidratos_g,@food_grasa_g FROM registros_comida_items/);
  assert.equal((commit.match(/FROM registros_comida_items WHERE registro_comida_id=555/g) || []).length, 2, 'Un borrado y una lectura agregada de los alimentos');
});

test('limpieza de sesión limita espera y conserva la referencia si falla', async () => {
  const queries = [];
  await assert.rejects(deleteFoodOpenCodeSession({
    userId: '999994',
    dbQuery: async (sql) => { queries.push(sql); return 'ses_cleanup_test'; },
    requestOpenCode: async (method, endpoint, body, timeoutMs) => {
      assert.equal(method, 'DELETE');
      assert.equal(timeoutMs, 5000);
      throw Object.assign(new Error('timeout'), { code: 'TIMEOUT' });
    },
  }), { code: 'TIMEOUT' });
  assert.equal(queries.length, 1, 'No debe borrar la referencia MySQL si falla el DELETE remoto');
});

test('analiza salchicha, tortillas y huevo con OpenCode real sin guardar comidas', {
  skip: process.env.NUTRI_TEST_REAL_EGG_ANALYSIS !== '1', timeout: 660000,
}, async () => {
  const created = await openCodeRequest('POST', '/session', {
    title: 'Diagnóstico de análisis de comida, sin registro',
    permission: [{ permission: '*', pattern: '*', action: 'deny' }],
    metadata: { diagnosticOnly: true },
  });
  assert.ok(created.status >= 200 && created.status < 300);
  const sessionId = created.data?.id;
  assert.match(sessionId || '', /^ses_[A-Za-z0-9_-]{4,120}$/);
  const startedAt = performance.now();
  try {
    const parts = await requestFoodDescription({ sessionId, description: sausageEggDescription, genericEstimateApproved: true });
    const reply = parseFoodReply(parts);
    console.log(JSON.stringify({ measurement: 'food-analysis-real-opencode', description: sausageEggDescription,
      durationMs: Number((performance.now() - startedAt).toFixed(2)), response: reply,
      note: 'Análisis real; sin conexión MySQL ni guardado de comida. Macros no verificados independientemente.' }));
    const items = normalizeFoodReply(reply).items;
    const egg = items.find((item) => /huevo/i.test(item.name));
    assert.ok(egg, 'La respuesta debe identificar el huevo; revisar la respuesta real si pidió aclaración');
    assert.equal(egg.quantityGrams, 235 - 30, 'El modelo debe restar la salchicha sin recibir el resultado en el mensaje');
    assert.equal(items.find((item) => /salchicha/i.test(item.name))?.quantityGrams, 30);
    assert.equal(items.find((item) => /tortilla/i.test(item.name))?.quantityGrams, 100);
    if (!reply.clarificationQuestion) for (const item of items) assert.deepEqual(foodItemIssues(item), []);
  } finally {
    const deleted = await openCodeRequest('DELETE', `/session/${encodeURIComponent(sessionId)}`);
    assert.ok((deleted.status >= 200 && deleted.status < 300) || deleted.status === 404, 'No se pudo limpiar la sesión de diagnóstico');
  }
});

test('guarda el formato completo declarado sin crear ni consultar una sesión OpenCode', async () => {
  const description = 'Yogur natural | cantidad consumida: 150 g | 135 kcal; 15 g proteína; 9 g carbohidratos; 4 g grasa';
  const statements = [];
  let committed = false;
  const dbQuery = async (sql) => {
    statements.push(sql);
    if (sql.includes("SELECT 'timezone';")) return 'timezone\nUTC\ndraftDate\nprior';
    if (sql.includes('INSERT INTO registros_comidas(usuario_id')) return `502\n${JSON.stringify({ state: 'borrador_chat', fecha: '2026-10-22', description, question: null, targetEntryId: null })}`;
    if (sql.includes('SELECT JSON_OBJECT(\'role\',role,\'content\',contenido)') && !sql.includes("SELECT 'records';")) return '';
    if (sql.includes("SELECT 'records';")) return committed ? [
      'records', JSON.stringify({ id: '502', fecha: '2026-10-22', createdAt: '2026-10-22T12:00:00Z', state: 'completado', description }),
      'items', JSON.stringify({
      entryId: '502', itemId: '900', sourceText: '150 g de Yogur natural', name: 'Yogur natural', quantity: '150 g', quantityGrams: 150,
      basis: 'per_portion', energyKcal: 135, proteinG: 15, carbohydrateG: 9, fatG: 4,
      macroStatus: 'declarado', macroSource: 'declarado_usuario', sourceName: null, sourceUrl: null, sourceQuote: null,
       }), 'clarifications', 'messages',
    ].join('\n') : 'records\nitems\nclarifications';
    if (sql.includes('COMMIT')) { committed = true; return ''; }
    return '';
  };
  const responseBody = await new Promise((resolve) => saveFoodEntry({
    response: {}, data: { fecha: '2026-10-22', descripcion: description, requestId: '8e4d53e9-4268-4b45-8b12-1b510e8db22f', timezone: 'UTC' },
    userId: 999991, dbQuery, textSql: (value) => `'${String(value).replace(/'/g, "''")}'`, json: (_response, _status, body) => resolve(body), now: () => new Date('2026-10-22T12:00:00Z'),
    requestOpenCode: async () => { throw new Error('OpenCode must not be called for fully declared data'); },
  }));
  assert.equal(responseBody.state, 'completado');
  assert.ok(statements.some((sql) => sql.includes("'declarado_usuario'")));
  assert.equal(statements.filter((sql) => sql.includes("SELECT 'records';")).length, 1);
});

test('reutiliza macros del alimento referenciado y los escala a la cantidad nueva', () => {
  const item = { name: 'Pollo asado', quantityGrams: 60, quantityText: '60 g', macroBasis: 'per_portion', macros: {} };
  const source = { itemId: '41', name: 'Pollo asado', quantityGrams: 100, energyKcal: 165, proteinG: 31, carbohydrateG: 0, fatG: 3.6, macroStatus: 'declarado', macroSource: 'webfetch', sourceName: 'USDA', sourceUrl: 'https://fdc.nal.usda.gov/food/1', sourceQuote: 'Datos por porción.' };
  const [reused] = applyFoodMacroReferences([item], [source]);
  assert.deepEqual(reused.macros, { energyKcal: 99, proteinG: 18.6, carbohydrateG: 0, fatG: 2.16 });
  assert.equal(reused.macroSource, 'webfetch');
  assert.equal(reused.sourceUrl, source.sourceUrl);
  assert.equal(reused.referenceMacrosReused, true);
  const [ambiguous] = applyFoodMacroReferences([item], [source, { ...source, itemId: '42', energyKcal: 160 }]);
  assert.equal(ambiguous.referenceMacrosReused, undefined);
  const [missingQuantity] = applyFoodMacroReferences([{ name: 'Pollo asado', quantityGrams: null }], [source]);
  assert.equal(missingQuantity.referenceSourceMatched, true);
  assert.equal(missingQuantity.referenceMacrosReused, undefined);
  assert.deepEqual(parseFoodReferenceTime('60 g de pollo como el de las 4pm a las 7pm').time.hours, [16]);
  assert.deepEqual(parseFoodReferenceTime('60 g de pollo como el de las 4pm a las 7pm').withoutReferenceTime, '60 g de pollo como el de las a las 7pm');
});

test('usa Open Food Facts solo para producto exacto con macros por 100 g completos', async () => {
  let requested;
  const product = await findOpenFoodFactsProduct('Yogur Griego Natural', {
    fetchImpl: async (url, options) => {
      requested = { url, options };
      return { ok: true, json: async () => ({ hits: [{
        code: '12345678', product_name: 'Yogur Griego Natural', nutriments: {
          'energy-kcal_100g': 89, proteins_100g: 9, carbohydrates_100g: 4, fat_100g: 3,
        },
      }] }) };
    },
  });
  assert.equal(requested.url, 'https://search.openfoodfacts.org/search');
  assert.equal(requested.options.method, 'POST');
  assert.equal(JSON.parse(requested.options.body).q, '"Yogur Griego Natural"');
  assert.equal(requested.options.headers['user-agent'], 'NutriApp/1.0 (food nutrition lookup)');
  assert.equal(product.sourceName, 'Open Food Facts (dato colaborativo)');
  assert.equal(product.macroSource, 'openfoodfacts');
  assert.equal(product.macroBasis, 'per_100g');
  assert.deepEqual(product.macros, { energyKcal: 89, proteinG: 9, carbohydrateG: 4, fatG: 3 });
  assert.equal(await findOpenFoodFactsProduct('Kefir Natural', {
    fetchImpl: async () => ({ ok: true, json: async () => ({ hits: [
      { code: '12345678', product_name: 'Kefir Natural', brands: 'Marca A', nutriments: { 'energy-kcal_100g': 89, proteins_100g: 9, carbohydrates_100g: 4, fat_100g: 3 } },
      { code: '87654321', product_name: 'Kefir Natural', brands: 'Marca B', nutriments: { 'energy-kcal_100g': 110, proteins_100g: 7, carbohydrates_100g: 5, fat_100g: 6 } },
    ] }) }),
  }), null);
  assert.equal(await findOpenFoodFactsProduct('Yogur', {
    fetchImpl: async () => ({ ok: true, json: async () => ({ hits: [{
      code: '12345678', product_name: 'Yogur Griego Natural', nutriments: {
        'energy-kcal_100g': 89, proteins_100g: 9, carbohydrates_100g: 4, fat_100g: 3,
      },
    }] }) }),
  }), null);
});

test('comparte una consulta Open Food Facts concurrente para el mismo alimento', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    await new Promise((resolve) => setImmediate(resolve));
    return { ok: true, json: async () => ({ hits: [] }) };
  };
  const name = 'Alimento sin coincidencia concurrente 2026';
  const results = await Promise.all([
    findOpenFoodFactsProduct(name, { fetchImpl }),
    findOpenFoodFactsProduct(name, { fetchImpl }),
  ]);
  assert.deepEqual(results, [null, null]);
  assert.equal(calls, 1);
});

test('usa USDA para una coincidencia genérica exacta y rechaza variantes ambiguas', async () => {
  const food = { fdcId: 123, description: 'Cooked rice', foodNutrients: [
    { nutrientId: 1008, value: 130 }, { nutrientId: 1003, value: 2.7 },
    { nutrientId: 1005, value: 28 }, { nutrientId: 1004, value: 0.3 },
  ] };
  let requestedUrl;
  const found = await findUsdaFood('Cooked rice', {
    apiKey: 'test-only', fetchImpl: async (url) => {
      requestedUrl = new URL(url);
      return { ok: true, json: async () => ({ foods: [food] }) };
    },
  });
  assert.equal(requestedUrl.hostname, 'api.nal.usda.gov');
  assert.equal(requestedUrl.searchParams.get('api_key'), 'test-only');
  assert.equal(found.sourceName, 'USDA FoodData Central');
  assert.equal(found.macroSource, 'usda_fdc');
  assert.equal(found.macroBasis, 'per_100g');
  assert.deepEqual(found.macros, { energyKcal: 130, proteinG: 2.7, carbohydrateG: 28, fatG: 0.3 });
  assert.equal(await findUsdaFood('Cooked rice', {
    apiKey: 'test-only', fetchImpl: async () => ({ ok: true, json: async () => ({ foods: [food, { ...food, fdcId: 456, foodNutrients: food.foodNutrients.map((nutrient) => nutrient.nutrientId === 1008 ? { ...nutrient, value: 140 } : nutrient) }] }) }),
  }), null);
});

test('registra comidas con respuestas reales de OpenCode y MySQL simulado', { skip: process.env.NUTRI_TEST_OPENCODE_LIVE !== '1' }, async () => {
  const milkWheyCase = process.env.NUTRI_TEST_OPENCODE_CASE === 'milk-whey';
  const bonelessRepro = process.env.NUTRI_TEST_OPENCODE_CASE === 'boneless-repro';
  const bonelessBatch = process.env.NUTRI_TEST_OPENCODE_CASE === 'boneless-batch';
  const meals = bonelessBatch ? [
    ['Puré, spaghetti con queso y boneless 1', '', ''],
    ['Puré, spaghetti con queso y boneless 2', '', ''],
    ['Puré, spaghetti con queso y boneless 3', '', ''],
    ['Puré, spaghetti con queso y boneless 4', '', ''],
    ['Puré, spaghetti con queso y boneless 5', '', ''],
  ] : bonelessRepro ? [
    ['Puré de papa, spaghetti con queso y boneless', '', ''],
  ] : milkWheyCase ? [
    ['Leche Alpura Pro y proteína ON Gold Nutrition', 'leche Alpura Pro', 'Optimum Nutrition Gold Standard 100% Whey'],
  ] : [
    ['Avena con yogur', 'Yogur griego natural de etiqueta', 'avena genérica'],
    ['Tacos de pollo', 'Tortillas de maíz de etiqueta', 'pechuga de pollo genérica'],
    ['Sándwich de atún', 'Pan integral de etiqueta', 'atún genérico escurrido'],
    ['Licuado de plátano', 'Leche alta en proteína de etiqueta', 'plátano genérico'],
    ['Ensalada con garbanzo', 'Aderezo de etiqueta', 'garbanzos genéricos cocidos'],
    ['Arroz con huevo', 'Salsa de tomate de etiqueta', 'arroz cocido'],
    ['Pasta con queso', 'Pasta integral de etiqueta', 'queso fresco genérico'],
    ['Quesadillas', 'Tortillas de harina de etiqueta', 'queso Oaxaca genérico'],
    ['Bowl de carne', 'Frijoles refritos de etiqueta', 'carne de res genérica'],
    ['Hotcakes', 'Mezcla para hotcakes de etiqueta', 'huevo genérico'],
    ['Tostadas de tinga', 'Tostadas horneadas de etiqueta', 'pollo deshebrado genérico'],
    ['Sopa de lentejas', 'Caldo envasado de etiqueta', 'lentejas genéricas cocidas'],
    ['Papa con requesón', 'Requesón de etiqueta', 'papa genérica cocida'],
    ['Cereal con leche', 'Cereal integral de etiqueta', 'leche genérica'],
    ['Burrito de frijol', 'Tortilla integral de etiqueta', 'frijoles bayos genéricos'],
    ['Salmón con quinoa', 'Quinoa envasada de etiqueta', 'salmón genérico cocido'],
    ['Ensalada de pasta', 'Mayonesa ligera de etiqueta', 'pasta genérica cocida'],
    ['Molletes', 'Bolillo integral de etiqueta', 'frijoles negros genéricos'],
    ['Yogur con fruta', 'Yogur alto en proteína de etiqueta', 'fresas genéricas'],
    ['Wrap de pavo', 'Tortilla de nopal de etiqueta', 'pechuga de pavo genérica'],
  ];
  const startIndex = Math.min(9, Math.max(0, Number.parseInt(process.env.NUTRI_TEST_OPENCODE_START || '0', 10) || 0));
  const endIndex = Math.min(10, Math.max(startIndex + 1, Number.parseInt(process.env.NUTRI_TEST_OPENCODE_END || '10', 10) || 10));
  const messageLimit = Math.min(bonelessBatch ? 20 : 10, Math.max(1, Number.parseInt(process.env.NUTRI_TEST_OPENCODE_LIMIT || (bonelessBatch ? '20' : '10'), 10) || 10));
  let realMessageCalls = 0;
  let reproStatus = null;
  const reproResults = [];
  const savedMeals = [];
  const failures = [];
  for (const [offset, [meal, packaged, generic]] of meals.slice(startIndex, endIndex).entries()) {
    if (realMessageCalls >= messageLimit) break;
    const index = startIndex + offset;
    const entryId = String(600 + index);
    const protein = 5 + index % 8, carbohydrate = 15 + index % 9, fat = 2 + index % 5;
    const energy = 4 * protein + 4 * carbohydrate + 9 * fat;
    const description = bonelessBatch
      ? [
        '51g puré de papa, 90g spaghetti con queso (no sé cuánto de queso calcula), 179g estilo boneless',
        '65g puré de papa, 100g spaghetti con queso (no sé cuánto de queso calcula), 160g boneless',
        '80g puré de papa, 120g pasta con queso (no sé cuánto de queso calcula), 150g boneless estilo búfalo',
        '55g de puré de papa, 110g de spaghetti con queso (cantidad de queso desconocida), 175g de boneless',
        '70g puré de papa, 95g spaghetti con queso (no sé el gramaje del queso), 185g boneless de pollo',
      ][index]
      : bonelessRepro
      ? '51g puré de papa, 90g spagetti con queso (no sé cuánto de queso calcula),179g estilo boneless traza'
      : milkWheyCase
      ? `${meal}: 250 ml de leche Alpura Pro y 31 g de proteína Optimum Nutrition Gold Standard 100% Whey (ON). Fecha 2026-10-22.`
      : `${meal}: 100 g de ${packaged}; etiqueta sintética declarada para esta prueba por 100 g: ${energy} kcal, ${protein} g proteína, ${carbohydrate} g carbohidratos, ${fat} g grasa. Además 100 g de ${generic}, cocido.${index === 5 ? ' Además 50 g de huevo cocido.' : ''} Fecha 2026-10-22.`;
    const clarificationReply = (pendingQuestion) => {
      const question = String(pendingQuestion || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
      if (/confirmas registrar esta comida en el día nutricional seleccionado/.test(question)) return 'Sí';
      if (/(cuantos|cantidad|gramos|mililitros|porcion)/.test(question)) return milkWheyCase
        ? `Confirmo 250 ml de leche Alpura Pro y 31 g de proteína Optimum Nutrition Gold Standard 100% Whey (ON).`
        : `Son 100 g de ${packaged} y 100 g de ${generic}${index === 5 ? ' y 50 g de huevo cocido' : ''}.`;
      if (/(preparacion|coccion|crudo|cocido)/.test(question)) return `${generic} esta cocido; ${packaged} es un producto envasado.`;
      if (/(etiqueta|macro|caloria|nutriente)/.test(question)) return milkWheyCase
        ? 'No tengo una foto ni datos de etiqueta, ni se indicó variante o sabor. Usa una fuente que coincida con el producto; si no hay una, estima y etiqueta los macros como estimados.'
        : `La etiqueta de ${packaged} es sintetica para esta prueba: ${energy} kcal, ${protein} g de proteina, ${carbohydrate} g de carbohidratos y ${fat} g de grasa por 100 g.`;
      if (/(marca|variante|producto|identifica|sabor)/.test(question)) return milkWheyCase
        ? 'Solo conozco los nombres Alpura Pro y ON Gold Nutrition; no se indicó variante de leche ni sabor de proteína.'
        : `${packaged} es una etiqueta ficticia de prueba, no una marca real; ${generic} es generico y esta cocido.`;
      return milkWheyCase
        ? 'Confirmo únicamente 250 ml de leche Alpura Pro y 31 g de proteína Optimum Nutrition Gold Standard 100% Whey (ON). No tengo variante, sabor ni etiqueta; consulta una fuente coincidente o marca los valores típicos como estimados.'
        : `Es ${meal}: 100 g de ${packaged} con la etiqueta sintetica indicada y 100 g de ${generic} cocido${index === 5 ? ' y 50 g de huevo cocido' : ''}. No tengo otros datos; estima solo lo que sea razonable y marca la estimacion.`;
    };
    const interactions = [];
    let draftExists = false, draftDate = '2026-10-22', question = null, completed = false, storedSession = '', currentSession = '';
    let storedItems = [];
    const textSql = (value) => value == null ? 'NULL' : `CONVERT(0x${Buffer.from(String(value)).toString('hex')} USING utf8mb4)`;
    const dbQuery = async (sql) => {
      if (sql.includes("SELECT 'timezone';")) return ['timezone', 'UTC', 'draftDate', draftExists ? draftDate : '', 'prior'].join('\n');
      if (sql.includes('INSERT INTO registros_comidas(usuario_id')) {
        draftExists = true;
        return `${entryId}\n${JSON.stringify({ state: completed ? 'completado' : 'borrador_chat', fecha: draftDate, description, question, targetEntryId: null })}`;
      }
      for (const match of sql.matchAll(/INSERT INTO registros_comida_interacciones\(registro_comida_id,role,contenido\) (?:VALUES \(|SELECT )(\d+),CONVERT\(0x([a-f\d]*) USING utf8mb4\),CONVERT\(0x([a-f\d]*) USING utf8mb4\)/gi)) {
        interactions.push({ role: Buffer.from(match[2], 'hex').toString(), content: Buffer.from(match[3], 'hex').toString() });
      }
      const pendingQuestion = sql.match(/pregunta_pendiente=CONVERT\(0x([a-f\d]+) USING utf8mb4\)/i);
      if (pendingQuestion) question = Buffer.from(pendingQuestion[1], 'hex').toString();
      const changedDate = sql.match(/UPDATE registros_comidas SET fecha_consumo=CONVERT\(0x([a-f\d]+) USING utf8mb4\)/i);
      if (changedDate) draftDate = Buffer.from(changedDate[1], 'hex').toString();
      if (/UPDATE registros_comidas SET estado='completado'/.test(sql)) { completed = true; question = null; }
      if (sql.includes('DELETE FROM registros_comida_items')) storedItems = insertedFoodRows(sql);
      const savedItems = storedItems.map((row, index) => ({
        entryId, itemId: String(index + 1), sourceText: row.fragmento_original, name: row.nombre_alimento,
        quantity: row.cantidad_texto, quantityGrams: row.cantidad_g, basis: row.base_macros,
        energyKcal: row.energia_kcal, proteinG: row.proteina_g, carbohydrateG: row.carbohidratos_g,
        fatG: row.grasa_g, macroStatus: row.estado_macros, macroSource: row.fuente_macros,
        sourceName: row.nombre_fuente_web, sourceUrl: row.url_fuente_web, sourceQuote: row.cita_fuente,
      }));
      if (sql.includes("SELECT 'records';")) return [
        'records', ...(completed ? [JSON.stringify({ id: entryId, fecha: draftDate, createdAt: `${draftDate}T12:00:00Z`, state: 'completado', description })] : []),
        'items', ...(completed ? savedItems.map((item) => JSON.stringify(item)) : []), 'clarifications',
        ...(sql.includes("SELECT 'messages';") ? ['messages', ...interactions.map((message) => JSON.stringify(message))] : []),
      ].join('\n');
      if (sql.includes("JSON_OBJECT('sourceText',i.fragmento_original")) return savedItems.map((item) => JSON.stringify({
        sourceText: item.sourceText, name: item.name, quantityText: item.quantity, quantityGrams: item.quantityGrams,
        macroBasis: item.basis, macroStatus: item.macroStatus, macroSource: item.macroSource,
        sourceName: item.sourceName, sourceUrl: item.sourceUrl, sourceQuote: item.sourceQuote,
        macros: { energyKcal: item.energyKcal, proteinG: item.proteinG, carbohydrateG: item.carbohydrateG, fatG: item.fatG },
      })).join('\n');
      if (sql.includes('SELECT zona_horaria')) return 'UTC';
      if (sql.includes('SELECT DATE_FORMAT(fecha_consumo')) return draftExists ? draftDate : '';
      if (sql.includes("SELECT JSON_OBJECT('entryId',e.id")) return '';
      if (sql.includes("SELECT JSON_OBJECT('state',estado")) return JSON.stringify({ state: completed ? 'completado' : 'borrador_chat', fecha: draftDate, description, question, targetEntryId: null });
      if (sql.includes('SELECT session_id FROM sesiones_comidas_opencode')) return storedSession;
      if (sql.includes('INSERT INTO sesiones_comidas_opencode')) { storedSession = currentSession; return ''; }
      if (sql.includes('DELETE FROM sesiones_comidas_opencode')) { storedSession = ''; return ''; }
      if (sql.includes("JSON_OBJECT('role',role,'content',contenido)")) {
        const rows = sql.includes('ORDER BY id DESC LIMIT 1') ? interactions.slice(-1) : interactions;
        return rows.map((message) => JSON.stringify(message)).join('\n');
      }
      if (sql.includes("JSON_OBJECT('content',contenido)")) return interactions.filter(({ role }) => role === 'user').map(({ content }) => JSON.stringify({ content })).join('\n');
      if (sql.includes('COMMIT')) return '';
      return '';
    };
    const requestOpenCode = async (...args) => {
      if (args[0] === 'POST' && args[1] === '/session') {
        const result = await openCodeRequest(...args);
        currentSession = result.data?.id || '';
        return result;
      }
      if (args[0] === 'POST' && args[1].endsWith('/message')) {
        if (realMessageCalls >= messageLimit) throw new Error(`Se alcanzó el límite autorizado de ${messageLimit} mensajes reales a OpenCode.`);
        realMessageCalls += 1;
        const result = await openCodeRequest(...args);
        return result;
      }
      return openCodeRequest(...args);
    };
    const requestId = `8e4d53e9-4268-4b45-8b12-${String(index + 1).padStart(12, '0')}`;
    const userId = 2099980 + index;
    let result, lastQuestion = '';
    try {
      for (let turn = 0; turn < (bonelessRepro || bonelessBatch ? 1 : 5) && realMessageCalls < messageLimit && result?.state !== 'completado'; turn += 1) {
        const userReply = turn ? clarificationReply(result?.question) : description;
        await saveFoodEntry({ response: {}, data: { fecha: '2026-10-22', descripcion: userReply, requestId, timezone: 'UTC' },
          userId, dbQuery, textSql, json: (_response, status, body) => { result = { status, ...body }; }, requestOpenCode });
        if (bonelessRepro) reproStatus = result?.status;
        if (bonelessBatch) {
          reproResults.push({ status: result?.status, state: result?.state, question: result?.question });
          if (result?.state === 'requiere_aclaracion') {
            assert.match(result.question || '', /queso/i, `${meal}: debe aclarar la cantidad de queso`);
            break;
          }
          if (result?.status === 502) break;
          failures.push(`${meal}: no pidió aclaración por la cantidad de queso`);
          break;
        }
        if (result?.state === 'completado') {
          const expectedIngredients = bonelessRepro ? ['puré de papa', 'spaghetti', 'boneless'] : milkWheyCase ? ['Alpura Pro', 'Gold Standard'] : index === 5 ? [packaged, generic, 'huevo cocido'] : [packaged, generic];
          assert.ok(result.records[0].items.length >= expectedIngredients.length, `${meal}: devolvió ${result.records[0].items.length} de ${expectedIngredients.length} ingredientes esperados`);
          for (const ingredient of expectedIngredients) {
            const key = ingredient.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().match(/[a-z0-9]{4,}/)?.[0];
            assert.ok(result.records[0].items.some(({ name, sourceText }) => `${name} ${sourceText}`.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().includes(key)), `${meal}: OpenCode omitió ${key}`);
          }
          if (milkWheyCase) {
            const milk = result.records[0].items.find(({ name, sourceText }) => /alpura pro/i.test(`${name} ${sourceText}`));
            const whey = result.records[0].items.find(({ name, sourceText }) => /gold standard/i.test(`${name} ${sourceText}`));
            assert.match(milk.quantity, /250\s*ml/i);
            assert.equal(milk.quantityGrams, null);
            assert.equal(whey.quantityGrams, 31);
          }
          assert.ok(completed, `${meal}: la respuesta no coincide con el estado persistido`);
          savedMeals.push(meal);
          break;
        }
        if (bonelessRepro && result?.state === 'requiere_aclaracion') {
          assert.match(result.question || '', /queso/i, 'debe pedir la cantidad de queso sin asumirla');
          lastQuestion = result.question;
          break;
        }
        if (bonelessRepro && result?.status === 502) break;
        if (result?.state !== 'requiere_aclaracion' || !result.question) {
          failures.push(`${meal}: HTTP ${result?.status}, estado ${result?.state || 'sin respuesta'}, ${result?.error || result?.message || ''}; aclaración: ${lastQuestion}`);
          break;
        }
        lastQuestion = result.question;
        if (realMessageCalls >= messageLimit) { failures.push(`${meal}: quedó pendiente al alcanzar el límite de ${messageLimit} mensajes reales; última aclaración: ${lastQuestion}`); break; }
      }
      if (!completed && !bonelessRepro && !bonelessBatch && !failures.some((failure) => failure.startsWith(`${meal}:`))) failures.push(`${meal}: no se guardó tras sus aclaraciones; última: ${lastQuestion}`);
    } catch (error) {
      failures.push(`${meal}: ${error.message}`);
    } finally {
      if (storedSession) await deleteFoodOpenCodeSession({ userId, dbQuery, requestOpenCode });
    }
  }
  assert.deepEqual(failures, [], `Llamadas reales: ${realMessageCalls}/${messageLimit}; comidas guardadas: ${savedMeals.length}/${endIndex - startIndex}; fallos: ${failures.join(' | ')}`);
  if (bonelessRepro) {
    assert.equal(reproStatus, 200, `respuesta HTTP inesperada: ${reproStatus}`);
    assert.ok(realMessageCalls >= 1 && realMessageCalls <= 4, `se esperaban 1-4 mensajes, recibidos: ${realMessageCalls}`);
  } else if (bonelessBatch) {
    assert.equal(reproResults.length, 5, `se probaron ${reproResults.length} de 5 comidas; llamadas reales: ${realMessageCalls}/${messageLimit}`);
    reproResults.forEach((result, index) => {
      assert.equal(result.status, 200, `comida ${index + 1}: HTTP ${result.status}`);
      assert.equal(result.state, 'requiere_aclaracion', `comida ${index + 1}: el queso sin gramaje no debe darse por registrado`);
      assert.match(result.question || '', /queso/i, `comida ${index + 1}: debe aclarar la cantidad de queso`);
    });
  }
  else assert.equal(savedMeals.length, endIndex - startIndex, `solo se guardaron ${savedMeals.length} de ${endIndex - startIndex} comidas en ${realMessageCalls} llamadas reales`);
});
