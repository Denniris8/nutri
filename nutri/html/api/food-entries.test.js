const assert = require('node:assert/strict');
const test = require('node:test');
const { applyExplicitGrams, applyExplicitQuantities, applyOpenFoodFactsMacros, applyPreviewQuantityEdits, confirmedNutritionDateAnswer, foodItemIssues, getFoodEntryProgress, hasExplicitVolume, isGenericEstimatePermissionQuestion, needsSelectedNutritionDateConfirmation, numberVisibleFoodMeals, parseDeclaredFoodShortcut, pendingFoodItemSql, readPendingFoodDraft, repairEstimatedEnergy, reportFoodProgress, selectedNutritionDateAnswer, usedFoodWebSearch, validateFoodEntry } = require('./food-entries.js');

test('accepts confirmed teaspoon and tablespoon quantities without requiring grams', () => {
  for (const quantityText of ['1 cucharadita', 'una cucharadita', '2 cditas.', '1 cucharada', 'dos cucharadas', '2 cdas.', 'una pizca', '1 taza', 'un puñado', '2 piezas']) {
    assert.equal(hasExplicitVolume({ quantityGrams: null, quantityText }), true);
  }
});

test('food entry rejects control characters before starting its analysis', () => {
  const data = { fecha: '2026-12-14', descripcion: 'manzana\u0000', requestId: '123e4567-e89b-42d3-a456-426614174000', timezone: 'UTC' };
  assert.throws(() => validateFoodEntry(data), { status: 400 });
  assert.equal(validateFoodEntry({ ...data, descripcion: 'manzana\n y yogur' }).descripcion, 'manzana\n y yogur');
});

test('subtracts the weighed sausage from the egg total instead of reusing the sausage weight', () => {
  const description = '28g salchicha con pavo fud, 100g tortillas de maíz 5 tortillas, 240g huevo cocido menos el peso de la salchicha 6 claras 2 yemas';
  const items = [
    { name: 'Salchicha con pavo Fud', quantityGrams: 28, quantityText: '28 g' },
    { name: 'Tortillas de maíz', quantityGrams: 100, quantityText: '100 g' },
    { name: 'Huevo cocido (6 claras, 2 yemas)', quantityGrams: 28, quantityText: '28 g' },
  ];

  applyExplicitQuantities(items, description);

  assert.deepEqual(items.map(({ quantityGrams }) => quantityGrams), [28, 100, 212]);
  assert.equal(items[2].quantityText, '212 g');
});

test('pide el peso a restar si solo el modelo dio gramos para ese ingrediente', () => {
  const items = [{ name: 'Salchicha', quantityGrams: 28 }, { name: 'Huevo', quantityGrams: 240 }];
  applyExplicitQuantities(items, 'salchicha, 240g huevo menos el peso de la salchicha');
  assert.equal(items[1].quantityGrams, null);
  assert.match(items[1].deductionQuestion, /cuántos gramos de Salchicha/);
});

test('confirms a mismatched selected nutrition date only during 00:00-03:59', () => {
  assert.equal(needsSelectedNutritionDateConfirmation('2026-10-29', '2026-10-30', 0), true);
  assert.equal(needsSelectedNutritionDateConfirmation('2026-10-29', '2026-10-30', 239), true);
  assert.equal(needsSelectedNutritionDateConfirmation('2026-10-29', '2026-10-30', 0, true), false);
  assert.equal(needsSelectedNutritionDateConfirmation('2026-10-29', '2026-10-30', 240), false);
  assert.equal(needsSelectedNutritionDateConfirmation('2026-10-30', '2026-10-30', 60), false);
});

test('uses the suggested end-of-day time only when the selected-date confirmation is accepted', () => {
  const question = 'Ahora son las 1:00 a. m. del 30 de octubre y está seleccionado el día 29 de octubre de 2026. ¿Confirmas registrar esta comida en el día nutricional seleccionado (2026-10-29)? Para agregarla al balance de ese día, sugiero las 11:59:59 p. m.; confirma o indica otra hora. La fecha seleccionada determina dónde se suman los macros.';
  assert.deepEqual(selectedNutritionDateAnswer(question, 'Sí'), { confirmed: true, time: { hours: [23], minute: 59 }, lastSecond: true });
  assert.equal(selectedNutritionDateAnswer(question, 'No').declined, true);
  assert.equal(selectedNutritionDateAnswer(question, 'A las 8:30 p. m.').time.hours[0], 20);
  assert.deepEqual(selectedNutritionDateAnswer(question, 'A las 12:30 de la noche').time, { hours: [0], minute: 30, precision: 'minute' });
  assert.equal(selectedNutritionDateAnswer(question, 'A las 12 de la tarde').time.hours[0], 12);
  assert.equal(selectedNutritionDateAnswer(question, 'A las 11 de la noche').time.hours[0], 23);
  assert.deepEqual(selectedNutritionDateAnswer(question, '11:59:59 p. m.'), { confirmed: true, time: { hours: [23], minute: 59 }, lastSecond: true });
  assert.deepEqual(selectedNutritionDateAnswer(question, '23:59:59'), { confirmed: true, time: { hours: [23], minute: 59 }, lastSecond: true });
  for (const answer of ['A las 11:59:59 p. m.', 'A las 23:59:59', 'La hora es 23:59:59']) {
    assert.deepEqual(selectedNutritionDateAnswer(question, answer), { confirmed: true, time: { hours: [23], minute: 59 }, lastSecond: true });
  }
});

test('detects generic-macro permission questions so the server can resolve them automatically', () => {
  assert.equal(isGenericEstimatePermissionQuestion('¿Autorizas estimar los macros?'), true);
  assert.equal(isGenericEstimatePermissionQuestion('¿Quieres que use genéricos?'), true);
  assert.equal(isGenericEstimatePermissionQuestion('¿Cuántos gramos consumiste?'), false);
});

test('retains ordered food-progress stages so polling cannot skip them', () => {
  const userId = 'progress-test';
  const requestId = 'food-progress-stages';
  reportFoodProgress(userId, requestId, 'save_received');
  reportFoodProgress(userId, requestId, 'entry_saved');
  reportFoodProgress(userId, requestId, 'session_resolution_started');
  reportFoodProgress(userId, requestId, 'session_ready');

  assert.deepEqual(getFoodEntryProgress(userId, requestId).steps, [
    'Validando solicitud…',
    'Borrador guardado; preparando análisis…',
    'Comprobando sesión de análisis…',
    'Sesión lista; separando alimentos y cantidades…',
  ]);
});

test('retains an accepted selected-date confirmation after a later food clarification replaces the pending question', () => {
  const messages = [
    { role: 'assistant', content: '¿Confirmas registrar esta comida en el día nutricional seleccionado (2026-11-03)? Para agregarla al balance de ese día, sugiero las 11:59:59 p. m.; confirma o indica otra hora.' },
    { role: 'user', content: 'sí' },
    { role: 'assistant', content: '¿Los 31 g son peso del polvo? ¿Autorizas estimar los macros?' },
    { role: 'user', content: 'Los 31 g son peso del polvo, autorizo' },
  ];
  assert.deepEqual(confirmedNutritionDateAnswer(messages), { confirmed: true, time: { hours: [23], minute: 59 }, lastSecond: true });
  assert.equal(needsSelectedNutritionDateConfirmation('2026-11-03', '2026-11-04', 60, Boolean(confirmedNutritionDateAnswer(messages))), false);
});

test('numbers meals in visible list order before completed-only filtering', () => {
  const meals = numberVisibleFoodMeals([{ id: 'a', state: 'completado' }, { id: 'b', state: 'pendiente' }, { id: 'c', state: 'completado' }]);
  assert.deepEqual(meals.map(({ numeroComida }) => numeroComida), [1, 2, 3]);
  assert.deepEqual(meals.filter(({ state }) => state === 'completado').map(({ numeroComida }) => numeroComida), [1, 3]);
});

test('draft candidate SQL writes the four supported macros as numbers', () => {
  const textSql = (value) => `CONVERT(0x${Buffer.from(value, 'utf8').toString('hex')} USING utf8mb4)`;
  const item = { name: 'Ensalada', sourceText: 'Ensalada', quantityGrams: 120, quantityText: '120 g', macroBasis: 'per_portion', macroStatus: 'estimado', macroSource: 'opencode_estimado', macros: { energyKcal: 60, proteinG: 2, carbohydrateG: 6, fatG: 3 } };
  assert.match(pendingFoodItemSql(1, item, textSql), /,60,59,2,6,3\)$/);
});

test('parses only a complete, validated user-declared single-food shortcut', () => {
  const reply = parseDeclaredFoodShortcut('Yogur natural | cantidad consumida: 150 g | 135 kcal; 15 g proteína; 9 g carbohidratos; 4 g grasa');
  assert.equal(reply.items[0].macroSource, 'declarado_usuario');
  assert.equal(reply.items[0].quantityGrams, 150);
  assert.equal(reply.items[0].macros.energyKcal, 135);
  for (const basis of ['porción de 30 g', 'envase de 500 g']) {
    const label = `Yogur natural | etiqueta por ${basis}; cantidad consumida: 150 g | total consumido: 135 kcal; 15 g proteínas; 9 g carbohidratos; 4 g grasas`;
    assert.deepEqual(parseDeclaredFoodShortcut(label), reply);
    assert.equal(parseDeclaredFoodShortcut(label.replace('total consumido: ', '')), null);
    assert.equal(parseDeclaredFoodShortcut(label.replace('135 kcal', '135 g kcal')), null);
  }
  assert.equal(parseDeclaredFoodShortcut('Yogur natural 150 g, 135 kcal'), null);
  assert.deepEqual(Object.keys(reply.items[0].macros), ['energyKcal', 'proteinG', 'carbohydrateG', 'fatG']);
});

test('detects actual websearch calls and ignores webfetch', () => {
  assert.equal(usedFoodWebSearch([{ type: 'text', text: 'respuesta' }]), false);
  assert.equal(usedFoodWebSearch([{ type: 'tool', name: 'websearch', state: { status: 'completed' } }]), true);
  assert.equal(usedFoodWebSearch([{ type: 'tool', name: 'websearch', state: { status: 'error' } }]), false);
  assert.equal(usedFoodWebSearch([{ type: 'tool', tool: 'websearch' }]), true);
  assert.equal(usedFoodWebSearch([{ type: 'tool', state: { title: 'Web Search' } }]), true);
  assert.equal(usedFoodWebSearch([{ type: 'tool', state: { title: 'Web Fetch' } }]), false);
});

test('reports safe food-analysis progress scoped to the authenticated user and request', () => {
  reportFoodProgress('27', 'req-progress-test', 'web_resolution_started', { description: 'private food text' });
  assert.equal(getFoodEntryProgress('27', 'req-progress-test').label, 'Buscando resultados web…');
  assert.equal(getFoodEntryProgress('28', 'req-progress-test'), null);
});

test('uses compact explicit gram amounts to resolve a single missing food quantity', () => {
  const [item] = applyExplicitGrams([{ name: 'Lentejas', quantityGrams: null }], '150g');
  assert.equal(item.quantityGrams, 150);
  assert.equal(item.quantityText, '150 g');
});

test('does not guess which food receives ambiguous multiple gram amounts', () => {
  const items = [{ quantityGrams: null }, { quantityGrams: null }];
  applyExplicitGrams(items, '150g y 100 g');
  assert.deepEqual(items.map(({ quantityGrams }) => quantityGrams), [null, null]);
});

test('converts compact kilograms only for a single pending food', () => {
  const items = [{ name: 'Yogur', quantityGrams: null }, { name: 'Avena', quantityGrams: 40 }];
  applyExplicitGrams(items, '0,15kg', true);
  assert.equal(items[0].quantityGrams, 150);
});

test('assigns contextual quantities to the matching foods', () => {
  const items = [
    { name: 'pollo', sourceText: 'pollo', quantityGrams: null },
    { name: 'arroz', sourceText: 'arroz', quantityGrams: null },
  ];
  applyExplicitGrams(items, 'pollo 150g, arroz 200g');
  assert.deepEqual(items.map(({ quantityGrams }) => quantityGrams), [150, 200]);
});

test('server quantity from the user overrides a conflicting model quantity', () => {
  const [item] = applyExplicitGrams([
    { name: 'pollo', sourceText: 'pollo', quantityGrams: 130, quantityText: '130 g' },
  ], 'pollo 150 g');
  assert.equal(item.quantityGrams, 150);
  assert.equal(item.quantityText, '150 g');
});

test('flags macro values that exceed physical or 4-4-9 plausibility bounds', () => {
  const issues = foodItemIssues({
    name: 'Alimento', sourceText: 'Alimento 100 g', macroBasis: 'per_portion', macroStatus: 'declarado', macroSource: 'declarado_usuario',
    quantityGrams: 100, macros: { energyKcal: 1000, proteinG: 10, carbohydrateG: 10, fatG: 10 },
  });
  assert.ok(issues.includes('energy_4_4_9_mismatch'));
  assert.ok(issues.includes('energy_unit_bounds'));
});

test('checks 4-4-9 energy for the supported macros', () => {
  const issues = foodItemIssues({
    name: 'Alimento', sourceText: 'Alimento 100 g', macroBasis: 'per_portion', macroStatus: 'declarado', macroSource: 'declarado_usuario',
    quantityGrams: 100, macros: { energyKcal: 400, proteinG: 10, carbohydrateG: 10, fatG: 10 },
  });
  assert.ok(issues.includes('energy_4_4_9_mismatch'));
});

test('declared shortcut accepts several complete lines and rejects mixed input', () => {
  const yogur = 'Yogur natural | cantidad consumida: 150 g | 135 kcal; 15 g proteína; 9 g carbohidratos; 4 g grasa';
  const queso = 'Queso fresco | cantidad consumida: 50 g | 130 kcal; 9 g proteína; 2 g carbohidratos; 9 g grasa';
  assert.equal(parseDeclaredFoodShortcut(`${yogur}\n${queso}`).items.length, 2);
  assert.equal(parseDeclaredFoodShortcut(`${yogur}\nQueso fresco 50 g`), null);
});

test('estimated energy is recomputed with 4/4/9 only for estimated macros that disagree', () => {
  const estimated = { macroSource: 'opencode_estimado', macros: { energyKcal: 999, proteinG: 10, carbohydrateG: 10, fatG: 5 } };
  const web = { ...estimated, macroSource: 'webfetch' };
  const consistent = { ...estimated, macros: { ...estimated.macros, energyKcal: 130 } };
  const [fixed, untouchedWeb, untouchedConsistent] = repairEstimatedEnergy([estimated, web, consistent]);
  assert.equal(fixed.macros.energyKcal, 125);
  assert.equal(untouchedWeb.macros.energyKcal, 999);
  assert.equal(untouchedConsistent.macros.energyKcal, 130);
});

test('pending food draft returns saved candidate items for its preview', async () => {
  const draft = JSON.stringify({ id: 12, requestId: 'request', fecha: '2026-11-04', description: 'pollo', question: '¿Cuántos gramos?', state: 'borrador_chat' });
  const item = JSON.stringify({ sourceText: 'pollo asado', name: 'Pollo', quantityText: '150 g', quantityGrams: 150, macroBasis: 'per_100g', macroStatus: 'estimado', macroSource: 'websearch', sourceName: 'Ficha', sourceUrl: 'https://example.com/pollo', sourceQuote: 'Datos nutricionales', macros: { energyKcal: 200 } });
  let call = 0;
  let query;
  const result = await readPendingFoodDraft({ userId: 7, dbQuery: async (sql) => {
    call += 1;
    query = sql;
    return `draft\n${draft}\nmessages\nitems\n${item}`;
  } });
  assert.equal(call, 1);
  assert.match(query, /START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY/);
  assert.match(query, /usuario_id=7 AND estado='borrador_chat'/);
  assert.match(query, /registro_comida_id=@food_draft_id ORDER BY id/);
  assert.match(query, /COMMIT;/);
  assert.deepEqual(result.messages.map(({ role }) => role), ['user', 'assistant']);
  assert.equal(result.previewItems[0].name, 'Pollo');
  assert.equal(result.previewItems[0].quantityText, '150 g');
  assert.equal(result.previewItems[0].sourceText, 'pollo asado');
  assert.equal(result.previewItems[0].macroSource, 'websearch');
  assert.equal(result.previewItems[0].macroBasis, 'per_100g');
});

test('pending draft batch preserves message order and filters legacy identity failures', async () => {
  const draft = { id: 12, description: 'Pollo', question: null };
  const messages = [
    { role: 'user', content: '150 g de pollo' },
    { role: 'assistant', content: 'No me proporciona la identidad autenticada.' },
    { role: 'assistant', content: '¿Crudo o cocido?' },
    { role: 'user', content: 'Cocido' },
  ];
  const result = await readPendingFoodDraft({ userId: 7, dbQuery: async () => `draft\n${JSON.stringify(draft)}\nmessages\n${messages.map((message) => JSON.stringify(message)).join('\n')}\nitems` });
  assert.deepEqual(result.messages, [messages[0], messages[2], messages[3]]);
  assert.deepEqual(result.previewItems, []);
  assert.equal(await readPendingFoodDraft({ userId: 7, dbQuery: async () => 'draft\nmessages\nitems' }), null);
  let queried = false;
  await assert.rejects(readPendingFoodDraft({ userId: '7 OR 1=1', dbQuery: async () => { queried = true; } }), { status: 400 });
  assert.equal(queried, false);
});

test('preview quantity edits scale saved portion macros and preserve source metadata', () => {
  const prior = {
    sourceText: 'pollo', name: 'Pollo', quantityText: '100 g', quantityGrams: 100,
    macroBasis: 'per_portion', macroStatus: 'estimado', macroSource: 'websearch',
    sourceName: 'Ficha', sourceUrl: 'https://example.com/pollo', sourceQuote: 'Datos',
    macros: { energyKcal: 232, proteinG: 20, carbohydrateG: 20, fatG: 8 },
  };
  const resultItem = { ...prior, macros: { energyKcal: 1, proteinG: 1, carbohydrateG: 1, fatG: 1 } };
  applyPreviewQuantityEdits([resultItem], [prior], [{
    originalName: 'Pollo', originalSourceText: 'pollo', originalQuantityText: '100 g',
    name: 'Pollo', quantityText: '0.15 kg',
  }]);
  assert.equal(resultItem.quantityGrams, 150);
  assert.equal(resultItem.quantityText, '0.15 kg');
  assert.equal(resultItem.sourceText, 'pollo');
  assert.deepEqual(resultItem.macros, { energyKcal: 348, proteinG: 30, carbohydrateG: 30, fatG: 12 });
  assert.equal(resultItem.macroSource, 'websearch');
  assert.equal(resultItem.sourceUrl, prior.sourceUrl);
});

test('editing two portions of the same food uses their weights before either edit', () => {
  const prior = [100, 150].map((grams) => ({
    name: 'Arroz', sourceText: `${grams} g de arroz`, quantityText: `${grams} g`,
    quantityGrams: grams, macroBasis: 'per_portion', macros: { energyKcal: grams * 2 },
  }));
  const items = prior.map((item) => ({ ...item }));
  applyPreviewQuantityEdits(items, prior, prior.map((item) => ({
    originalName: item.name, originalSourceText: item.sourceText, originalQuantityText: item.quantityText,
    name: item.name, quantityText: `${item.quantityGrams + 50} g`,
  })));
  assert.deepEqual(items.map((item) => [item.quantityGrams, item.macros.energyKcal]), [[150, 300], [200, 400]]);
});

test('preview quantity edits leave indistinguishable duplicate foods unchanged', () => {
  const prior = {
    sourceText: 'pollo', name: 'Pollo', quantityText: '100 g', quantityGrams: 100,
    macroBasis: 'per_portion', macroStatus: 'estimado', macroSource: 'opencode_estimado',
    macros: { energyKcal: 232, proteinG: 20, carbohydrateG: 20, fatG: 8 },
  };
  const items = [0, 1].map(() => ({ ...prior, macros: { ...prior.macros } }));
  const original = items.map((item) => ({ ...item, macros: { ...item.macros } }));
  applyPreviewQuantityEdits(items, [prior, { ...prior }], [{
    originalName: 'Pollo', originalSourceText: 'pollo', originalQuantityText: '100 g',
    name: 'Pollo', quantityText: '150 g',
  }]);
  assert.deepEqual(items, original);
});

test('an explicit volume clears inferred grams and rules out macros per 100 g', () => {
  const milk = { name: 'Leche', quantityGrams: 250, quantityText: '250 g', macroBasis: 'per_100g' };
  applyExplicitQuantities([milk], '250 mililitros de leche');
  assert.equal(milk.quantityText, '250 ml');
  assert.equal(milk.quantityGrams, null);
  assert.ok(foodItemIssues(milk).includes('volume_requires_per_portion'));
  assert.ok(hasExplicitVolume({ quantityGrams: null, quantityText: '250 mililitros' }));
});

test('per-100 g source products are never applied to foods measured by volume', () => {
  const product = { name: 'Leche', macroBasis: 'per_100g', macroStatus: 'estimado', macroSource: 'opencode_estimado', macros: { energyKcal: 50, proteinG: 3.3, carbohydrateG: 4.8, fatG: 2 } };
  const volume = { name: 'Leche', quantityGrams: null, quantityText: '250 ml', macroBasis: 'per_portion', macros: { energyKcal: 125, proteinG: 8, carbohydrateG: 12, fatG: 5 } };
  const grams = { name: 'Leche', quantityGrams: 200, quantityText: '200 g', macroBasis: 'per_portion', macros: {} };
  const [kept, replaced] = applyOpenFoodFactsMacros([volume, grams], [product]);
  assert.equal(kept.macroBasis, 'per_portion');
  assert.equal(replaced.macroBasis, 'per_100g');
});

test('Open Food Facts never overwrites macros declared directly by the user', () => {
  const declared = { name: 'Leche', macroSource: 'declarado_usuario', targetItemId: null, macros: { energyKcal: 60 } };
  assert.deepEqual(applyOpenFoodFactsMacros([declared], [{ name: 'Leche', macroSource: 'open_food_facts', macros: { energyKcal: 50 } }]), [declared]);
});
