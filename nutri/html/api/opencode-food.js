const path = require('node:path');
const { homedir } = require('node:os');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const http = require('node:http');
const https = require('node:https');
const { readFile } = require('node:fs/promises');

let localServer;
let localServerStart;
const maxFoodResponseWaitMs = 10 * 60 * 1000;
const sessionLocks = new Map();
const verifiedFoodSessions = new Map();
const openFoodFactsCache = new Map();
const openFoodFactsInflight = new Map();
const usdaCache = new Map();
const primedFoodSessions = new Set();
const sourceBreakers = { off: { failures: 0, openUntil: 0 }, usda: { failures: 0, openUntil: 0 } };
const sessionRecheckMs = 30000;

function forgetFoodSessionCache() { verifiedFoodSessions.clear(); primedFoodSessions.clear(); }

function breakerOpen(name) { return sourceBreakers[name].openUntil > Date.now(); }
function breakerRecord(name, ok) {
  const breaker = sourceBreakers[name];
  if (ok) { breaker.failures = 0; return; }
  if (++breaker.failures >= 3) { breaker.failures = 0; breaker.openUntil = Date.now() + 5 * 60 * 1000; }
}
const foodConfigPath = path.resolve(__dirname, '../../configuracion-sesion.json');
const foodBehaviorPath = path.resolve(__dirname, '../../comportamiento-sesion-comidas.md');

function getFoodSessionDefaults() {
  return { model: null, agent: null, variant: null, requestTimeoutMs: 600000, usdaTimeoutMs: 10000, maxFoodItems: 12, usdaCandidateLimit: 10 };
}

async function readFoodSessionConfig(filePath = foodConfigPath) {
  let config;
  try { config = JSON.parse(await readFile(filePath, 'utf8')); }
  catch { throw new Error('No se pudo leer configuracion-sesion.json.'); }
  const allowed = new Set(['model', 'agent', 'variant', 'requestTimeoutMs', 'usdaTimeoutMs', 'maxFoodItems', 'usdaCandidateLimit']);
  if (!config || typeof config !== 'object' || Array.isArray(config) || Object.keys(config).some((key) => !allowed.has(key))) throw new Error('La configuración de sesión contiene campos no permitidos.');
  let model = null;
  if (config.model != null) {
    const { providerID, modelID } = config.model;
    if (typeof providerID !== 'string' || typeof modelID !== 'string' || !/^[\w.-]{1,100}$/.test(providerID) || !/^[\w.:/-]{1,150}$/.test(modelID)) throw new Error('El proveedor o modelo configurado no es válido.');
    model = { providerID, modelID };
  }
  const text = (value, name) => {
    if (value == null) return null;
    if (typeof value !== 'string' || !/^[\w.-]{1,80}$/.test(value)) throw new Error(`La opción ${name} no es válida.`);
    return value;
  };
  const integer = (value, fallback, min, max, name) => {
    const number = value == null ? fallback : value;
    if (!Number.isInteger(number) || number < min || number > max) throw new Error(`La opción ${name} debe estar entre ${min} y ${max}.`);
    return number;
  };
  return {
    model, agent: text(config.agent, 'agent'), variant: text(config.variant, 'variant'),
    requestTimeoutMs: integer(config.requestTimeoutMs, 600000, 10000, 600000, 'requestTimeoutMs'),
    usdaTimeoutMs: integer(config.usdaTimeoutMs, 10000, 3000, 30000, 'usdaTimeoutMs'),
    maxFoodItems: integer(config.maxFoodItems, 12, 1, 12, 'maxFoodItems'),
    usdaCandidateLimit: integer(config.usdaCandidateLimit, 10, 1, 10, 'usdaCandidateLimit'),
  };
}

async function readFoodSystemPrompt(maxFoodItems) {
  const document = await readFile(foodBehaviorPath, 'utf8');
  const prompt = document.match(/<!-- FOOD_OPENCODE_PROMPT_START -->([\s\S]*?)<!-- FOOD_OPENCODE_PROMPT_END -->/);
  if (!prompt) throw new Error('No se encontró el prompt canónico de registro de comidas.');
  return prompt[1].trim().replace(/\{\{MAX_FOOD_ITEMS\}\}/g, String(maxFoodItems));
}

function normalizeOffName(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

async function lookupOpenFoodFactsProduct(name, options = {}) {
  const { timeoutMs = 8000, fetchImpl = fetch } = options;
  const guarded = !options.fetchImpl;
  if (typeof name !== 'string' || !name.trim()) return null;
  const cacheKey = normalizeOffName(name);
  const cached = openFoodFactsCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.product;
  openFoodFactsCache.delete(cacheKey);
  if (guarded && breakerOpen('off')) return null;
  const url = 'https://search.openfoodfacts.org/search';
  try {
    const response = await fetchImpl(url, {
      method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': 'NutriApp/1.0 (food nutrition lookup)' },
      body: JSON.stringify({ q: `"${name.trim()}"`, langs: ['es', 'en'], page_size: 10, fields: ['code', 'product_name', 'brands', 'nutriments'], boost_phrase: true }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) { if (guarded) breakerRecord('off', false); return null; }
    const data = await response.json();
    if (guarded) breakerRecord('off', true);
    const isNumber = (value) => value != null && String(value).trim() !== '' && Number.isFinite(Number(value));
    const matches = (Array.isArray(data.hits) ? data.hits : []).filter((candidate) =>
      normalizeOffName(candidate.product_name) === normalizeOffName(name)
      && /^\d{8,14}$/.test(String(candidate.code || ''))
      && ['energy-kcal_100g', 'proteins_100g', 'carbohydrates_100g', 'fat_100g'].every((key) => isNumber(candidate.nutriments?.[key])));
    const signature = (candidate) => JSON.stringify([normalizeOffName(candidate.brands), ...['energy-kcal_100g', 'proteins_100g', 'carbohydrates_100g', 'fat_100g'].map((key) => candidate.nutriments?.[key] ?? null)]);
    if (matches.length > 1 && matches.some((candidate) => signature(candidate) !== signature(matches[0]))) return null;
    const product = matches[0];
    if (!product) {
      openFoodFactsCache.set(cacheKey, { product: null, expiresAt: Date.now() + 300000 });
      if (openFoodFactsCache.size > 300) openFoodFactsCache.delete(openFoodFactsCache.keys().next().value);
      return null;
    }
    const nutriments = product.nutriments;
    const macros = {
      energyKcal: Number(nutriments['energy-kcal_100g']), proteinG: Number(nutriments.proteins_100g),
      carbohydrateG: Number(nutriments.carbohydrates_100g), fatG: Number(nutriments.fat_100g),
    };
    if (Object.values(macros).some((value) => value != null && (value < 0 || value > 99999999.99))) return null;
    const expectedEnergy = 4 * macros.proteinG + 4 * macros.carbohydrateG + 9 * macros.fatG;
    if (macros.energyKcal > 950 || Math.abs(macros.energyKcal - expectedEnergy) > Math.max(25, macros.energyKcal * 0.25)) return null;
    const result = {
      name: name.trim(), sourceName: 'Open Food Facts (dato colaborativo)',
      sourceUrl: `https://world.openfoodfacts.org/product/${product.code}`,
      sourceQuote: `Valores por 100 g: ${macros.energyKcal} kcal, proteína ${macros.proteinG} g, carbohidratos ${macros.carbohydrateG} g, grasa ${macros.fatG} g.`,
      macroBasis: 'per_100g', macroStatus: 'declarado', macroSource: 'openfoodfacts', macros,
    };
    openFoodFactsCache.set(cacheKey, { product: result, expiresAt: Date.now() + 900000 });
    if (openFoodFactsCache.size > 300) openFoodFactsCache.delete(openFoodFactsCache.keys().next().value);
    return result;
  } catch { if (guarded) breakerRecord('off', false); return null; }
}

async function findOpenFoodFactsProduct(name, options) {
  if (typeof name !== 'string' || !name.trim()) return null;
  const key = normalizeOffName(name);
  const cached = openFoodFactsCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.product;
  if (openFoodFactsInflight.has(key)) return openFoodFactsInflight.get(key);
  const lookup = lookupOpenFoodFactsProduct(name, options);
  openFoodFactsInflight.set(key, lookup);
  try { return await lookup; }
  finally { if (openFoodFactsInflight.get(key) === lookup) openFoodFactsInflight.delete(key); }
}

async function findUsdaFood(name, options = {}) {
  const { apiKey = process.env.USDA, timeoutMs = 10000, fetchImpl = fetch } = options;
  if (typeof name !== 'string' || !name.trim() || !apiKey) return null;
  const guarded = !options.fetchImpl;
  const cacheKey = normalizeOffName(name);
  if (guarded) {
    const cached = usdaCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.product;
    if (breakerOpen('usda')) return null;
  }
  const remember = (product, ttlMs) => {
    if (!guarded) return product;
    usdaCache.set(cacheKey, { product, expiresAt: Date.now() + ttlMs });
    if (usdaCache.size > 300) usdaCache.delete(usdaCache.keys().next().value);
    return product;
  };
  const url = new URL('https://api.nal.usda.gov/fdc/v1/foods/search');
  url.searchParams.set('api_key', apiKey);
  url.searchParams.set('query', name.trim());
  url.searchParams.set('dataType', 'Foundation,SR Legacy');
  url.searchParams.set('pageSize', '10');
  try {
    const response = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) { if (guarded) breakerRecord('usda', false); return null; }
    const data = await response.json();
    if (guarded) breakerRecord('usda', true);
    const normalize = (value) => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const matches = (Array.isArray(data.foods) ? data.foods : []).filter((food) => normalize(food.description) === normalize(name));
    const macrosFor = (food) => {
      const nutrients = new Map((food.foodNutrients || []).map((nutrient) => [Number(nutrient.nutrientId), Number(nutrient.value)]));
      const result = { energyKcal: nutrients.get(1008), proteinG: nutrients.get(1003), carbohydrateG: nutrients.get(1005), fatG: nutrients.get(1004) };
      return [result, [1008, 1003, 1005, 1004].every((id) => Number.isFinite(nutrients.get(id)))];
    };
    const valid = matches.map((food) => ({ food, ...macrosFor(food) })).filter((entry) => entry[1]);
    if (!valid.length) return remember(null, 300000);
    const signature = (entry) => JSON.stringify(entry[0]);
    if (valid.some((entry) => signature(entry) !== signature(valid[0]))) return remember(null, 300000);
    const { food } = valid[0];
    const macros = valid[0][0];
    return remember({
      name: name.trim(), sourceName: 'USDA FoodData Central',
      sourceUrl: `https://fdc.nal.usda.gov/food/${encodeURIComponent(food.fdcId)}`,
      sourceQuote: `Valores por 100 g: ${macros.energyKcal} kcal, proteína ${macros.proteinG} g, carbohidratos ${macros.carbohydrateG} g, grasa ${macros.fatG} g.`,
      macroBasis: 'per_100g', macroStatus: 'declarado', macroSource: 'usda_fdc', macros,
    }, 900000);
  } catch { if (guarded) breakerRecord('usda', false); return null; }
}

const foodSessionPermissions = [
  { permission: '*', pattern: '*', action: 'deny' },
  { permission: 'websearch', pattern: '*', action: 'allow' },
];
const openCodeErrorCodes = new Set([
  'ABORT_ERR', 'ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN',
  'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_SOCKET',
  'SERVICE_CONFIG', 'SERVICE_UNAVAILABLE', 'SERVICE_START_FAILED', 'TIMEOUT', 'OPEN_CODE_ERROR', 'OPENCODE_HTTP_ERROR',
  'FOOD_RESPONSE_NO_ITEMS', 'FOOD_RESPONSE_INVALID_ITEMS', 'FOOD_RESPONSE_INVALID_CLARIFICATION', 'FOOD_RESPONSE_INVALID_STRUCTURE',
  'FOOD_PERSISTENCE_VERIFY_FAILED',
]);

function safeOpenCodeErrorCode(error) {
  for (const code of [error?.code, error?.cause?.code]) if (openCodeErrorCodes.has(code)) return code;
  return error?.name === 'TimeoutError' ? 'TIMEOUT' : 'OPEN_CODE_ERROR';
}

function traceFoodSession(trace, event, details = {}) {
  if (!trace) return;
  const entry = { at: new Date().toISOString(), event, ...details };
  trace.events.push(entry);
  trace.onEvent?.(event, details);
  console.info(JSON.stringify({ area: 'food-opencode', trace_id: trace.id, ...entry }));
}

function isFoodWebSearch(part) {
  if (part?.type !== 'tool' || part.executed === false || (part.state?.status && part.state.status !== 'completed')) return false;
  const name = part.name || part.tool;
  return name ? /^(?:functions\.)?web[\s_-]?search$/i.test(name)
    : /^(?:web search|search the web)$/i.test(part.state?.title || '');
}

function openCodeHttpError(status, operation, message) {
  return Object.assign(new Error(message), { code: 'OPENCODE_HTTP_ERROR', status, operation });
}

async function requestOpenCodePrompt(service, sessionId, body, timeoutMs) {
  const deadline = Date.now() + Math.min(timeoutMs, maxFoodResponseWaitMs);
  const requestBeforeDeadline = (method, endpoint, payload) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw Object.assign(new Error('OpenCode no respondió dentro del tiempo límite.'), { code: 'TIMEOUT' });
    return request(service, method, endpoint, payload, remaining);
  };
  const messagePath = `/api/session/${sessionId}/message`;
  const promptPath = `/api/session/${sessionId}/prompt`;
  const waitPath = `/api/experimental/session/${encodeURIComponent(sessionId)}/wait`;
  const text = [body.system, ...(body.parts || []).filter((part) => part.type === 'text').map((part) => part.text)]
    .filter(Boolean).join('\n\n');
  const allowedTools = Object.keys(body.tools || {}).filter((tool) => tool === 'websearch');
  const permissions = [
    { action: '*', resource: '*', effect: 'deny' },
    ...allowedTools.map((tool) => ({ action: tool, resource: '*', effect: 'allow' })),
  ];
  const permissionUpdate = await requestBeforeDeadline('PATCH', `/api/session/${encodeURIComponent(sessionId)}`, { permissions });
  if (permissionUpdate.status < 200 || permissionUpdate.status >= 300) {
    throw openCodeHttpError(permissionUpdate.status, 'PATCH /api/session/{id}', 'No se pudieron actualizar las herramientas de la sesión de comidas.');
  }
  const submitted = await requestBeforeDeadline('POST', promptPath, { text });
  if (submitted.status < 200 || submitted.status >= 300) throw openCodeHttpError(submitted.status, `POST ${promptPath}`, 'OpenCode no pudo aceptar el mensaje.');
  const userMessageId = submitted.data?.id;
  if (typeof userMessageId !== 'string') throw new Error('OpenCode no devolvió el identificador del mensaje.');
  const waited = await requestBeforeDeadline('POST', waitPath);
  if (waited.status < 200 || waited.status >= 300) throw openCodeHttpError(waited.status, `POST ${waitPath}`, 'OpenCode no terminó el mensaje.');
  let messages = [];
  let userIndex = -1;
  for (const limit of [4, 20]) {
    const history = await requestBeforeDeadline('GET', `${messagePath}?order=desc&limit=${limit}`);
    if (history.status < 200 || history.status >= 300) throw openCodeHttpError(history.status, `GET ${messagePath}`, 'OpenCode no devolvió el historial del mensaje.');
    messages = Array.isArray(history.data?.data) ? history.data.data : Array.isArray(history.data) ? history.data : [];
    userIndex = messages.findIndex((message) => message.id === userMessageId);
    if (userIndex !== -1 || messages.length < limit) break;
  }
  const turnMessages = userIndex > 0 ? messages.slice(0, userIndex) : [];
  const reply = turnMessages.find((message) => message.type === 'assistant');
  if (!reply || reply.time?.completed == null) throw Object.assign(new Error('OpenCode no devolvió una respuesta completa.'), { code: 'OPEN_CODE_ERROR' });
  if (reply.error) throw Object.assign(new Error('OpenCode no pudo completar el mensaje.'), { code: 'OPEN_CODE_ERROR' });
  const parts = reply.content || [];
  const searchResults = turnMessages.filter((message) => message !== reply && message.type === 'assistant')
    .flatMap((message) => message.content || []).filter(isFoodWebSearch);
  return { status: 200, data: { info: { id: reply.id }, parts: [...parts, ...searchResults] } };
}

async function recordFoodError({ dbQuery, textSql, userId, trace, stage, error, httpStatus = null, action = 'POST /api/food-entries', route = '/api/food-entries', method = 'POST' }) {
  const failure = trace?.events.slice().reverse().find((item) => item.event.endsWith('_failed'));
  const event = failure?.event || 'save_failed';
  const errorText = typeof error?.message === 'string' ? error.message : '';
  const mysqlError = errorText.match(/\bERROR\s+(\d+)\s+\(([A-Z0-9]{5})\)/);
  const rawCode = error?.code ?? error?.cause?.code;
  const errorCode = mysqlError ? `MYSQL_${mysqlError[1]}_${mysqlError[2]}`
    : typeof rawCode === 'string' && /^[A-Z][A-Z0-9_]{0,55}$/.test(rawCode) ? rawCode
      : Number.isInteger(error?.status) ? `HTTP_${error.status}` : safeOpenCodeErrorCode(error);
  const errorName = typeof error?.name === 'string' && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(error.name) ? error.name : null;
  const description = {
    session_resolution_failed: 'No se pudo preparar el análisis del registro de comida.',
    session_open_failed: 'No se pudo preparar el análisis del registro de comida.',
    session_recovery_failed: 'No se pudo reanudar el análisis del registro de comida.',
    message_failed: 'No se pudo completar el análisis del registro de comida.',
    reply_parse_failed: 'La respuesta del análisis no pudo convertirse en datos válidos.',
    reply_validation_failed: 'La respuesta del análisis no pasó la validación de alimentos.',
    draft_candidate_persistence_failed: 'No se pudo guardar un candidato de alimento en el borrador; la aclaración se conservó.',
    session_cleanup_failed: 'No se pudo cerrar la sesión de análisis de comidas.',
  }[event] || (stage === 'persistence' ? 'No se pudieron guardar los alimentos analizados.' : 'Falló el registro de comida.');
  const upstreamStatus = [failure?.upstreamHttpStatus, failure?.httpStatus]
    .find((status) => Number.isInteger(status) && status >= 100 && status <= 599);
  const values = [
    'food-opencode', trace?.id || null, event, failure?.stage || stage || null,
    failure?.operation || action, method, route, String(userId), errorCode,
    errorName, httpStatus, upstreamStatus ?? null, description,
  ].map((value) => value == null ? 'NULL' : textSql(String(value)));
  await dbQuery(`INSERT INTO errores_aplicacion(ocurrido_en,area,trace_id,evento,etapa,accion_realizada,metodo_http,ruta,usuario_id,codigo_error,nombre_error,http_status,upstream_http_status,descripcion_error) VALUES (UTC_TIMESTAMP(3),${values.join(',')});`);
}

const shortSessionId = (sessionId) => `…${String(sessionId).slice(-8)}`;

// ponytail: in-process per-user serialization; use a MySQL advisory lock if the dashboard runs multiple instances.
function validateServiceUrl(value) {
  const url = new URL(value);
  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', 'localhost', '::1', 'host.docker.internal', 'opencode'].includes(host) || url.username || url.password) {
    throw Object.assign(new Error('OpenCode debe estar disponible en loopback.'), { code: 'SERVICE_CONFIG' });
  }
  return url.origin;
}

async function loadService() {
  const serviceFile = process.env.OPENCODE_SERVICE_FILE || path.join(homedir(), '.local', 'state', 'opencode', 'service.json');
  try {
    const service = JSON.parse(await readFile(serviceFile, 'utf8'));
    if (!service.url) throw new Error('missing_url');
    return { url: validateServiceUrl(process.env.OPENCODE_SERVICE_PROXY_URL || service.url), password: String(service.password || ''), autoStart: false };
  } catch (error) {
    if (process.env.OPENCODE_SERVICE_FILE) throw Object.assign(new Error('No se pudo cargar el registro local de OpenCode.'), { code: 'SERVICE_CONFIG' });
    const port = Number(process.env.OPENCODE_PORT || 4096);
    const url = validateServiceUrl(process.env.OPENCODE_BASE_URL || `http://127.0.0.1:${port}`);
    return { url, port: Number(new URL(url).port || 80), password: process.env.OPENCODE_PASSWORD || process.env.OPENCODE_SERVER_PASSWORD || '', autoStart: process.env.OPENCODE_AUTO_START !== 'false' };
  }
}

async function request(service, method, endpoint, body, timeoutMs = 120000) {
  const url = new URL(endpoint, service.url);
  const transport = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const request = transport.request(url, {
      method,
      headers: {
        ...(service.password ? { authorization: `Basic ${Buffer.from(`opencode:${service.password}`).toString('base64')}` } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      signal: AbortSignal.timeout(timeoutMs),
    }, (response) => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { text += chunk; });
      response.on('aborted', () => { clearTimeout(timeout); reject(Object.assign(new Error('OpenCode response was interrupted.'), { code: 'ECONNRESET' })); });
      response.on('error', (error) => { clearTimeout(timeout); reject(error); });
      response.on('end', () => {
        clearTimeout(timeout);
        let data = null;
        if (text) { try { data = JSON.parse(text); } catch {} }
        resolve({ status: response.statusCode || 0, data: data?.data ?? data });
      });
    });
    const timeout = setTimeout(() => request.destroy(Object.assign(new Error('OpenCode request timed out.'), { code: 'TIMEOUT' })), timeoutMs);
    request.on('error', (error) => { clearTimeout(timeout); reject(error); });
    request.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

async function ensureService(service) {
  try {
    if ((await request(service, 'GET', '/global/health', undefined, 3000)).status === 200) return;
  } catch {}
  if (!service.autoStart) throw Object.assign(new Error('El servicio no está disponible.'), { code: 'SERVICE_UNAVAILABLE' });
  if (!localServer || localServer.exitCode != null) {
    if (!localServerStart) {
      localServerStart = Promise.resolve().then(() => {
        localServer = spawn('opencode', ['serve', '--hostname', '127.0.0.1', '--port', String(service.port)], {
          cwd: process.env.OPENCODE_PROJECT_DIR || path.resolve(__dirname, '../..'),
          env: { ...process.env, ...(service.password ? { OPENCODE_SERVER_PASSWORD: service.password } : {}) },
          stdio: 'ignore',
        });
        localServer.once('error', () => { localServer = null; });
        localServer.once('exit', () => { localServer = null; });
        localServer.unref();
      }).finally(() => { localServerStart = null; });
    }
    await localServerStart;
  }
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    try { if ((await request(service, 'GET', '/global/health', undefined, 3000)).status === 200) return; }
    catch {}
    if (!localServer || localServer.exitCode != null) break;
  }
  throw Object.assign(new Error('No se pudo iniciar OpenCode local.'), { code: 'SERVICE_START_FAILED' });
}

async function openCodeRequest(method, endpoint, body, timeoutMs = 120000) {
  try {
    const messagePath = method === 'POST' && endpoint.match(/^\/session\/([^/]+)\/message$/);
    const deadline = messagePath ? Date.now() + Math.min(timeoutMs, maxFoodResponseWaitMs) : null;
    const service = await loadService();
    await ensureService(service);
    if (messagePath) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw Object.assign(new Error('OpenCode no respondió dentro del tiempo límite.'), { code: 'TIMEOUT' });
      return await requestOpenCodePrompt(service, messagePath[1], body || {}, remaining);
    }
    if (body && typeof body === 'object' && body.permission) {
      const { permission, ...rest } = body;
      body = {
        ...rest,
        permissions: permission.map(({ permission: action, pattern: resource, action: effect }) => ({ action, resource, effect })),
      };
    }
    const apiEndpoint = endpoint === '/session' || endpoint.startsWith('/session/') ? `/api${endpoint}` : endpoint;
    return await request(service, method, apiEndpoint, body, timeoutMs);
  } catch (error) {
    throw Object.assign(new Error('El servicio no respondió a la solicitud.'), {
      code: safeOpenCodeErrorCode(error),
      ...(Number.isInteger(error.status) ? { status: error.status } : {}),
      ...(typeof error.operation === 'string' ? { operation: error.operation } : {}),
    });
  }
}

function withUserLock(userId, run) {
  const previous = sessionLocks.get(userId) || Promise.resolve();
  const current = previous.catch(() => {}).then(run);
  sessionLocks.set(userId, current);
  return current.finally(() => { if (sessionLocks.get(userId) === current) sessionLocks.delete(userId); });
}

function withFoodSessionLock(userId, run) { return withUserLock(String(userId), run); }

// ponytail: bloqueo local al proceso; varias réplicas requerirían coordinación compartida.
function withFoodOperationLock(userId, run) { return withUserLock(`operation:${userId}`, run); }

async function ensureFoodOpenCodeSession({ userId, dbQuery, textSql, requestOpenCode = openCodeRequest, readConfig = readFoodSessionConfig, trace, returnMetadata = false }) {
  const id = String(userId);
  if (!/^\d+$/.test(id)) throw new Error('Cuenta autenticada no válida.');
  const config = await readConfig();
  const configFingerprint = createHash('sha256').update(JSON.stringify({ userId: id, sessionScope: 'food-conversation', contract: 'four-macros-v1', model: config.model, agent: config.agent, variant: config.variant })).digest('hex');
  traceFoodSession(trace, 'session_resolution_started');
  const result = (sessionId, reused) => returnMetadata ? { sessionId, reused } : sessionId;
  return withUserLock(id, async () => {
    const cached = verifiedFoodSessions.get(id);
    if (cached?.fingerprint === configFingerprint && Date.now() - cached.verifiedAt < sessionRecheckMs) {
      traceFoodSession(trace, 'session_ready', { reused: true, session: shortSessionId(cached.sessionId) });
      return result(cached.sessionId, true);
    }
    if (cached?.fingerprint === configFingerprint) {
      const current = await requestOpenCode('GET', `/session/${encodeURIComponent(cached.sessionId)}`, undefined, config.requestTimeoutMs);
      if (current.status >= 200 && current.status < 300
        && current.data?.metadata?.foodUserId === id && current.data?.metadata?.foodConfigSha256 === configFingerprint) {
        cached.verifiedAt = Date.now();
        traceFoodSession(trace, 'session_ready', { reused: true, session: shortSessionId(cached.sessionId) });
        return result(cached.sessionId, true);
      }
      if (current.status !== 404 && (current.status < 200 || current.status >= 300)) {
        throw openCodeHttpError(current.status, 'GET /api/session/{id}', 'No se pudo verificar la sesión OpenCode de comidas.');
      }
      verifiedFoodSessions.delete(id);
    }
    const stored = await dbQuery(`SELECT session_id FROM sesiones_comidas_opencode WHERE usuario_id=${id} LIMIT 1;`);
    if (/^ses_[A-Za-z0-9_-]{4,120}$/.test(stored || '')) {
      const current = await requestOpenCode('GET', `/session/${encodeURIComponent(stored)}`, undefined, config.requestTimeoutMs);
      if (current.status !== 404 && (current.status < 200 || current.status >= 300)) throw openCodeHttpError(current.status, 'GET /api/session/{id}', 'No se pudo verificar la sesión OpenCode de comidas.');
      if (current.status >= 200 && current.status < 300 && current.data?.metadata?.foodUserId === id
        && current.data?.metadata?.foodConfigSha256 === configFingerprint) {
        const updated = await requestOpenCode('PATCH', `/session/${encodeURIComponent(stored)}`, { permission: foodSessionPermissions }, config.requestTimeoutMs);
        if (updated.status < 200 || updated.status >= 300) throw openCodeHttpError(updated.status, 'PATCH /api/session/{id}', 'No se pudieron actualizar los permisos de la sesión de comidas.');
        verifiedFoodSessions.set(id, { sessionId: stored, fingerprint: configFingerprint, verifiedAt: Date.now() });
        traceFoodSession(trace, 'session_ready', { reused: true, session: shortSessionId(stored) });
        return result(stored, true);
      }
      if (current.status >= 200 && current.status < 300 && current.data?.metadata?.foodUserId === id) {
        const deleted = await requestOpenCode('DELETE', `/session/${encodeURIComponent(stored)}`, undefined, config.requestTimeoutMs);
        if ((deleted.status < 200 || deleted.status >= 300) && deleted.status !== 404) throw openCodeHttpError(deleted.status, 'DELETE /api/session/{id}', 'No se pudo sustituir la sesión de comidas.');
      }
    }
    const model = config.model ? { id: config.model.modelID, providerID: config.model.providerID, ...(config.variant ? { variant: config.variant } : {}) } : undefined;
    const created = await requestOpenCode('POST', '/session', {
      title: 'Registro de comidas',
      ...(config.agent ? { agent: config.agent } : {}),
      ...(model ? { model } : {}),
      permission: foodSessionPermissions,
      metadata: { foodUserId: id, foodConfigSha256: configFingerprint },
    }, config.requestTimeoutMs);
    const sessionId = created.data?.id;
    if (created.status < 200 || created.status >= 300) {
      throw openCodeHttpError(created.status, 'POST /api/session', 'No se pudo iniciar la sesión OpenCode de comidas.');
    }
    if (!/^ses_[A-Za-z0-9_-]{4,120}$/.test(sessionId || '')) {
      throw new Error('No se pudo iniciar la sesión OpenCode de comidas.');
    }
    await dbQuery(`INSERT INTO sesiones_comidas_opencode(usuario_id,session_id) VALUES (${id},${textSql(sessionId)}) AS incoming ON DUPLICATE KEY UPDATE session_id=incoming.session_id,actualizado_en=CURRENT_TIMESTAMP;`);
    verifiedFoodSessions.set(id, { sessionId, fingerprint: configFingerprint, verifiedAt: Date.now() });
    traceFoodSession(trace, 'session_ready', { reused: false, session: shortSessionId(sessionId) });
    return result(sessionId, false);
  }).catch((error) => {
    traceFoodSession(trace, 'session_resolution_failed', {
      stage: 'session_resolution', errorCode: safeOpenCodeErrorCode(error),
      ...(Number.isInteger(error.status) && error.status >= 100 && error.status <= 599 ? { upstreamHttpStatus: error.status } : {}),
      ...(typeof error.operation === 'string' ? { operation: error.operation } : {}),
    });
    throw error;
  });
}

async function deleteFoodOpenCodeSession({ userId, dbQuery, requestOpenCode = openCodeRequest, forgetOnError = false }) {
  const id = String(userId);
  return withUserLock(id, async () => {
    const sessionId = await dbQuery(`SELECT session_id FROM sesiones_comidas_opencode WHERE usuario_id=${id} LIMIT 1;`);
    if (!sessionId) { verifiedFoodSessions.delete(id); return; }
    try {
      const deleted = await requestOpenCode('DELETE', `/session/${encodeURIComponent(sessionId)}`, undefined, 5000);
      if ((deleted.status < 200 || deleted.status >= 300) && deleted.status !== 404 && !forgetOnError) {
        throw openCodeHttpError(deleted.status, 'DELETE /api/session/{id}', 'No se pudo eliminar la sesión OpenCode de comidas.');
      }
    } catch (error) { if (!forgetOnError) throw error; }
    await dbQuery(`DELETE FROM sesiones_comidas_opencode WHERE usuario_id=${id};`);
    verifiedFoodSessions.delete(id);
  });
}

async function requestFoodDescription({ sessionId, description, initialDescription, conversation, comidasDisponibles = [], comidasReferencia = [], referenciaComidaSolicitada = false, foodIdentificationFirstPass = false, alimentosPendientes = [], continuacionRegistro = false, diaNutricional, genericEstimateApproved = false, retryFeedback, allowWebSearch = true, knownFoodCandidates = [], config, deadline, trace, requestOpenCode = openCodeRequest }) {
  config ||= await readFoodSessionConfig();
  const system = primedFoodSessions.has(sessionId) ? null : await readFoodSystemPrompt(config.maxFoodItems);
  const model = config.model ? { providerID: config.model.providerID, modelID: config.model.modelID } : undefined;
  const startedAt = Date.now();
  const requestContext = { description, ...(initialDescription ? { initialDescription } : {}), ...(conversation ? { conversation } : {}), ...(diaNutricional ? { diaNutricional } : {}), ...(genericEstimateApproved ? { genericEstimateApproved: true } : {}), ...(referenciaComidaSolicitada ? { referenciaComidaSolicitada: true } : {}), ...(foodIdentificationFirstPass ? { foodIdentificationFirstPass: true } : {}), ...(retryFeedback ? { correccionFormato: retryFeedback } : {}), ...(comidasDisponibles.length ? { comidasDisponibles } : {}), ...(comidasReferencia.length ? { comidasReferencia } : {}), ...(knownFoodCandidates.length ? { knownFoodCandidates } : {}), ...(alimentosPendientes.length ? { alimentosPendientes } : {}), ...(continuacionRegistro ? { continuacionRegistro: true } : {}) };
  const tools = genericEstimateApproved || referenciaComidaSolicitada || !allowWebSearch ? {} : { websearch: true };
  const remaining = deadline == null ? config.requestTimeoutMs : Math.min(config.requestTimeoutMs, deadline - Date.now());
  if (remaining <= 0) throw Object.assign(new Error('OpenCode no respondió dentro del tiempo límite.'), { code: 'TIMEOUT' });
  traceFoodSession(trace, 'message_sent', { stage: 'separar_alimentos', session: shortSessionId(sessionId), enabledTools: Object.keys(tools) });
  let result;
  try {
    result = await requestOpenCode('POST', `/session/${encodeURIComponent(sessionId)}/message`, {
      ...(system ? { system } : {}),
      tools,
      ...(model ? { model } : {}),
      ...(config.agent ? { agent: config.agent } : {}),
      ...(config.variant ? { variant: config.variant } : {}),
      parts: [{ type: 'text', text: JSON.stringify(requestContext) }],
    }, remaining);
  } catch (error) {
    traceFoodSession(trace, 'message_failed', {
      stage: 'separar_alimentos', session: shortSessionId(sessionId), durationMs: Date.now() - startedAt,
      errorCode: safeOpenCodeErrorCode(error), operation: 'POST /api/session/{id}/prompt',
      ...(Number.isInteger(error.status) && error.status >= 100 && error.status <= 599 ? { httpStatus: error.status } : {}),
    });
    throw error;
  }
  if (result.status < 200 || result.status >= 300) {
    traceFoodSession(trace, 'message_failed', {
      stage: 'separar_alimentos', session: shortSessionId(sessionId), durationMs: Date.now() - startedAt,
      httpStatus: result.status, operation: 'POST /api/session/{id}/prompt',
    });
    throw openCodeHttpError(result.status, 'POST /api/session/{id}/prompt', 'OpenCode no pudo analizar la comida.');
  }
  const parts = result.data?.parts || [];
  primedFoodSessions.add(sessionId);
  if (primedFoodSessions.size > 200) primedFoodSessions.delete(primedFoodSessions.values().next().value);
  traceFoodSession(trace, 'message_received', {
    stage: 'separar_alimentos', session: shortSessionId(sessionId), durationMs: Date.now() - startedAt,
    httpStatus: result.status, messageId: result.data?.info?.id || null, partTypes: parts.map((part) => part.type),
    toolTitles: parts.filter((part) => part.type === 'tool').map((part) => part.name || part.tool || 'tool'),
  });
  return parts;
}

module.exports = {
  deleteFoodOpenCodeSession, ensureFoodOpenCodeSession, findOpenFoodFactsProduct, findUsdaFood, forgetFoodSessionCache, openCodeRequest, recordFoodError, requestFoodDescription,
  getFoodSessionDefaults, isFoodWebSearch, maxFoodResponseWaitMs, readFoodSessionConfig, safeOpenCodeErrorCode, traceFoodSession, withFoodOperationLock, withFoodSessionLock,
};
