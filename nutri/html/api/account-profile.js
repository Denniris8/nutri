const { insertMifflinTmbSql, mifflinTmbStatus, mifflinTmbStatusSql } = require('./mifflin.js');

async function saveAccountProfile({ response, userId, data, dbQuery, textSql, json, recordError }) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    json(response, 400, { error: 'Datos del perfil no válidos.' });
    return;
  }
  const id = String(userId);
  if (!/^\d+$/.test(id) || !['masculino', 'femenino', 'otro'].includes(data.sex)) {
    json(response, 400, { error: 'Selecciona un sexo válido.' });
    return;
  }
  const hasHeight = Object.hasOwn(data, 'heightCm');
  const rawHeight = data.heightCm;
  const height = rawHeight == null || rawHeight === '' ? null
    : typeof rawHeight === 'string' && /^\d{2,3}(?:\.\d{1,2})?$/.test(rawHeight) ? Number(rawHeight) : NaN;
  if (hasHeight && height !== null && (!Number.isFinite(height) || height < 80 || height > 250)) {
    json(response, 400, { error: 'La estatura debe estar entre 80 y 250 cm.' });
    return;
  }
  try {
    const result = await dbQuery(`START TRANSACTION;
SELECT id FROM usuarios WHERE id=${id} FOR UPDATE;
UPDATE usuarios SET sexo=${textSql(data.sex)}${hasHeight ? `,estatura_cm=${height === null ? 'NULL' : height.toFixed(2)}` : ''} WHERE id=${id};
${insertMifflinTmbSql(id)}
${mifflinTmbStatusSql(id)}
COMMIT;`);
    const status = mifflinTmbStatus(JSON.parse(result.split(/\r?\n/).at(-1)));
    json(response, 200, { ok: true, sex: data.sex, ...(hasHeight ? { heightCm: height } : {}), tmbStatus: status });
  } catch (error) {
    try { await recordError?.(error); } catch {}
    json(response, 503, { error: 'No se pudo actualizar el perfil de cuenta.' });
  }
}

function accountProfileSql(userId) {
  const id = String(userId);
  if (!/^\d+$/.test(id)) throw new Error('invalid_user_id');
  return `SELECT JSON_OBJECT('accountName',u.nombre,'sex',u.sexo,'heightCm',u.estatura_cm,'restingMetabolismKcal',b.metabolismo_basal_kcal,'restingMetabolismSource',b.fuente) FROM usuarios u LEFT JOIN registros_biometricos b ON b.id=(SELECT id FROM registros_biometricos WHERE usuario_id=u.id AND metabolismo_basal_kcal IS NOT NULL ORDER BY medido_en DESC,id DESC LIMIT 1) WHERE u.id=${id} LIMIT 1;`;
}

async function readAccountProfile({ userId, dbQuery }) {
  const raw = await dbQuery(accountProfileSql(userId));
  return raw ? JSON.parse(raw) : null;
}

module.exports = { accountProfileSql, readAccountProfile, saveAccountProfile };
