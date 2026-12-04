const assert = require('node:assert/strict');
const test = require('node:test');
const { activateTrainingPlan, deleteTrainingPlan, derivePlanEnergyInputs, derivePlanObjective, formatPlanOutcomeBaseline, readTrainingPlanForDate, readTrainingPlans, saveTrainingPlan, summarizeTrainingPlan, validatePlanSemantics, validatePlanSessionTiming, validateTrainingPlan } = require('./training-plans.js');
const requestId = '123e4567-e89b-42d3-a456-426614174000';
const disclosure = 'Las metas de calorías y carbohidratos se ajustan según los entrenamientos registrados para el día seleccionado.';
const schedule = '| Sesión | Calentamiento (min) | Trabajo (min) | Descansos (min) | Transiciones (min) | Total (min) |\n| --- | ---: | ---: | ---: | ---: | ---: |\n| Día 1 | 5 | 20 | 5 | 5 | 35 |\nAlternativas de ejercicios\nAlternativa compatible.\nRegla observable de progresión\nAumenta una repetición al completar el rango.\nCriterio de éxito\nRegistrar cargas y repeticiones.\nRegla de revisión y ajuste\nRevisar cobertura antes de cambiar una variable.';
const planFor = (macros) => `[Datos Registrados]\nEdad registrada.\n[Estimaciones Calculadas]\nMacros estimados.\n${schedule}\n| Macro | Meta diaria |\n| --- | --- |\n| Proteínas | ${macros.proteinas_g} g |\n| Carbohidratos | ${macros.carbohidratos_g} g |\n| Grasas | ${macros.grasas_g} g |\n| Calorías | ${macros.calorias_kcal} kcal |\n${disclosure}\n[Supuestos Adoptados]\nDisponibilidad asumida.`;
const plan = planFor({ proteinas_g: 140, carbohidratos_g: 220, grasas_g: 65, calorias_kcal: 2000 });

test('previous training plan is summarized as a bounded list', () => {
  const summary = summarizeTrainingPlan({
    createdAt: '2026-10-15', goals: 'Ganar fuerza',
    macros: { proteinas_g: 140, carbohidratos_g: 220, grasas_g: 65, calorias_kcal: 2000 },
    content: '# Rutina\n- Sentadilla 3x8\n- Press 3x8',
  });
  assert.deepEqual(summary, [
    'Fecha: 2026-10-15',
    'Objetivos: Ganar fuerza',
    'Macros de reposo: proteína=140, carbohidratos=220, grasas=65, calorías kcal=2000',
    'Puntos principales: Rutina | Sentadilla 3x8 | Press 3x8',
  ]);
  assert.equal(summarizeTrainingPlan(null), null);
});

test('server derives traceable Mifflin energy inputs and a conservative TDEE range', () => {
  assert.deepEqual(derivePlanEnergyInputs({
    profile: { age: 32, sex: 'masculino', heightCm: 175 },
    weightKg: 70, weightDate: '2026-12-01', weightSource: 'manual', referenceDate: '2026-12-02',
  }), {
    weight: { kg: 70, date: '2026-12-01', source: 'manual' }, referenceDate: '2026-12-02',
    tmb: { kcal: 1639, source: 'Mifflin-St Jeor, cálculo del servidor' },
    palRange: [1.2, 1.4], tdeeBaseRangeKcal: [1967, 2295],
  });
  assert.equal(derivePlanEnergyInputs({ profile: {}, weightKg: 70 }).tmb, null);
});

test('objective extraction and baseline preserve raw intent and report coverage without claiming adherence', () => {
  assert.deepEqual(derivePlanObjective('Objetivo: mejorar fuerza en 8 semanas; 3 días, 35 minutos, solo con mancuernas'), {
    raw: 'Objetivo: mejorar fuerza en 8 semanas; 3 días, 35 minutos, solo con mancuernas',
    frequencyCount: 3, frequencyUnit: 'days', maxMinutesPerSession: 35, equipment: 'mancuernas',
    statedTarget: 'mejorar fuerza en 8 semanas', timeframe: { value: 8, unit: 'semanas' },
  });
  const baseline = formatPlanOutcomeBaseline({ periodStart: '2026-10-22', mealDays: 3, mealKcalDays: 2, avgMealKcal: 1800, trainingSessions: 4, trainingDays: 3, trainingMinutes: 200 }, '2026-12-02');
  assert.match(baseline, /3 días con registros/);
  assert.match(baseline, /no equivalen a cero/);
  assert.match(baseline, /no prueba cumplimiento/);
});

test('session schedule must add up and fit stated time and frequency', () => {
  assert.doesNotThrow(() => validatePlanSessionTiming(schedule, 'Entrenar 1 día, máximo 35 minutos'));
  assert.throws(() => validatePlanSessionTiming(schedule, 'Entrenar 1 día, máximo 30 minutos'), /exceden/);
  assert.throws(() => validatePlanSessionTiming(schedule.replace('| Día 1 | 5 | 20 | 5 | 5 | 35 |', '| Día 1 | 5 | 20 | 5 | 5 | 40 |'), ''), /no cuadran/);
  assert.throws(() => validatePlanSessionTiming(schedule, 'Entrenar 3 días'), /frecuencia indicada/);
  assert.throws(() => validatePlanSessionTiming(schedule.replace('Regla observable de progresión', 'Progresión'), ''), /progresión observable/);
});

test('saved training plan is owned by the authenticated user and records its UTC creation date', async () => {
  let sql;
  const macros = { proteinas_g: 140, carbohidratos_g: 220, grasas_g: 65, calorias_kcal: 2000 };
  const result = await saveTrainingPlan({
    userId: '27', requestId, goals: 'Ganar fuerza', plan, macros, disclosure,
    textSql: (value) => `CONVERT(0x${Buffer.from(value).toString('hex')} USING utf8mb4)`,
    dbQuery: async (query) => { sql = query; return JSON.stringify({ id: 5, requestId, createdAt: '2026-10-15T12:00:00Z', goals: 'Ganar fuerza', plan, macros, inserted: true }); },
  });
  assert.match(sql, /INSERT INTO planes_entrenamiento\(usuario_id,request_id,objetivos,contenido,/);
  assert.match(sql, /ON DUPLICATE KEY UPDATE id=LAST_INSERT_ID\(id\)/);
  assert.doesNotMatch(sql, /objetivo_entrenamiento_/);
  assert.match(sql, /,140\.00,220\.00,65\.00,2000\.0,UTC_TIMESTAMP/);
  assert.match(sql, /UTC_TIMESTAMP\(3\)/);
  assert.match(sql, /WHERE id=LAST_INSERT_ID\(\) AND usuario_id=27/);
  assert.deepEqual(result, { id: 5, requestId, createdAt: '2026-10-15T12:00:00Z', inserted: true });
});

test('saving and retrying decimal plan targets compares the exact precision written to MySQL', async () => {
  const macros = { proteinas_g: 140.126, carbohidratos_g: 220.123, grasas_g: 65.128, calorias_kcal: 2025.257 };
  const content = planFor(macros);
  const persistedMacros = { proteinas_g: 140.13, carbohidratos_g: 220.12, grasas_g: 65.13, calorias_kcal: 2025.3 };
  let sql;
  for (const inserted of [true, false]) {
    const result = await saveTrainingPlan({
      userId: '27', requestId, goals: 'Ganar fuerza', plan: content, macros, disclosure,
      textSql: (value) => `CONVERT(0x${Buffer.from(value).toString('hex')} USING utf8mb4)`,
      dbQuery: async (query) => {
        sql = query;
        return JSON.stringify({ id: 5, requestId, createdAt: '2026-10-15T12:00:00Z', goals: 'Ganar fuerza', plan: content, macros: persistedMacros, inserted });
      },
    });
    assert.equal(result.inserted, inserted);
    assert.match(sql, /,140\.13,220\.12,65\.13,2025\.3,UTC_TIMESTAMP/);
  }
  await assert.rejects(saveTrainingPlan({
    userId: '27', requestId, goals: 'Ganar fuerza', plan: content, macros, disclosure,
    textSql: (value) => `CONVERT(0x${Buffer.from(value).toString('hex')} USING utf8mb4)`,
    dbQuery: async () => JSON.stringify({ requestId, goals: 'Ganar fuerza', plan: content, macros: { ...persistedMacros, proteinas_g: 140.14 } }),
  }), { status: 409 });
});

test('reusing an idempotency key with a different plan is rejected', async () => {
  const macros = { proteinas_g: 140, carbohidratos_g: 220, grasas_g: 65, calorias_kcal: 2000 };
  await assert.rejects(saveTrainingPlan({
    userId: '27', requestId, goals: 'Ganar fuerza', plan, macros, disclosure,
    textSql: (value) => `CONVERT(0x${Buffer.from(value).toString('hex')} USING utf8mb4)`,
    dbQuery: async () => JSON.stringify({ id: 5, requestId, createdAt: '2026-10-15T12:00:00Z', goals: 'Otro objetivo', plan, macros, inserted: false }),
  }), { status: 409 });
});

test('training plan persistence rejects oversized or empty input', () => {
  const macros = { proteinas_g: 140, carbohidratos_g: 220, grasas_g: 65, calorias_kcal: 2000 };
  assert.throws(() => validateTrainingPlan({ userId: '27', requestId, goals: '', plan, macros, disclosure }), { status: 400 });
  assert.throws(() => validateTrainingPlan({ userId: '27', requestId, goals: 'Objetivo', plan: 'x'.repeat(30001), macros, disclosure }), { status: 400 });
  assert.throws(() => validateTrainingPlan({ userId: '27', requestId, goals: 'Objetivo', plan, macros: { ...macros, proteinas_g: '140 g' }, disclosure }), { status: 400 });
  for (const invalid of [null, 0, -1]) {
    assert.throws(() => validateTrainingPlan({ userId: '27', requestId, goals: 'Objetivo', plan, macros: { ...macros, proteinas_g: invalid }, disclosure }), { status: 400 });
  }
  assert.throws(() => validateTrainingPlan({ userId: '27', requestId, goals: 'Objetivo', plan: '# Plan', macros, disclosure }), /distinguir datos/);
  assert.throws(() => validateTrainingPlan({ userId: '27', requestId, goals: 'Objetivo', plan: planFor({ ...macros, calorias_kcal: 2800 }), macros: { ...macros, calorias_kcal: 2800 }, disclosure }), /4\/4\/9/);
  assert.throws(() => validateTrainingPlan({ userId: '27', requestId, goals: 'Objetivo', plan, macros, disclosure, context: { hasWeight: false } }), { status: 400, message: /Registra al menos un peso/ });
});

test('saved plan listing is scoped to the authenticated user and limited to the latest three', async () => {
  let sql;
  const plans = await readTrainingPlans({
    userId: '27',
    dbQuery: async (query) => {
      sql = query;
       return '{"id":5,"goals":"Ganar fuerza","plan":"# Plan","macros":{"proteinas_g":140,"carbohidratos_g":220,"grasas_g":65,"calorias_kcal":2000},"createdAt":"2026-10-15T12:00:00Z"}';
    },
  });
  assert.match(sql, /WHERE p\.usuario_id=27 ORDER BY EXISTS\(SELECT 1 FROM vigencias_planes_entrenamiento/);
  assert.match(sql, /LIMIT 3/);
  assert.equal(plans[0].id, 5);
});

test('activation allows same-day training and closes the prior plan at the preceding day', async () => {
  let sql;
  const activated = await activateTrainingPlan({
    userId: '27', planId: '5', startDate: '2026-10-24', today: '2026-10-23',
    textSql: (value) => `'${value}'`,
    dbQuery: async (query) => { sql = query; return '{"ok":true,"planExists":true,"alreadyActive":false,"vigencyId":9}'; },
  });
  assert.match(sql, /START TRANSACTION/);
  assert.match(sql, /SELECT id INTO @locked_user FROM usuarios WHERE id=27 FOR UPDATE/);
  assert.match(sql, /UPDATE vigencias_planes_entrenamiento SET fecha_fin/);
  assert.match(sql, /INSERT INTO vigencias_planes_entrenamiento/);
  assert.doesNotMatch(sql, /@has_training|registros_entrenamientos/);
  assert.match(sql, /fecha_fin=DATE_SUB\('2026-10-24',INTERVAL 1 DAY\)/);
  assert.deepEqual(activated, { vigencyId: '9', alreadyActive: false });
});

test('active plan lookup is scoped to user and calendar date', async () => {
  let sql;
  const active = {
    id: 5, vigencyId: 9, goals: 'Ganar fuerza', plan,
    macros: { proteinas_g: 140, carbohidratos_g: 220, grasas_g: 65, calorias_kcal: 2000 },
    startDate: '2026-10-24', endDate: null,
  };
  const result = await readTrainingPlanForDate({
    userId: '27', date: '2026-10-24', textSql: (value) => `'${value}'`,
    dbQuery: async (query) => { sql = query; return JSON.stringify(active); },
  });
  assert.match(sql, /v\.usuario_id=27/);
  assert.match(sql, /v\.fecha_inicio<=\'2026-10-24\'/);
  assert.deepEqual(result, active);
});

test('active plan lookup recovers null macro columns from its validated plan table', async () => {
  const result = await readTrainingPlanForDate({
    userId: '27', date: '2026-10-24', textSql: (value) => `'${value}'`,
    dbQuery: async () => JSON.stringify({ macros: { proteinas_g: null, carbohidratos_g: null, grasas_g: null, calorias_kcal: null }, plan }),
  });
  assert.deepEqual(result.macros, { proteinas_g: 140, carbohidratos_g: 220, grasas_g: 65, calorias_kcal: 2000 });
});

test('plan deletion is scoped to the authenticated user and refuses plans with vigencies', async () => {
  let sql;
  const deleted = await deleteTrainingPlan({ userId: '27', planId: '5', dbQuery: async (query) => {
    sql = query;
    return '{"planExists":true,"hasVigencies":false,"deleted":true}';
  } });
  assert.match(sql, /SELECT id INTO @locked_user FROM usuarios WHERE id=27 FOR UPDATE/);
  assert.match(sql, /EXISTS\(SELECT 1 FROM vigencias_planes_entrenamiento WHERE usuario_id=27 AND plan_id=5\)/);
  assert.match(sql, /DELETE FROM planes_entrenamiento WHERE id=5 AND usuario_id=27 AND @locked_user IS NOT NULL AND NOT @has_vigencies/);
  assert.equal(deleted, true);
});

test('plan deletion returns conflict whenever any vigency exists', async () => {
  await assert.rejects(deleteTrainingPlan({
    userId: '27', planId: '5',
    dbQuery: async () => '{"planExists":true,"hasVigencies":true,"deleted":false}',
  }), { status: 409, message: /días asociados/ });
});

test('body-data claims are rejected only when a missing measurement is presented as registered', () => {
  const macros = { proteinas_g: 140, carbohidratos_g: 220, grasas_g: 65, calorias_kcal: 2000 };
  const context = { profile: { age: 32, sex: 'masculino', heightCm: 175 }, biometricRecords: [{ weightKg: 78.5 }], plicometricRecords: [] };
  const withLine = (line) => plan.replace('Edad registrada.', line);
  const check = (line) => validatePlanSemantics(withLine(line), macros, disclosure, context);
  assert.doesNotThrow(() => check('Objetivo declarado: ganar masa muscular y entrenar 5 días.'));
  assert.doesNotThrow(() => check('Objetivo: reducir grasa corporal a 15 % en 12 semanas.'));
  assert.doesNotThrow(() => check('Metabolismo en reposo: no disponible. Plicometrías: 0 registros.'));
  assert.throws(() => check('Masa muscular: 38 %.'), /no están en el perfil/);
  assert.throws(() => check('IMC 25,6 registrado.'), /no están en el perfil/);
  assert.throws(() => check('Grasa corporal registrada 22 %.'), /no están en el perfil/);
  assert.throws(() => check('TMB de 1700 kcal.'), /no están en el perfil/);
});
