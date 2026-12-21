const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

class Element {
  listeners = {};
  attributes = {};
  dataset = {};
  classList = { add() {}, remove() {}, toggle() {} };
  value = '';
  disabled = false;
  hidden = false;
  checked = false;
  textContent = '';

  addEventListener(name, listener) { (this.listeners[name] ||= []).push(listener); }
  setAttribute(name, value) { this.attributes[name] = value; }
  removeAttribute(name) { delete this.attributes[name]; }
  setCustomValidity(message) { this.validationMessage = message; }
  reportValidity() { this.reportedValidity = true; }
  isConnected = true;
  matches() { return false; }
  closest() { return this.parent || null; }
  getClientRects() { return this.hidden ? [] : [{}]; }
  querySelector(selector) { return (this.queried ||= {})[selector] ||= new Element(); }
  querySelectorAll() { return []; }
  after() {}
  focus() { this.focused = true; }
  append(...children) { this.children = [...(this.children || []), ...children]; for (const child of children) child.parent = this; }
  replaceChildren(...children) { this.children = children; }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this); }
  showModal() { this.open = true; }
  close() { this.open = false; }
  showPopover() { this.open = true; }
  hidePopover() { this.open = false; }
  dispatch(name) {
    if (name === 'click' && this.disabled) return;
    const event = { currentTarget: this, preventDefault() { this.defaultPrevented = true; } };
    const results = (this.listeners[name] || []).map((listener) => listener(event));
    const pending = results.filter((result) => result && typeof result.then === 'function');
    return pending.length ? Promise.all(pending).then(() => event) : event;
  }
  click() { this.clicked = true; }
}

const settle = async () => { for (let turn = 0; turn < 10; turn += 1) await new Promise(setImmediate); };

test('solo ofrece botones para aclaraciones con alternativas explícitas', () => {
  const { evaluate } = loadFlow();
  assert.deepEqual([...evaluate(`foodQuestionChoices('¿Cómo pesaste el arroz?\\nOpciones: En crudo | Ya cocido')`)], ['En crudo', 'Ya cocido']);
  assert.deepEqual([...evaluate(`foodQuestionChoices('¿Cuántos gramos de arroz consumiste?')`)], []);
});

test('cerrar un aviso cancela su autocierre antes de mostrar el siguiente', () => {
  const timers = new Map();
  const cleared = [];
  let nextTimer = 0;
  const { elements, evaluate } = loadFlow('', undefined, {
    setTimeout: (callback, ms) => { const id = ++nextTimer; timers.set(id, { callback, ms }); return id; },
    clearTimeout: (id) => { cleared.push(id); timers.delete(id); },
  });
  evaluate("notifyApp('Primer aviso')");
  const oldTimer = nextTimer;
  elements['#appNoticeClose'].dispatch('click');
  evaluate("notifyApp('Segundo aviso')");
  assert.deepEqual(cleared, [oldTimer]);
  assert.equal(elements['#appNoticeDialog'].open, true);
  assert.equal(elements['#appNoticeText'].textContent, 'Segundo aviso');
  assert.equal(timers.size, 1);
});

test('error notices use assertive live announcements while informational notices stay polite', () => {
  const { elements, evaluate } = loadFlow();
  evaluate("notifyApp('Error', 'error')");
  assert.equal(elements['#appNoticeText'].attributes.role, 'alert');
  assert.equal(elements['#appNoticeText'].attributes['aria-live'], 'assertive');
  evaluate("notifyApp('Guardado', 'success')");
  assert.equal(elements['#appNoticeText'].attributes.role, 'status');
  assert.equal(elements['#appNoticeText'].attributes['aria-live'], 'polite');
});

test('notification persistence failure shows an application notice', async () => {
  const flow = loadFlow('', async () => ({ ok: false }));
  await flow.evaluate("notifyResultIfHidden(null, 'comida', 'guardado', 'Comida guardada', 'Listo')");
  assert.equal(flow.elements['#appNoticeText'].textContent, 'No se pudo guardar el aviso; revisa las notificaciones e inténtalo de nuevo.');
  assert.equal(flow.elements['#appNoticeDialog'].dataset.kind, 'error');
});

function loadFlow(search = '', fetchOverride, options = {}) {
  const ids = [
    'loginForm', 'loginEmail', 'loginPassword', 'forgotPasswordButton', 'registerForm', 'errorMessage', 'cancelRegister',
    'recoveryRequestForm', 'recoveryEmail', 'cancelRecoveryRequest', 'resetPasswordForm', 'newPassword', 'confirmNewPassword', 'cancelPasswordReset',
    'registerName', 'registerCountryCode', 'registerEmail', 'registerCelular', 'registerPassword', 'registerHeight',
    'confirmPassword', 'registerAge', 'registerSex', 'preferencesForm', 'dietPattern', 'formError',
    'cancelPreferences',
    'deviceModeManual', 'deviceModeGarmin', 'garminUsername', 'garminPassword', 'integrationCredentialsSection', 'verifyGarminButton', 'integrationCredentialsNote', 'preferredFoods', 'avoidedFoods',
    'allergiesStatus', 'medicationsStatus', 'testDataNotice',
    'savePreferencesButton', 'continueButton', 'preferencesStep', 'preferencesTitle', 'preferencesIntro',
    'allergiesDetailsLabel', 'allergiesDetails', 'medicationsDetailsLabel', 'medicationsDetails',
    'morePreferencesButton', 'preferencesEditDialog', 'preferencesEditForm', 'savePreferencesEditButton', 'closeDeleteAccount',
    'deleteAccountDialog', 'deleteAccountButton', 'deleteAccountPassword', 'cancelDeleteAccount',
    'closePreferencesEdit', 'cancelPreferencesEdit', 'preferencesEditFeedback', 'editDietPattern',
    'editPreferredFoods', 'editAvoidedFoods', 'editAllergiesStatus', 'editAllergiesDetailsLabel', 'editAllergiesDetails',
    'editMedicationsStatus', 'editMedicationsDetailsLabel', 'editMedicationsDetails', 'editDeviceModeManual', 'editDeviceModeGarmin',
    'editGarminUsername', 'editGarminPassword', 'editGarminCredentialsSection', 'editGarminCredentialsNote', 'editVerifyGarminButton', 'editUnlinkGarminButton',
    'daySelect', 'previousDayButton', 'nextDayButton', 'registerFoodButton', 'foodButtonLoading', 'registerFoodDialog', 'registerFoodForm',
    'foodEntryDate', 'foodEntryFeedback', 'foodLoading', 'foodLoadingText', 'foodChatThread', 'foodChatMessages', 'foodDescriptionLabel', 'foodDescription', 'saveFoodButton', 'takeFoodPhotoButton',
    'appNoticeDialog', 'appNoticeText', 'appNoticeClose', 'foodButtonLoading', 'editUnitSystem',
    'chefDialog', 'chefForm', 'chefChatMessages', 'chefMessage', 'chefSendButton', 'chefLoading', 'chefFeedback', 'chefButton',
  ];
  const elements = { ...Object.fromEntries([...ids, ...(options.ids || [])].map((id) => [`#${id}`, new Element()])), ...options.elements };
  elements['.mode-buttons'] = new Element();
  elements['#testDataNotice'].hidden = true;
  const modeButtons = ['login', 'register'].map((mode) => {
    const button = new Element();
    button.dataset.mode = mode;
    return button;
  });
  const destinations = [];
  const requests = [];
  const defaultFetch = async (...request) => {
    requests.push(request);
    if (request[0] === '/api/auth/register') return { ok: true, json: async () => ({ ok: true }) };
    if (request[0].startsWith('/api/onboarding/preferences') && !request[1]?.method) return { ok: true, json: async () => ({ preferences: {
      deviceMode: search.includes('edit=1') ? 'garmin' : 'ninguno', garminConnected: search.includes('edit=1'), garminEmail: search.includes('edit=1') ? 'owner@example.com' : null,
      patronAlimentario: 'vegano', allergiesStatus: 'sin_informacion', medicationsStatus: 'sin_informacion',
    } }) };
    return { ok: true, json: async () => ({ ok: true }) };
  };
  const fetch = fetchOverride || defaultFetch;
  const document = {
    body: { dataset: { draftStorageScope: options.scope || 'a'.repeat(64) } },
    addEventListener() {},
    querySelector: (selector) => elements[selector] || null,
    querySelectorAll: (selector) => selector === '[data-mode]' ? modeButtons : [],
    createElement: () => new Element(),
  };
  const window = { fetch, addEventListener() {}, location: { href: `http://localhost/dashboard_nutricional.html${search}`, search, pathname: '/dashboard_nutricional.html', assign: (url) => destinations.push(url) } };
  const historyEntries = [];
  window.history = {
    pushState(_state, _title, url) { historyEntries.push(String(url)); window.location.href = String(url); },
    replaceState(_state, _title, url) { window.location = new URL(url, window.location.href); },
  };
  const source = readFileSync(require.resolve('./onboarding-flow.js'), 'utf8');
  const testIntl = options.intl || { DateTimeFormat: () => ({ resolvedOptions: () => ({ timeZone: 'America/Mexico_City' }) }) };
  const storage = options.storage || new Map();
  const sessionStorage = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key) };
  const context = vm.createContext({ document, window, fetch, Intl: testIntl, sessionStorage, AbortController, URL, URLSearchParams, navigator: { wakeLock: null }, setTimeout: options.setTimeout || ((callback, ms) => { if (ms <= 1500) setImmediate(callback); return 0; }), clearTimeout() {}, crypto: { randomUUID: () => '123e4567-e89b-42d3-a456-426614174000', getRandomValues: (bytes) => bytes.fill(1) } });
  vm.runInContext(source, context);
  return { elements, modeButtons, destinations, historyEntries, requests, storage, evaluate: (code) => vm.runInContext(code, context) };
}

test('Chef blocks sending and duplicate closes until cleanup completes, then recovers after failure', async () => {
  let finishClose;
  const calls = [];
  const flow = loadFlow('', (url) => {
    calls.push(url);
    if (url === '/api/chef-chat/session') return new Promise((resolve) => { finishClose = resolve; });
    return Promise.resolve({ ok: true, json: async () => ({ answer: 'Receta' }) });
  });
  flow.evaluate("chefSessionActive = true; confirmFlowExit = async () => true;");
  const closing = flow.evaluate('closeChefChat()');
  await settle();
  assert.equal(flow.elements['#chefSendButton'].disabled, true);
  flow.elements['#chefMessage'].value = 'Otra receta';
  await flow.elements['#chefForm'].dispatch('submit');
  await flow.evaluate('closeChefChat()');
  assert.equal(calls.filter((url) => url === '/api/chef-chat/session').length, 1);
  assert.ok(!calls.includes('/api/chef-chat'));
  finishClose({ ok: false, json: async () => ({ error: 'No se pudo cerrar' }) });
  await closing;
  assert.equal(flow.evaluate('chefSessionActive'), true);
  assert.equal(flow.elements['#chefSendButton'].disabled, false);
  assert.equal(flow.elements['#chefMessage'].value, 'Otra receta');
});

test('registration sends account details and navigates into the authenticated app', async () => {
  const { elements, modeButtons, destinations, requests } = loadFlow();
  assert.equal(elements['#loginEmail'].value, '');
  modeButtons[1].dispatch('click');
  assert.equal(elements['#loginForm'].hidden, true);
  assert.equal(elements['#registerForm'].hidden, false);
  assert.equal(modeButtons[1].attributes['aria-pressed'], 'true');
  for (const id of ['registerName', 'registerCelular', 'registerAge', 'registerSex', 'registerPassword', 'confirmPassword']) {
    assert.equal(elements[`#${id}`].value, '');
  }
  elements['#registerName'].value = 'Ana';
  elements['#registerCountryCode'].value = 'MX';
  elements['#registerEmail'].value = 'user@example.com';
  elements['#registerAge'].value = '31';
  assert.equal(elements['#registerHeight'].value, '');
  elements['#registerSex'].value = 'femenino';

  elements['#registerPassword'].value = 'correct-horse-123';
  elements['#confirmPassword'].value = 'correct-horse-123';
  elements['#registerHeight'].value = '168.5';
  await elements['#registerForm'].dispatch('submit');
  assert.equal(destinations.pop(), '/');
  const registration = requests.find(([url]) => url === '/api/auth/register');
  assert.equal(requests.some(([url]) => url === '/api/auth/login'), false);
  assert.equal(JSON.parse(registration[1].body).heightCm, '168.5');
  assert.equal(JSON.parse(registration[1].body).email, 'user@example.com');

});

test('registration rejects mismatched passwords', () => {
  const { elements, destinations } = loadFlow();
  elements['#registerPassword'].value = 'password-one';
  elements['#confirmPassword'].value = 'password-two';
  elements['#registerForm'].dispatch('submit');
  assert.equal(destinations.length, 0);
  assert.equal(elements['#confirmPassword'].validationMessage, 'Las contraseñas no coinciden.');
  assert.equal(elements['#confirmPassword'].reportedValidity, true);
});

test('email verification returns to login with the verified email filled in', async () => {
  const { elements } = loadFlow('?verify=valid-token', async () => ({
    ok: true,
    json: async () => ({ ok: true, email: 'user@example.com' }),
  }));
  await settle();
  assert.equal(elements['#loginEmail'].value, 'user@example.com');
});

test('password recovery request uses the entered email and shows a generic confirmation', async () => {
  const { elements, requests } = loadFlow();
  elements['#loginEmail'].value = 'user@example.com';
  await elements['#forgotPasswordButton'].dispatch('click');
  const html = readFileSync(require.resolve('./login.html'), 'utf8');
  assert.match(html, /id="forgotPasswordButton"[^>]*>Recuperar contraseña<\/button>/);
  assert.doesNotMatch(html, /resendVerificationButton|Reenviar verificación de correo/);
  assert.equal(elements['#recoveryEmail'].value, 'user@example.com');
  await elements['#recoveryRequestForm'].dispatch('submit');
  assert.equal(requests.at(-1)[0], '/api/auth/request-password-reset');
  assert.equal(JSON.parse(requests.at(-1)[1].body).email, 'user@example.com');
  assert.equal(elements['#loginForm'].hidden, false);
});

test('Chef restores the submitted message after a failed request so it can be retried', async () => {
  const { elements } = loadFlow('', async () => { throw new Error('network unavailable'); });
  elements['#chefMessage'].value = 'Quiero una receta con frijoles';
  await elements['#chefForm'].dispatch('submit');
  assert.equal(elements['#chefMessage'].value, 'Quiero una receta con frijoles');
});

test('password reset link shows the new-password form and submits its token', async () => {
  let submitted;
  const { elements } = loadFlow('?reset=valid-token', async (...args) => {
    submitted = args;
    return { ok: true, json: async () => ({ ok: true, message: 'Contraseña actualizada.' }) };
  });
  assert.equal(elements['#resetPasswordForm'].hidden, false);
  elements['#newPassword'].value = 'new-safe-password-123';
  elements['#confirmNewPassword'].value = 'new-safe-password-123';
  await elements['#resetPasswordForm'].dispatch('submit');
  assert.equal(submitted[0], '/api/auth/reset-password');
  assert.deepEqual(JSON.parse(submitted[1].body), { token: 'valid-token', password: 'new-safe-password-123' });
  assert.equal(elements['#loginForm'].hidden, false);
});

test('registration requires identity fields and keeps country code separate from phone', () => {
  const html = readFileSync(require.resolve('./login.html'), 'utf8');
  const form = html.match(/<form id="registerForm"[^>]*>([\s\S]*?)<\/form>/)?.[1];
  assert.ok(form);
  for (const id of ['registerName', 'registerCountryCode', 'registerEmail', 'registerPassword', 'confirmPassword', 'registerAge', 'registerSex', 'registerHeight']) {
    assert.match(form, new RegExp(`<[^>]+id="${id}"[^>]*required`), `${id} must be required`);
  }
  assert.match(form, /<input id="registerHeight"[^>]*type="number"[^>]*min="80"[^>]*max="250"/);
  assert.match(form, /<select id="registerSex"[\s\S]*?value="masculino"[\s\S]*?value="femenino"/);
  assert.match(form, /<select id="registerCountryCode"[\s\S]*?value="MX" data-dial-code="\+52"/);
  assert.match(form, /<input id="registerEmail"[^>]*type="email"[^>]*required/);
  assert.match(form, /<input id="registerCelular"[^>]*type="tel"[^>]*>/);
  assert.doesNotMatch(form.match(/<input id="registerCelular"[^>]*>/)?.[0] || '', /required/);
  assert.match(html, /<input id="loginEmail"[^>]*type="email"[^>]*autocomplete="email"[^>]*required/);
});

test('calendar-day preferences no longer expose interval controls', () => {
  const form = readFileSync(require.resolve('./preferencias.html'), 'utf8');
  const dashboard = readFileSync(require.resolve('./dashboard_nutricional.html'), 'utf8');
  assert.doesNotMatch(form + dashboard, /nutritionDay(Start|End)|editNutrition(Start|End)|nutritionWindow|Ventana nutricional/);
});

test('personal preferences open with clearly marked fictitious defaults', () => {
  const { elements } = loadFlow();
  assert.equal(elements['#deviceModeManual'].checked, true);
  assert.equal(elements['#dietPattern'].value, 'sin_preferencia');
  assert.equal(elements['#allergiesStatus'].value, 'sin_informacion');
  assert.equal(elements['#medicationsStatus'].value, 'sin_informacion');
  assert.equal(elements['#testDataNotice'].hidden, false);
  assert.equal(elements['#allergiesDetails'].hidden, true);
  assert.equal(elements['#medicationsDetails'].hidden, true);
});

test('changing allergy and medication status clears details only when hiding them', async () => {
  const saved = {
    deviceMode: 'ninguno', patronAlimentario: 'sin_preferencia',
    allergiesStatus: 'registradas', allergiesDetails: 'cacahuate',
    medicationsStatus: 'registrados', medicationsDetails: 'medicamento',
  };
  const initialAllergyStatus = Object.assign(new Element(), { value: 'registradas' });
  const initialMedicationStatus = Object.assign(new Element(), { value: 'registrados' });
  const initialAllergyDetails = Object.assign(new Element(), { value: 'cacahuate' });
  const initialMedicationDetails = Object.assign(new Element(), { value: 'medicamento' });
  const flow = loadFlow('', async () => ({ ok: true, json: async () => ({ preferences: saved }) }), {
    elements: {
      '#allergiesStatus': initialAllergyStatus, '#medicationsStatus': initialMedicationStatus,
      '#allergiesDetails': initialAllergyDetails, '#medicationsDetails': initialMedicationDetails,
    },
  });
  const { elements } = flow;
  assert.equal(elements['#allergiesDetails'].value, 'cacahuate');
  assert.equal(elements['#medicationsDetails'].value, 'medicamento');
  elements['#allergiesStatus'].dispatch('change');
  assert.equal(elements['#allergiesDetails'].value, 'cacahuate');
  elements['#medicationsStatus'].value = 'registrados';
  elements['#medicationsDetails'].value = 'medicamento';
  elements['#medicationsStatus'].dispatch('change');
  assert.equal(elements['#medicationsDetails'].value, 'medicamento');
  elements['#allergiesStatus'].value = 'sin_informacion';
  elements['#allergiesStatus'].dispatch('change');
  elements['#medicationsStatus'].value = 'no_uso';
  elements['#medicationsStatus'].dispatch('change');
  for (const id of ['allergiesDetails', 'medicationsDetails']) {
    assert.equal(elements[`#${id}`].value, '');
    assert.equal(elements[`#${id}`].hidden, true);
    assert.equal(elements[`#${id}`].required, false);
  }

  const edit = loadFlow('', async () => ({ ok: true, json: async () => ({ preferences: saved }) }));
  await edit.elements['#morePreferencesButton'].dispatch('click');
  assert.equal(edit.elements['#editAllergiesDetails'].value, 'cacahuate');
  assert.equal(edit.elements['#editMedicationsDetails'].value, 'medicamento');
  edit.elements['#editAllergiesStatus'].dispatch('change');
  edit.elements['#editMedicationsStatus'].dispatch('change');
  assert.equal(edit.elements['#editAllergiesDetails'].value, 'cacahuate');
  assert.equal(edit.elements['#editMedicationsDetails'].value, 'medicamento');
  edit.elements['#editAllergiesStatus'].value = 'sin_informacion';
  edit.elements['#editAllergiesStatus'].dispatch('change');
  edit.elements['#editMedicationsStatus'].value = 'no_uso';
  edit.elements['#editMedicationsStatus'].dispatch('change');
  for (const id of ['editAllergiesDetails', 'editMedicationsDetails']) {
    assert.equal(edit.elements[`#${id}`].value, '');
    assert.equal(edit.elements[`#${id}`].hidden, true);
    assert.equal(edit.elements[`#${id}`].required, false);
  }
});

test('edit forms load saved values and cancel returns to More without logout', async () => {
  const { elements, destinations, requests } = loadFlow('?edit=1');
  await new Promise(setImmediate);
  assert.equal(elements['#preferencesTitle'].textContent, 'Actualizar preferencias personales');
  assert.equal(elements['#cancelPreferences'].textContent, 'Cancelar');
  assert.equal(elements['#dietPattern'].value, 'vegano');
  assert.equal(elements['#garminUsername'].value, 'owner@example.com');
  assert.equal(elements['#garminPassword'].value, '');
  await elements['#cancelPreferences'].dispatch('click');
  assert.equal(destinations.pop(), '/dashboard_nutricional.html?view=more');
  assert.equal(requests.some(([url]) => url === '/api/auth/logout'), false);
});

test('Garmin credential selectors match the dashboard fields', () => {
  const html = readFileSync(require.resolve('./dashboard_nutricional.html'), 'utf8');
  const flow = readFileSync(require.resolve('./onboarding-flow.js'), 'utf8');
  for (const id of ['garminUsername', 'garminPassword']) {
    assert.match(html, new RegExp(`id="${id}"`));
    assert.ok(flow.includes(`#${id}`));
  }
});

test('profile save does not report a successful refresh when reloading the profile fails', async () => {
  let profileReads = 0;
  const flow = loadFlow('', async (url, options = {}) => {
    if (url !== '/api/dashboard/profile') return { ok: true, json: async () => ({}) };
    if (options.method === 'POST') return { ok: true, json: async () => ({ tmbStatus: 'existing' }) };
    profileReads += 1;
    return profileReads === 1
      ? { ok: true, json: async () => ({ profile: { sex: 'masculino', heightCm: 180 } }) }
      : { ok: false, json: async () => ({}) };
  }, { ids: ['accountProfileForm', 'accountProfileFeedback', 'saveAccountProfileButton', 'accountSexSelect', 'accountHeightCm'] });
  await settle();
  await flow.elements['#accountProfileForm'].dispatch('submit');
  assert.match(flow.elements['#accountProfileFeedback'].textContent, /Perfil actualizado, pero no se pudo refrescar/);
  assert.doesNotMatch(flow.elements['#accountProfileFeedback'].textContent, /Perfil actualizado; se conservó/);
});

test('account profile dialog restores focus only to an available trigger', () => {
  const flow = loadFlow('', undefined, { ids: ['accountProfileDialog', 'moreAccountProfileButton'] });
  const dialog = flow.elements['#accountProfileDialog'];
  const trigger = flow.elements['#moreAccountProfileButton'];
  dialog.dispatch('close');
  assert.equal(trigger.focused, true);

  trigger.focused = false;
  trigger.isConnected = false;
  dialog.dispatch('close');
  assert.equal(trigger.focused, false);

  trigger.isConnected = true;
  trigger.disabled = true;
  dialog.dispatch('close');
  assert.equal(trigger.focused, false);

  trigger.disabled = false;
  trigger.hidden = true;
  dialog.dispatch('close');
  assert.equal(trigger.focused, false);
});

test('cancel on initial preferences revokes the session and returns to login', async () => {
  const { elements, destinations, requests } = loadFlow();
  await elements['#cancelPreferences'].dispatch('click');
  assert.equal(requests.at(-1)[0], '/api/auth/logout');
  assert.equal(requests.at(-1)[1].method, 'POST');
  assert.equal(destinations.pop(), '/login.html');
});

test('biometrics submits once and keeps the save confirmation when refresh fails', async () => {
  const ids = ['biometricsForm', 'biometricsFormFeedback', 'biometricSource', 'biometricWeight', 'biometricNotes'];
  let finishSave;
  let posts = 0;
  const flow = loadFlow('?date=2026-01-31', async (url) => {
    if (url !== '/api/biometrics') return { ok: true, json: async () => ({}) };
    posts++;
    return new Promise((resolve) => { finishSave = resolve; });
  }, { ids });
  const form = flow.elements['#biometricsForm'];
  form.reset = () => {};
  const submit = form.querySelector('button[type="submit"]');
  submit.textContent = 'Guardar registro biométrico';
  flow.evaluate('updateBiometricSource = () => {}; loadBiometrics = async () => false; loadAccountProfile = async () => ({});');
  const saving = form.dispatch('submit');
  assert.equal(submit.disabled, true);
  assert.equal(submit.textContent, 'Guardando…');
  await form.dispatch('submit');
  assert.equal(posts, 1);
  finishSave({ ok: true, json: async () => ({}) });
  await saving;
  assert.match(flow.elements['#biometricsFormFeedback'].textContent, /quedó guardada/);
  assert.equal(submit.disabled, false);
  assert.equal(submit.textContent, 'Guardar registro biométrico');
});

test('switching BIA to manual and back clears only optional BIA values', () => {
  const optionalIds = ['biometricBodyAge', 'biometricBodyFat', 'biometricBmr', 'biometricVisceral', 'biometricBmi', 'biometricMuscle'];
  const { elements } = loadFlow('', undefined, {
    ids: ['biometricSource', 'biometricBiaFields', 'biometricWeight', 'biometricNotes', ...optionalIds],
  });
  const source = elements['#biometricSource'];
  const biaFields = elements['#biometricBiaFields'];
  biaFields.querySelectorAll = () => optionalIds.map((id) => elements[`#${id}`]);
  source.value = 'bia';
  optionalIds.forEach((id) => { elements[`#${id}`].value = '12'; });
  elements['#biometricWeight'].value = '70';
  elements['#biometricNotes'].value = 'nota';

  source.value = 'manual';
  source.dispatch('change');
  assert.deepEqual(optionalIds.map((id) => elements[`#${id}`].value), ['', '', '', '', '', '']);
  assert.equal(elements['#biometricWeight'].value, '70');
  assert.equal(elements['#biometricNotes'].value, 'nota');

  source.value = 'bia';
  source.dispatch('change');
  assert.deepEqual(optionalIds.map((id) => elements[`#${id}`].value), ['', '', '', '', '', '']);
});

test('biometrics restores the save button after HTTP and network errors', async () => {
  for (const fetchOverride of [
    async () => ({ ok: false, json: async () => ({ error: 'Error HTTP.' }) }),
    async () => { throw new Error('Error de red.'); },
  ]) {
    const { elements, evaluate } = loadFlow('', fetchOverride, {
      ids: ['biometricsForm', 'biometricsFormFeedback', 'biometricSource', 'biometricWeight', 'biometricNotes'],
    });
    const form = elements['#biometricsForm'];
    form.reset = () => {};
    const submit = form.querySelector('button[type="submit"]');
    submit.textContent = 'Guardar registro biométrico';
    evaluate('updateBiometricSource = () => {};');
    await form.dispatch('submit');
    assert.equal(submit.disabled, false);
    assert.equal(submit.textContent, 'Guardar registro biométrico');
    assert.notEqual(elements['#biometricsFormFeedback'].textContent, 'Guardando…');
  }
});

test('calendar date picker navigates arbitrary dates and keeps the selected day in the URL', () => {
  const { elements, destinations, historyEntries } = loadFlow('?date=2026-01-31');
  elements['#daySelect'].value = '2026-01-31';
  elements['#previousDayButton'].dispatch('click');
  assert.match(historyEntries.pop(), /date=2026-01-30/);
  elements['#daySelect'].value = '2026-03-01';
  elements['#nextDayButton'].dispatch('click');
  assert.match(historyEntries.pop(), /date=2026-03-02/);
  elements['#daySelect'].value = '2026-02-30';
  elements['#daySelect'].dispatch('change');
  assert.equal(historyEntries.length, 0);
  assert.equal(destinations.length, 0);
});

test('dashboard has responsive calendar and More exposes editable forms and account actions', () => {
  const html = readFileSync(require.resolve('./dashboard_nutricional.html'), 'utf8');
  const css = readFileSync(require.resolve('./dashboard_nutricional.css'), 'utf8');
  const js = readFileSync(require.resolve('./onboarding-flow.js'), 'utf8');
  assert.match(html, /<input id="daySelect"[^>]*type="date"/);
  assert.match(html, /Las comidas se resumen según su día nutricional y la zona horaria de tu cuenta\./);
  assert.doesNotMatch(html, /fecha calendario local/);
  assert.doesNotMatch(html, /objetivos-iniciales|personalObjectivesPanel|objectivesEditDialog|moreObjectivesButton/);
  assert.ok(html.indexOf('id="todayView"') < html.indexOf('id="daySelect"'));
  assert.ok(html.indexOf('id="daySelect"') < html.indexOf('id="progressView"'));
  assert.doesNotMatch(html, /data-dashboard-tab="diary"/);
  assert.match(html, /id="morePreferencesButton"/);
  assert.match(html, /id="preferencesEditDialog" class="more-form-dialog"/);
  for (const id of ['moreNutritionWindowButton', 'moreIntegrationsButton', 'assistantLauncher']) assert.doesNotMatch(html, new RegExp(`id="${id}"`));
  assert.match(html, /id="logoutButton"/);
  assert.match(html, /id="deleteAccountButton"/);
  assert.match(css, /\.day-navigation input\[type="date"\][^{]*\{[^}]*min-width:\s*0/);
  assert.match(css, /grid-template-columns:\s*repeat\(3, minmax\(0, 1fr\)\)/);
  assert.match(css, /\.more-actions\s*\{\s*grid-template-columns:\s*1fr;/);
  assert.match(html, /id="accountHeightCm"/);
  for (const id of ['progressCorrelationMetrics', 'progressActivityMetrics', 'progressActivityChart', 'progressQualityMetrics', 'progressAdherence', 'progressTrainingConsistency', 'weeklyReviewDays', 'progressPlicometricsMetrics', 'progressBiometricMetric', 'progressBiometricOverview']) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(html, /7 días · cierre semanal/);
  assert.match(html, /id="progressBiometricsCharts"/);
  assert.match(html, /id="progressRangeCaption"/);
  assert.match(js, /3 lecturas observadas y no interpola faltantes/i);
  assert.doesNotMatch(html, /id="trendCharts"/);
  assert.match(css, /\.biometric-trend-grid/);
  assert.match(html, /no se guardan cargas\/volumen de fuerza/i);
});

test('More contains accessible biometric and plicometer forms with their measurement fields', () => {
  const html = readFileSync(require.resolve('./dashboard_nutricional.html'), 'utf8');
  const css = readFileSync(require.resolve('./dashboard_nutricional.css'), 'utf8');
  for (const id of ['biometricWeight', 'biometricBodyAge', 'biometricBodyFat', 'biometricBmr', 'biometricVisceral', 'biometricBmi', 'biometricMuscle', 'biometricsForm']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  assert.match(html, /id="biometricsForm"[\s\S]*?Guardar registro biométrico/);
  assert.match(html, /id="biometricsTableBody"/);
  for (const id of ['morePlicometroButton', 'plicometroDate', 'plicometroTriceps', 'plicometroBiceps', 'plicometroSubescapular', 'plicometroSuprailiaco', 'plicometroAbdominal', 'plicometroMuslo', 'plicometroPantorrilla', 'plicometroForm']) assert.match(html, new RegExp(`id="${id}"`));
  for (const id of ['biometricsModal', 'plicometroModal', 'preferencesEditDialog', 'deleteAccountDialog']) assert.match(html, new RegExp(`<dialog id="${id}" class="more-form-dialog`));
  assert.match(css, /\.more-form-dialog\[open\][^{]*\{[^}]*max-height/);
  assert.match(css, /\.more-form-header, \.modal-head/);
});

test('Register food opens a More-style description form with weighing guidance and save', () => {
  const html = readFileSync(require.resolve('./dashboard_nutricional.html'), 'utf8');
  assert.match(html, /id="registerFoodButton"/);
  assert.match(html, /<dialog id="registerFoodDialog" class="more-form-dialog"/);
  assert.match(html, /pesa los alimentos en báscula para obtener datos más precisos\./);
  assert.match(html, /id="foodEntryFeedback"[^>]*aria-live="polite"/);
  assert.match(html, /id="foodDescription"[\s\S]*required/);
  assert.doesNotMatch(html, /foodEntryTrace|foodEntryResult/);
  assert.match(html, /id="saveFoodButton"[^>]*>Guardar</);
  assert.match(html, /id="takeFoodPhotoButton"[^>]*aria-label="Tomar foto de etiqueta"/);
  assert.doesNotMatch(html, /uploadFoodPhotoButton|foodPhotoInput/);
  assert.match(html, /<dialog id="foodCameraDialog"/);
  assert.match(html, /id="foodCameraVideo"[^>]*playsinline/);
  assert.doesNotMatch(html, /foodClarificationForm|foodClarificationQuestion|Enviar aclaración/);
});

test('camera resizes the entire image to fit the OCR canvas', () => {
  const { elements, evaluate } = loadFlow('', undefined, { ids: ['captureFoodPhoto', 'foodCameraVideo'] });
  Object.assign(elements['#foodCameraVideo'], { videoWidth: 3840, videoHeight: 2160 });
  evaluate(`let drawnSize;
    document.createElement = () => ({
      getContext: () => ({ drawImage: (video, x, y, width, height) => { drawnSize = [width, height]; } }),
      toBlob() {}
    });`);
  elements['#captureFoodPhoto'].dispatch('click');
  assert.deepEqual([...evaluate('drawnSize')], [1920, 1080]);
});

function labelFormFixture() {
  const form = new Element();
  form.elements = {};
  for (const name of ['food', 'basis', 'grams', 'unit', 'portion', 'energyKcal', 'proteinG', 'carbohydrateG', 'fatG']) {
    const field = new Element();
    field.parentElement = new Element();
    Object.defineProperty(field, 'valueAsNumber', { get: () => field.value === '' ? NaN : Number(field.value) });
    form.elements[name] = field;
  }
  form.reset = () => Object.values(form.elements).forEach(field => { field.value = ''; });
  form.elements.unit.options = [{}, {}];
  return { intl: Intl, elements: { '#foodLabelForm': form }, ids: ['foodLabelPanel', 'labelOcrText', 'labelBaseWeight'] };
}

test('OCR requiere confirmar la base y calcula solo lo consumido antes de añadir al chat', async () => {
  let foodPosts = 0;
  const { elements, evaluate } = loadFlow('', async (url) => {
    if (url === '/api/food-ocr') return { ok: true, json: async () => ({ text: '| Calories | 100 kcal | Sodium | 80 mg |\nProtein 5 g\nCarbohydrates 10 g\nTotal fat 2 g' }) };
    if (url === '/api/food-entries') foodPosts += 1;
    return { ok: true, json: async () => ({}) };
  }, labelFormFixture());
  await elements['#registerFoodButton'].dispatch('click');
  await evaluate("readFoodPhoto({ size: 120, type: 'image/jpeg' })");
  assert.equal(elements['#foodDescription'].value, '');
  const form = elements['#foodLabelForm'];
  const fields = form.elements;
  assert.equal(fields.basis.value, '');
  assert.equal(fields.proteinG.value, '5');
  fields.food.value = 'Yogur';
  fields.grams.value = '150';
  fields.basis.value = '100';
  assert.equal(evaluate('labelServing()[1]'), 7.5);
  fields.basis.value = 'portion';
  fields.portion.value = '50';
  assert.equal(evaluate('labelServing()[1]'), 15);
  fields.basis.value = 'package';
  fields.unit.value = 'units';
  fields.grams.value = '0.5';
  assert.equal(evaluate('labelServing()[1]'), 2.5);
  fields.unit.value = 'g';
  fields.grams.value = '150';
  fields.portion.value = '300';
  form.dispatch('submit');
  assert.match(elements['#foodDescription'].value, /envase de 300 g.*150 g.*2\.5 g proteínas/);
  assert.equal(foodPosts, 0);
});

test('OCR con base reconocida precarga la etiqueta y solo deja pendiente el gramaje consumido', async () => {
  const { elements, evaluate } = loadFlow('', async url => url === '/api/food-ocr'
    ? { ok: true, json: async () => ({ text: 'Yogur natural\nValores por 100 g\nCalories 100 kcal\nProtein 5 g\nCarbohydrates 10 g\nTotal fat 2 g' }) }
    : { ok: true, json: async () => ({}) }, labelFormFixture());
  await elements['#registerFoodButton'].dispatch('click');
  await evaluate("readFoodPhoto({ size: 120, type: 'image/jpeg' })");
  const fields = elements['#foodLabelForm'].elements;
  assert.equal(fields.food.value, 'Yogur natural');
  assert.equal(fields.basis.value, '100');
  assert.equal(fields.proteinG.value, '5');
  assert.equal(fields.grams.focused, true);
  assert.match(elements['#foodEntryFeedback'].textContent, /indica cuántos gramos consumiste/i);
});

test('OCR muestra un aviso contextual si el servidor rechaza la foto por tamaño sin JSON', async () => {
  const { elements, evaluate } = loadFlow('', async () => ({
    ok: false,
    status: 413,
    json: async () => { throw new Error('HTML response'); },
  }), labelFormFixture());
  await elements['#registerFoodButton'].dispatch('click');
  await evaluate("readFoodPhoto({ size: 120, type: 'image/jpeg' })");
  assert.match(elements['#foodEntryFeedback'].textContent, /foto es demasiado grande/i);
  assert.equal(elements['#appNoticeText'].textContent, elements['#foodEntryFeedback'].textContent);
});

test('opening Registrar comida restores the draft without preparing an unused OpenCode session', async () => {
  const { elements, requests } = loadFlow();
  await elements['#registerFoodButton'].dispatch('click');
  assert.equal(requests.some(([url]) => url === '/api/food/session'), false);
  assert.equal(elements['#foodDescription'].disabled, false);
  assert.equal(elements['#saveFoodButton'].disabled, false);
  assert.equal(elements['#registerFoodDialog'].open, true);
});

test('una lectura OCR pendiente conserva el borrador al intentar corregir otra comida', async () => {
  let finish;
  const { elements, evaluate } = loadFlow('', async url => url === '/api/food-ocr'
    ? new Promise(resolve => { finish = resolve; })
    : { ok: true, json: async () => ({}) }, labelFormFixture());
  await elements['#registerFoodButton'].dispatch('click');
  const reading = evaluate("readFoodPhoto({size: 120, type: 'image/jpeg'})");
  elements['#foodChatMessages'].querySelector = () => null;
  evaluate("closeFoodDialog()");
  await evaluate("openFoodComposer(null, {id: '9', fecha: '2026-11-14', items: []})");
  assert.equal(evaluate('foodTargetEntryId'), null);
  finish({ ok: true, json: async () => ({ text: 'Proteína 5 g' }) });
  await reading;
  assert.equal(elements['#foodDescription'].value, '');
  assert.equal(elements['#foodLabelForm'].elements.proteinG.value, '5');
});

test('descartar un borrador aborta el OCR pendiente sin mostrar error', async () => {
  let signal;
  const { elements, evaluate } = loadFlow('', (url, options) => url === '/api/food-ocr'
    ? new Promise((_resolve, reject) => {
      signal = options.signal;
      signal.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true });
    })
    : Promise.resolve({ ok: true, json: async () => ({}) }), {
    ...labelFormFixture(),
    ids: ['recordDeleteConfirmDialog', 'recordDeleteConfirmMessage', 'recordDeleteConfirmTitle', 'acceptRecordDeleteConfirm'],
  });
  await elements['#registerFoodButton'].dispatch('click');
  const reading = evaluate("readFoodPhoto({ size: 120, type: 'image/jpeg' })");
  const discarding = evaluate('discardFoodDraft()');
  await new Promise(setImmediate);
  elements['#recordDeleteConfirmDialog'].returnValue = 'confirm';
  elements['#recordDeleteConfirmDialog'].dispatch('close');
  await Promise.all([reading, discarding]);
  assert.equal(signal.aborted, true);
  assert.equal(elements['#foodEntryFeedback'].textContent, 'Leyendo la etiqueta…');
  assert.notEqual(elements['#appNoticeText'].textContent, 'Aborted');
});

test('cierre semanal separa días registrados, evaluables y pesajes insuficientes', () => {
  const { evaluate } = loadFlow();
  const text = evaluate("weeklyReviewText({ loggedDays: 5, weeklyProtein: { evaluated: 4, met: 3 } }, { measurements: 1 }, '2026-12-01', '2026-12-07')");
  assert.match(text, /5 de 7 días/);
  assert.match(text, /3 de 4 días evaluables/);
  assert.match(text, /1 pesaje; faltan mediciones/);
});

test('cierre semanal distingue estados y abre el día seleccionado en el diario', () => {
  const days = [
    { date: '2026-12-01', state: 'met', protein: 130, goal: 120 },
    { date: '2026-12-02', state: 'below', protein: 90, goal: 120, estimated: true },
    { date: '2026-12-03', state: 'no_goal' },
    { date: '2026-12-04', state: 'incomplete' },
    { date: '2026-12-05', state: 'pending' },
    { date: '2026-12-06', state: 'none' },
    { date: '2026-12-07', state: 'none' },
  ];
  const container = new Element();
  const { evaluate, destinations } = loadFlow('', undefined, { elements: { '#weeklyReviewDays': container } });
  evaluate(`renderWeeklyDays(${JSON.stringify(days)})`);
  assert.equal(container.children.length, 7);
  assert.match(container.children[1].attributes['aria-label'], /contiene macros estimados/);
  container.children[0].dispatch('click');
  const url = new URL(destinations.at(-1));
  assert.equal(url.searchParams.get('date'), '2026-12-01');
  assert.equal(url.searchParams.get('view'), 'today');
});

test('la evolución de pliegues compara sitios solo entre fechas distintas', async () => {
  const container = new Element();
  container.closest = () => new Element();
  const { evaluate } = loadFlow('', undefined, { elements: { '#progressPlicometricsMetrics': container, '#progressPlicometricsCaption': new Element() } });
  evaluate(`plicometricProgressCache = { key: '7:2026-12-07', savedAt: Date.now(), records: [
    {fecha:'2026-12-01', tricepsMm:12, abdominalMm:20},
    {fecha:'2026-12-01', tricepsMm:13, abdominalMm:21},
    {fecha:'2026-12-06', tricepsMm:14, abdominalMm:22}
  ]}`);
  await evaluate("loadPlicometricProgress(7, '2026-12-07', progressLoadId)");
  assert.match(container.children.find(card => card.children[0].textContent === 'Tríceps').children[1].textContent, /2 mm/);
  assert.match(container.children.find(card => card.children[0].textContent === 'Abdominal').children[1].textContent, /Una fecha/);
});

test('food modal can reopen during analysis without resubmitting the request', async () => {
  let finishRequest;
  const { elements, requests } = loadFlow('', (url) => url === '/api/food-entries'
    ? new Promise((resolve) => { finishRequest = resolve; })
    : Promise.resolve({ ok: true, json: async () => ({ ok: true }) }));
  await elements['#registerFoodButton'].dispatch('click');
  assert.equal(elements['#saveFoodButton'].disabled, false);
  elements['#foodDescription'].value = '150 g de pollo';
  const submission = elements['#registerFoodForm'].dispatch('submit');
  await new Promise(setImmediate);
  assert.equal(elements['#foodDescription'].value, '');
  assert.equal(elements['#saveFoodButton'].disabled, true);
  assert.equal(elements['#foodLoading'].hidden, false);
  assert.equal(elements['#foodButtonLoading'].hidden, false);
  assert.equal(elements['#registerFoodButton'].attributes['aria-busy'], 'true');
  assert.equal(elements['#registerFoodButton'].disabled, false);
  elements['#registerFoodDialog'].close();
  assert.equal(elements['#foodButtonLoading'].hidden, false);
  await elements['#registerFoodButton'].dispatch('click');
  assert.equal(elements['#registerFoodDialog'].open, true);
  assert.equal(elements['#saveFoodButton'].disabled, true);
  finishRequest({ ok: true, json: async () => ({ records: [], message: 'Descripción enviada.' }) });
  await submission;
  await settle();
  assert.equal(requests.some(([url]) => url.startsWith('/api/food-entries?fecha=')), false);
  assert.equal(elements['#foodEntryFeedback'].textContent, 'Descripción enviada.');
  assert.equal(elements['#saveFoodButton'].disabled, false);
  assert.equal(elements['#foodDescription'].disabled, false);
  assert.equal(elements['#foodLoading'].hidden, true);
  assert.equal(elements['#foodButtonLoading'].hidden, true);
  assert.equal(elements['#registerFoodButton'].attributes['aria-busy'], 'false');
  assert.equal(elements['#registerFoodButton'].disabled, false);
  assert.equal(elements['#foodEntryTrace'], undefined);
  assert.equal(elements['#foodEntryResult'], undefined);
});

test('pausing an unsent meal keeps its text and date without deleting the draft', async () => {
  const { elements, requests } = loadFlow('?date=2026-12-01', undefined, { ids: ['pauseFoodButton'] });
  await elements['#registerFoodButton'].dispatch('click');
  elements['#foodDescription'].value = 'Arroz con verduras';
  elements['#pauseFoodButton'].dispatch('click');
  assert.equal(elements['#registerFoodDialog'].open, false);
  await elements['#registerFoodButton'].dispatch('click');
  assert.equal(elements['#foodDescription'].value, 'Arroz con verduras');
  assert.match(elements['#foodEntryDate'].textContent, /2026-12-01/);
  assert.equal(requests.some(([, options]) => options?.method === 'DELETE'), false);
});

test('a rejected meal without a server draft stays editable after pausing', async () => {
  const { elements } = loadFlow('', async (url) => url === '/api/food-entries'
    ? { ok: false, status: 400, json: async () => ({ error: 'Revisa la descripción.' }) }
    : { ok: true, json: async () => ({}) }, { ids: ['pauseFoodButton'] });
  await elements['#registerFoodButton'].dispatch('click');
  const description = elements['#foodDescription'];
  const draft = '150 g de pollo\n100 g de arroz';
  description.value = draft;
  await elements['#registerFoodForm'].dispatch('submit');
  await settle();
  assert.equal(description.value, draft);
  assert.equal(description.disabled, false);
  await elements['#pauseFoodButton'].dispatch('click');
  await elements['#registerFoodButton'].dispatch('click');
  assert.equal(description.value, draft);
});

test('food modal shows a safe OpenCode transport error without trace details', async () => {
  const { elements } = loadFlow('', async (url) => url === '/api/food-entries'
    ? { ok: false, json: async () => ({ message: 'El servicio no respondió.' }) }
    : { ok: true, json: async () => ({ ok: true }) });
  await elements['#registerFoodButton'].dispatch('click');
  elements['#foodDescription'].value = '150 g de pollo';
  await elements['#registerFoodForm'].dispatch('submit');
  await settle();
  assert.match(elements['#foodEntryFeedback'].textContent, /El servicio no respondió/);
  assert.equal(elements['#saveFoodButton'].disabled, false);
  assert.equal(elements['#foodLoading'].hidden, true);
});

test('committed food with unavailable readback closes without offering a resend', async () => {
  let posts = 0;
  const flow = loadFlow('', async (url) => {
    if (url === '/api/food-entries') {
      posts += 1;
      return { ok: true, json: async () => ({ state: 'completado', refreshRequired: true, entryId: '55', message: 'Comida guardada; actualiza el día.' }) };
    }
    if (url.startsWith('/api/food-entries?fecha=')) throw new Error('read unavailable');
    return { ok: true, json: async () => ({}) };
  });
  await flow.elements['#registerFoodButton'].dispatch('click');
  flow.elements['#foodDescription'].value = '150 g de pollo';
  await flow.elements['#registerFoodForm'].dispatch('submit');
  await settle();
  assert.equal(posts, 1);
  assert.equal(flow.elements['#registerFoodDialog'].open, false);
  assert.equal(flow.evaluate('foodTargetEntryId'), null);
  assert.ok(!flow.elements['#foodChatMessages'].children.some((node) =>
    (node.children || []).some((child) => child.className === 'button-muted food-chat-retry')));
});

test('food progress stops at 401 and aborts its request when saving finishes', async () => {
  let finishRequest;
  let signal;
  let progressCalls = 0;
  const flow = loadFlow('', async (url, options = {}) => {
    if (url.startsWith('/api/food-entries/progress?')) {
      progressCalls += 1;
      signal = options.signal;
      return { ok: false, status: 401, json: async () => ({}) };
    }
    if (url === '/api/food-entries') return new Promise((resolve) => { finishRequest = resolve; });
    return { ok: true, json: async () => ({}) };
  });
  await flow.elements['#registerFoodButton'].dispatch('click');
  flow.elements['#foodDescription'].value = '150 g de pollo';
  const submission = flow.elements['#registerFoodForm'].dispatch('submit');
  await settle();
  assert.equal(progressCalls, 1);
  finishRequest({ ok: true, json: async () => ({ records: [], state: 'completado', message: 'Guardado.' }) });
  await submission;
  await settle();
  assert.equal(signal.aborted, true);
});

test('food chat displays every progress stage returned between polls', async () => {
  let finishRequest;
  const flow = loadFlow('', async (url) => {
    if (url.startsWith('/api/food-entries/progress?')) return {
      ok: true,
      json: async () => ({ progress: { label: 'Macros validados; guardando comida…', steps: [
        'Validando solicitud…',
        'Borrador guardado; preparando análisis…',
        'Sesión lista; separando alimentos y cantidades…',
        'Macros validados; guardando comida…',
      ] } }),
    };
    if (url === '/api/food-entries') return new Promise((resolve) => { finishRequest = resolve; });
    return { ok: true, json: async () => ({}) };
  });
  await flow.elements['#registerFoodButton'].dispatch('click');
  flow.elements['#foodDescription'].value = '150 g de pollo';
  const submission = flow.elements['#registerFoodForm'].dispatch('submit');
  await settle();

  const progressMessage = flow.elements['#foodChatMessages'].children.find((node) => node.dataset.role === 'assistant');
  const progressText = progressMessage.querySelector('.food-chat-text').textContent;
  assert.match(progressText, /Validando solicitud/);
  assert.match(progressText, /Borrador guardado/);
  assert.match(progressText, /Sesión lista/);
  assert.match(progressText, /Macros validados/);

  finishRequest({ ok: true, json: async () => ({ records: [], state: 'completado', message: 'Guardado.' }) });
  await submission;
});

test('temporary food errors retain the message and retry the identical payload', async () => {
  const posts = [];
  const { elements } = loadFlow('', async (url, options = {}) => {
    if (url !== '/api/food-entries') return { ok: true, json: async () => ({}) };
    posts.push(options.body);
    return posts.length === 1
      ? { ok: false, status: 503, json: async () => ({ error: 'Servicio temporalmente no disponible.' }) }
      : { ok: true, json: async () => ({ records: [], messages: [], state: 'completado', message: 'Guardado.' }) };
  });
  await elements['#registerFoodButton'].dispatch('click');
  elements['#foodDescription'].value = '150 g de pollo';
  await elements['#registerFoodForm'].dispatch('submit');
  await settle();
  const message = elements['#foodChatMessages'].children.find((node) => node.dataset.role === 'user');
  assert.ok(message);
  const retry = message.children.find((node) => node.className === 'button-muted food-chat-retry');
  assert.ok(retry);
  elements['#foodDescription'].value = 'También comí arroz';
  await retry.dispatch('click');
  await settle();
  assert.equal(posts.length, 1);
  assert.equal(elements['#foodDescription'].value, 'También comí arroz');
  assert.match(elements['#appNoticeText'].textContent, /cambios sin enviar/);
  assert.ok(message.children.includes(retry));
  elements['#foodDescription'].value = '';
  await retry.dispatch('click');
  await settle();
  assert.equal(posts.length, 2);
  assert.equal(posts[0], posts[1]);
});

test('editing the meal search clears old matches and ignores late results', async () => {
  const pending = [];
  const { elements } = loadFlow('', async (url) => url.startsWith('/api/food-entries?buscar=')
    ? new Promise((resolve) => pending.push(resolve))
    : { ok: true, json: async () => ({}) }, { ids: ['foodHistoryForm', 'foodHistoryResults'] });
  const form = elements['#foodHistoryForm'];
  const list = elements['#foodHistoryResults'];
  form.elements = { query: { value: 'pollo' } };
  const response = { ok: true, json: async () => ({ meals: [{ id: '1', fecha: '2026-12-01', ingredients: 'Pollo' }] }) };
  const first = form.dispatch('submit');
  pending.shift()(response);
  await first;
  assert.equal(list.children.length, 1);
  form.elements.query.value = 'arroz';
  form.dispatch('input');
  assert.equal(list.children.length, 0);
  const second = form.dispatch('submit');
  form.elements.query.value = '';
  form.dispatch('input');
  pending.shift()(response);
  await second;
  assert.equal(list.children.length, 0);
});

test('stale food responses cannot replace a more recent list or saved result', async () => {
  const pending = [];
  const flow = loadFlow('', async (url) => url.startsWith('/api/food-entries?')
    ? new Promise((resolve) => pending.push(resolve))
    : { ok: true, json: async () => ({}) });
  const list = new Element();
  flow.elements['#foodEntriesList'] = list;
  flow.evaluate('renderFoodEntries = (records) => { globalThis.renderedRecords = records; }');
  const first = flow.evaluate("loadFoodEntries('2026-11-09')");
  const second = flow.evaluate("loadFoodEntries('2026-11-10')");
  pending[1]({ ok: true, json: async () => ({ records: [{ id: 'new' }] }) });
  await second;
  pending[0]({ ok: true, json: async () => ({ records: [{ id: 'old' }] }) });
  await first;
  assert.equal(flow.evaluate('renderedRecords[0].id'), 'new');
  const third = flow.evaluate("loadFoodEntries('2026-11-10')");
  flow.evaluate("foodEntriesLoadId += 1; renderFoodEntries([{ id: 'saved' }]);");
  pending[2]({ ok: true, json: async () => ({ records: [{ id: 'before-save' }] }) });
  await third;
  assert.equal(flow.evaluate('renderedRecords[0].id'), 'saved');
});

test('daily steps stay independent but abort older requests and ignore late results', async () => {
  const pending = [];
  const flow = loadFlow('', async (url, options = {}) => url.startsWith('/api/daily-steps?')
    ? new Promise((resolve) => pending.push({ resolve, signal: options.signal }))
    : { ok: true, json: async () => ({}) }, { intl: Intl });
  flow.elements['#dailyStepsCount'] = new Element();
  flow.elements['#dailyStepsEnergy'] = new Element();
  const first = flow.evaluate("loadDailySteps('2026-11-16')");
  const second = flow.evaluate("loadDailySteps('2026-11-17')");
  assert.equal(pending[0].signal.aborted, true);
  pending[1].resolve({ ok: true, json: async () => ({ stepsCount: 200, caloriesKcal: null }) });
  await second;
  pending[0].resolve({ ok: true, json: async () => ({ stepsCount: 100, caloriesKcal: null }) });
  await first;
  assert.equal(flow.elements['#dailyStepsCount'].textContent, '200');
});

test('biometric history shares requests, caches all periods, invalidates on writes and ignores stale renders', async () => {
  const pending = [];
  const flow = loadFlow('', async (url, options = {}) => url.startsWith('/api/biometrics?')
    ? new Promise((resolve) => pending.push({ resolve, signal: options.signal }))
    : { ok: true, status: 200, json: async () => ({}) }, { intl: Intl });
  const panel = new Element();
  const chart = new Element();
  chart.closest = () => panel;
  flow.elements['#progressBiometricsCharts'] = chart;
  flow.elements['#progressBiometricsCaption'] = new Element();
  const first = flow.evaluate("loadBiometricTrends(7, '2026-11-16')");
  const shared = flow.evaluate("loadBiometricTrends(7, '2026-11-16')");
  assert.equal(pending.length, 1);
  pending[0].resolve({ ok: true, json: async () => ({ records: [] }) });
  await Promise.all([first, shared]);
  await flow.evaluate("loadBiometricTrends(7, '2026-11-16')");
  assert.equal(pending.length, 1);
  await flow.evaluate("window.fetch('/api/biometrics', { method: 'POST' })");
  const invalidated = flow.evaluate("loadBiometricTrends(7, '2026-11-16')");
  assert.equal(pending.length, 2);
  const latest = flow.evaluate("loadBiometricTrends(7, '2026-11-17')");
  assert.equal(pending.length, 2, 'el cambio de periodo reutiliza el historial completo');
  assert.equal(pending[1].signal.aborted, false);
  pending[1].resolve({ ok: true, json: async () => ({ records: [] }) });
  await latest;
  await invalidated;
  const caption = flow.elements['#progressBiometricsCaption'].textContent;
  assert.match(caption, /2026-11-17/);
  assert.equal(panel.attributes['aria-busy'], 'false');
});

test('tendencias conserva cada métrica y distingue el peso observado de la TMB estimada', async () => {
  const records = [
    { measuredAt: '2026-11-10', source: 'bia', weightKg: 70, bodyFatPct: 22 },
    ...[11, 12, 13, 14, 15].map(day => ({ measuredAt: `2026-11-${day}`, source: 'manual', weightKg: 71 })),
    { measuredAt: '2026-11-16', source: 'mifflin', weightKg: 71, restingMetabolismKcal: 1500 },
  ];
  const flow = loadFlow('', async () => ({ ok: true, json: async () => ({ records }) }), { intl: Intl });
  const charts = new Element();
  flow.elements['#progressBiometricsCharts'] = charts;
  flow.elements['#progressBiometricsCaption'] = new Element();
  flow.evaluate('document.createElementNS = document.createElement');
  await flow.evaluate("loadBiometricTrends(7, '2026-11-16')");
  const details = Object.fromEntries(charts.children.map(card => [card.children[0].textContent, card.children[2].textContent]));
  assert.match(flow.elements['#progressBiometricsCaption'].textContent, /peso \(6\)/);
  assert.doesNotMatch(details.Peso, /2026-11-16/);
  assert.match(details['Grasa corporal'], /2026-11-10: 22 % \(BIA\)/);
  assert.match(details['Metabolismo basal'], /estimación Mifflin/);
});

test('gráfica biométrica traza todos los puntos en fechas reales y cambia de métrica', async () => {
  const records = [
    { measuredAt: '2024-06-01', source: 'manual', weightKg: 75, bodyFatPct: null },
    { measuredAt: '2026-11-10', source: 'bia', weightKg: 72, bodyFatPct: 24 },
    { measuredAt: '2026-11-13', source: 'manual', weightKg: 71.5, bodyFatPct: 23.5 },
    { measuredAt: '2026-11-16', source: 'bia', weightKg: 71, bodyFatPct: 23 },
  ];
  const flow = loadFlow('', async () => ({ ok: true, json: async () => ({ records }) }), { intl: Intl });
  flow.elements['#progressBiometricsCharts'] = new Element();
  flow.elements['#progressBiometricsCaption'] = new Element();
  const overview = new Element();
  const selector = new Element();
  selector.value = 'weightKg';
  flow.elements['#progressBiometricOverview'] = overview;
  flow.elements['#progressBiometricMetric'] = selector;
  flow.evaluate('document.createElementNS = document.createElement');
  await flow.evaluate("loadBiometricTrends(7, '2026-11-16')");
  assert.match(overview.children[0].attributes['aria-label'], /4 registros/);
  assert.match(overview.children[0].attributes['aria-label'], /2024-06-01/);
  assert.equal(overview.children[0].children.filter(child => child.attributes['aria-label']?.includes('manual') || child.attributes['aria-label']?.includes('BIA')).length, 4);
  selector.value = 'bodyFatPct';
  selector.onchange();
  assert.match(overview.children[0].attributes['aria-label'], /Grasa corporal/);
  assert.match(overview.children[1].textContent, /23 %/);
});

test('training retry keeps its payload and backup on conflict without polling analysis', async () => {
  const urls = [];
  const flow = loadFlow('', async (url) => {
    urls.push(url);
    return { ok: false, status: 409, json: async () => ({ error: 'La clave de reintento ya corresponde a otro registro.' }) };
  }, { ids: ['trainingModal', 'addTrainingButton', 'trainingDescription', 'trainingAnalyzeButton',
    'trainingLoading', 'trainingLoadingText', 'trainingFeedback', 'trainingChatMessages',
    'syncGarminTrainingButton', 'trainingModeToggle', 'trainingDescriptionFields', 'trainingButtonLoading'] });
  flow.evaluate(`
    pendingTrainingSave = { expiresAt: Date.now() + 60000, timezone: 'UTC',
      body: { requestId: 'same-key', date: '2026-11-17', description: 'Correr' } };
    draftStorage('training', pendingTrainingSave);
    trainingSessionReady = true;
    startTrainingProgress = () => { throw new Error('Retry must not poll analysis'); };
  `);
  const before = flow.evaluate('JSON.stringify(pendingTrainingSave)');
  await flow.elements['#trainingAnalyzeButton'].dispatch('click');
  await settle();
  assert.equal(flow.evaluate('JSON.stringify(pendingTrainingSave)'), before);
  assert.equal(flow.evaluate("JSON.stringify(draftStorage('training'))"), before);
  assert.ok(urls.includes('/api/training-entries'));
  assert.ok(!urls.some((url) => url.startsWith('/api/training-progress') || url === '/api/training-analysis'));
});

test('Garmin sync summary omits skipped activities and reports actual daily values', async () => {
  const flow = loadFlow('', async (url) => url === '/api/integrations/garmin/sync'
    ? { ok: true, json: async () => ({
      activities: 4, saved: 1, updated: 2, unchanged: 0, skipped: 1, activitiesUnavailable: false,
      dailySummaries: [{ date: '2026-11-20', stepsCount: 8456, activeKilocalories: 410, stepsSaved: true, activeCaloriesSaved: true }],
    }) }
    : { ok: true, json: async () => ({}) }, {
    ids: ['syncGarminTrainingButton', 'trainingFeedback', 'trainingChatMessages', 'daySelect'],
    intl: Intl,
  });
  flow.evaluate('loadTrainingEntries = async () => true; loadDailySteps = async () => true;');
  flow.elements['#daySelect'].value = '2026-11-20';
  await flow.elements['#syncGarminTrainingButton'].dispatch('click');

  const message = flow.elements['#trainingFeedback'].textContent;
  assert.match(message, /1 actividad nueva guardada; 2 actividades actualizadas por cambios en Garmin/);
  assert.match(message, /Resumen Garmin 2026-11-20: 8,456 pasos guardados; 410 kcal activas guardadas/);
  assert.doesNotMatch(message, /sin cambios/);
  assert.doesNotMatch(message, /no se pudieron importar|no importables|skipped/i);
});

test('training save warns about refresh failure without preserving a resend payload', async () => {
  const flow = loadFlow('', async () => ({ ok: true, json: async () => ({ ok: true, savedAt: '11:00' }) }), {
    ids: ['trainingModal', 'trainingLoadingText', 'trainingFeedback'],
  });
  flow.evaluate(`
    pendingTrainingSave = { expiresAt: Date.now() + 60000, timezone: 'UTC',
      body: { requestId: 'same-key', date: '2026-11-17' } };
    draftStorage('training', pendingTrainingSave);
    loadTrainingEntries = async () => false;
  `);
  await flow.evaluate('savePendingTraining(trainingOpenGeneration)');
  assert.equal(flow.evaluate('pendingTrainingSave'), null);
  assert.equal(flow.evaluate("draftStorage('training')"), null);
  assert.match(flow.elements['#trainingFeedback'].textContent, /guardado.*No se pudo actualizar la vista/);
  assert.match(flow.elements['#appNoticeText'].textContent, /no vuelvas a guardar/);
});

test('stopping training progress does not wait for a hung request', async () => {
  let signal;
  const flow = loadFlow('', (url, options) => url.startsWith('/api/training-progress?')
    ? (signal = options.signal, new Promise(() => {}))
    : Promise.resolve({ ok: true, json: async () => ({}) }));
  const progress = flow.evaluate("startTrainingProgress('test', () => document.createElement('div'))");
  await progress.stop('Terminado.');
  assert.equal(signal.aborted, true);
});

test('training and plan progress backs off on unchanged stages, resets on change and stops on 401', async () => {
  const timers = [];
  const labels = ['Generando', 'Generando', 'Generando', 'Generando', 'Generando', 'Validando'];
  let requests = 0;
  const flow = loadFlow('', async (url) => {
    if (!url.startsWith('/api/training-progress?')) return { ok: true, json: async () => ({}) };
    const label = labels[requests++];
    return label ? { ok: true, status: 200, json: async () => ({ progress: { label } }) }
      : { ok: false, status: 401, json: async () => ({}) };
  }, { setTimeout: (callback, ms) => { timers.push({ callback, ms }); return 0; } });
  await settle();
  timers.length = 0;
  const progress = flow.evaluate("startTrainingProgress('adaptive', () => document.createElement('div'))");
  for (const delay of [1000, 2000, 4000, 5000, 5000, 1000]) {
    await settle();
    const timer = timers.shift();
    assert.equal(timer?.ms, delay);
    timer.callback();
  }
  await settle();
  assert.equal(requests, 7);
  assert.equal(timers.length, 0);
  await progress.stop('Terminado.');
});

test('temporary drafts survive a reload, expire, and are isolated by account', () => {
  const storage = new Map();
  const first = loadFlow('', undefined, { storage });
  first.evaluate("draftStorage('plan', { draftToken: 'signed', expiresAt: Date.now() + 60000 })");
  const restored = loadFlow('', undefined, { storage });
  assert.equal(restored.evaluate("draftStorage('plan').draftToken"), 'signed');
  const other = loadFlow('', undefined, { storage, scope: 'b'.repeat(64) });
  assert.equal(other.evaluate("draftStorage('plan')"), null);
  first.evaluate("draftStorage('plan', { draftToken: 'expired', expiresAt: Date.now() - 1 })");
  assert.equal(restored.evaluate("draftStorage('plan')"), null);
});

test('a pending training save survives reload and retries without another model analysis', async () => {
  const storage = new Map();
  const ids = ['trainingModal', 'addTrainingButton', 'trainingDescription', 'trainingAnalyzeButton', 'trainingLoading', 'trainingLoadingText', 'trainingFeedback', 'trainingChatMessages', 'syncGarminTrainingButton', 'trainingModeToggle', 'trainingDescriptionFields', 'trainingButtonLoading'];
  const posts = [];
  let analyses = 0;
  const fetch = async (url, options = {}) => {
    if (url === '/api/training-analysis') {
      analyses += 1;
      return { ok: true, json: async () => ({ analysis: {
        trainingSession: true, activity: 'Correr', durationMinutes: 30, weightKg: 70, met: 7,
        caloriesKcal: 257.3, saveTimeStatus: 'none', biometricContext: { latestWeightKg: 70 }, formula: 'MET × peso × duración',
      } }) };
    }
    if (url === '/api/training-entries') {
      posts.push(options.body);
      return posts.length === 1
        ? { ok: false, status: 503, json: async () => ({ error: 'No se pudo verificar el guardado.' }) }
        : { ok: true, status: 201, json: async () => ({ savedAt: '11:00' }) };
    }
    return { ok: true, json: async () => ({}) };
  };
  const first = loadFlow('', fetch, { ids, storage, intl: Intl });
  await settle();
  first.elements['#trainingChatMessages'].querySelectorAll = () => (first.elements['#trainingChatMessages'].children || [])
    .filter((node) => node.dataset.role === 'user').map((node) => node.children.find((child) => child.className === 'food-chat-text'));
  first.elements['#trainingDescription'].value = 'Corrí 30 minutos';
  first.elements['#daySelect'].value = '2026-11-10';
  first.evaluate('trainingSessionReady = true;');
  await first.elements['#trainingAnalyzeButton'].dispatch('click');
  assert.equal(first.elements['#trainingAnalyzeButton'].textContent, 'Reintentar guardado');
  assert.equal(JSON.parse(posts[0]).description, 'Corrí 30 minutos');
  assert.equal(JSON.parse(posts[0]).date, '2026-11-10');
  assert.match(JSON.parse(posts[0]).savedAt, /^\d{2}:\d{2}$/);
  const reloaded = loadFlow('', fetch, { ids, storage });
  reloaded.evaluate('trainingSessionReady = true;');
  await reloaded.elements['#trainingAnalyzeButton'].dispatch('click');
  assert.equal(analyses, 1);
  assert.equal(posts.length, 2);
  assert.equal(posts[0], posts[1]);
  assert.equal(reloaded.evaluate("draftStorage('training')"), null);
});

test('generating and saving a plan never replaces the active dashboard targets', async () => {
  const ids = ['trainingPlanGoals', 'sendTrainingPlanGoals', 'saveTrainingPlan', 'goToSavedTrainingPlans', 'trainingPlanDialog', 'createTrainingPlanButton', 'trainingPlanButtonLoading', 'planChatMessages', 'planLoading', 'planSummaryText', 'savedTrainingPlans'];
  const macros = { proteinas_g: 140, carbohidratos_g: 220, grasas_g: 65, calorias_kcal: 2000 };
  const flow = loadFlow('', async (url) => ({ ok: true, json: async () =>
    url === '/api/training-plan' ? { plan: 'Borrador', goals: 'Ganar fuerza', macros, runId: 'draft', revision: 1, expiresAt: Date.now() + 60000 }
      : url === '/api/training-plans' ? { id: '41', createdAt: '2026-11-10T17:00:00Z', plans: [] } : {} }),
  { ids, intl: Intl, elements: { 'label[for="trainingPlanGoals"]': new Element() } });
  await settle();
  flow.evaluate('selectedActiveTrainingPlan = { macros: { calorias_kcal: 1800 } }; setTrainingPlanTargets(selectedActiveTrainingPlan.macros);');
  flow.elements['#trainingPlanGoals'].value = 'Ganar fuerza';
  await flow.elements['#sendTrainingPlanGoals'].dispatch('click');
  assert.equal(flow.evaluate('trainingPlanTargets.calorias_kcal'), 1800);
  assert.equal(flow.evaluate('generatedTrainingMacros.calorias_kcal'), 2000);
  await flow.elements['#saveTrainingPlan'].dispatch('click');
  assert.equal(flow.evaluate('savedTrainingPlan'), true);
  assert.equal(flow.evaluate('trainingPlanTargets.calorias_kcal'), 1800);
  assert.equal(flow.evaluate("draftStorage('plan')"), null);
});

test('plan refinement and saving cannot overlap, and stale replies cannot restore cancelled state', async () => {
  const ids = ['trainingPlanGoals', 'sendTrainingPlanGoals', 'saveTrainingPlan', 'goToSavedTrainingPlans',
    'trainingPlanDialog', 'createTrainingPlanButton', 'trainingPlanButtonLoading', 'planChatMessages',
    'planLoading', 'planSummaryText', 'savedTrainingPlans'];
  let finishRefine;
  let finishSave;
  const calls = [];
  const macros = { proteinas_g: 140, carbohidratos_g: 220, grasas_g: 65, calorias_kcal: 2000 };
  const flow = loadFlow('', (url) => {
    calls.push(url);
    if (url === '/api/training-plan/refine') return new Promise((resolve) => { finishRefine = resolve; });
    if (url === '/api/training-plans') return new Promise((resolve) => { finishSave = resolve; });
    return Promise.resolve({ ok: true, json: async () => ({}) });
  }, { ids, intl: Intl, elements: { 'label[for="trainingPlanGoals"]': new Element() } });
  await settle();
  calls.length = 0;
  flow.evaluate(`
    trainingPlanSessionReady = true;
    generatedTrainingPlan = 'Original'; generatedTrainingPlanRunId = 'draft';
    generatedTrainingGoals = 'Fuerza'; generatedTrainingMacros = ${JSON.stringify(macros)};
    startTrainingProgress = () => ({ stop: async () => {} });
  `);
  flow.elements['#trainingPlanGoals'].value = 'Tres días';
  const refining = flow.elements['#sendTrainingPlanGoals'].dispatch('click');
  await settle();
  assert.equal(flow.elements['#saveTrainingPlan'].disabled, true);
  await flow.elements['#saveTrainingPlan'].dispatch('click');
  assert.equal(calls.filter((url) => url === '/api/training-plans').length, 0);
  finishRefine({ ok: true, json: async () => ({ plan: 'Revisado', goals: 'Fuerza', macros, runId: 'draft', revision: 2 }) });
  await refining;
  assert.equal(flow.elements['#saveTrainingPlan'].disabled, false);
  const saving = flow.elements['#saveTrainingPlan'].dispatch('click');
  await settle();
  assert.equal(flow.elements['#sendTrainingPlanGoals'].disabled, true);
  flow.elements['#trainingPlanGoals'].value = 'Cuatro días';
  await flow.elements['#sendTrainingPlanGoals'].dispatch('click');
  await flow.elements['#saveTrainingPlan'].dispatch('click');
  assert.equal(calls.filter((url) => url === '/api/training-plan/refine').length, 1);
  assert.equal(calls.filter((url) => url === '/api/training-plans').length, 1);
  finishSave({ ok: false, json: async () => ({ error: 'Fallo temporal' }) });
  await saving;
  assert.equal(flow.elements['#sendTrainingPlanGoals'].disabled, false);
  assert.equal(flow.evaluate('generatedTrainingPlan'), 'Revisado');

  const late = flow.elements['#sendTrainingPlanGoals'].dispatch('click');
  await settle();
  flow.evaluate(`
    trainingPlanGeneration += 1; trainingPlanGenerating = false;
    trainingPlanSessionActive = false; generatedTrainingPlan = null;
    trainingPlanSendButton.disabled = true; planLoading.hidden = false;
  `);
  finishRefine({ ok: true, json: async () => ({ plan: 'Respuesta cancelada', macros, runId: 'draft' }) });
  await late;
  assert.equal(flow.evaluate('trainingPlanSessionActive'), false);
  assert.equal(flow.evaluate('generatedTrainingPlan'), null);
  assert.equal(flow.elements['#sendTrainingPlanGoals'].disabled, true);
  assert.equal(flow.elements['#planLoading'].hidden, false);
});

test('reopening plans restores a signed backup before displaying it or requesting changes', async () => {
  const ids = ['trainingPlanGoals', 'sendTrainingPlanGoals', 'saveTrainingPlan', 'goToSavedTrainingPlans', 'trainingPlanDialog', 'createTrainingPlanButton', 'trainingPlanButtonLoading', 'planChatMessages', 'planLoading', 'planSummaryText'];
  const storage = new Map();
  const initial = loadFlow('', undefined, { storage });
  initial.evaluate("draftStorage('plan', { draftToken: 'signed-backup', expiresAt: Date.now() + 60000 })");
  const calls = [];
  const macros = { proteinas_g: 140, carbohidratos_g: 220, grasas_g: 65, calorias_kcal: 2000 };
  const restored = loadFlow('', async (url, options = {}) => {
    calls.push([url, options]);
    return { ok: true, json: async () => url === '/api/training-plan/restore'
      ? { plan: 'Borrador recuperado', goals: 'Ganar fuerza', macros, runId: 'draft', revision: 1 }
      : url === '/api/training-plan/refine'
        ? { plan: 'Borrador modificado', goals: 'Ganar fuerza', macros, runId: 'draft', revision: 2, expiresAt: Date.now() + 60000 } : {} };
  }, { ids, storage, intl: Intl, elements: { 'label[for="trainingPlanGoals"]': new Element() } });
  await restored.elements['#createTrainingPlanButton'].dispatch('click');
  assert.equal(restored.elements['#trainingPlanDialog'].open, true);
  assert.equal(restored.evaluate('generatedTrainingPlan'), 'Borrador recuperado');
  assert.equal(restored.evaluate('generatedTrainingGoals'), 'Ganar fuerza');
  restored.elements['#trainingPlanGoals'].value = 'Tres días';
  await restored.elements['#sendTrainingPlanGoals'].dispatch('click');
  const refine = calls.find(([url]) => url === '/api/training-plan/refine');
  assert.equal(JSON.parse(refine[1].body).revision, 1);
  assert.equal(JSON.parse(refine[1].body).draftToken, undefined);
  assert.equal(calls.some(([url]) => url === '/api/training-plan'), false);
  assert.equal(restored.evaluate("draftStorage('plan').revision"), 2);
});

test('clarification applies multiple preview edits together in the reply composer', async () => {
  const foodPosts = [];
  const { elements } = loadFlow('', async (url, options = {}) => {
    if (url === '/api/food-entries') {
      foodPosts.push(options);
      return { ok: true, json: async () => ({ state: 'requiere_aclaracion', requestId: '123e4567-e89b-42d3-a456-426614174000', question: '¿Cuántos gramos?', messages: [{ role: 'assistant', content: '¿Cuántos gramos?' }], previewItems: [
      { sourceText: 'Pollo', name: 'Pollo', quantityText: '100 g', quantityGrams: 100, macroStatus: 'estimado', macros: { energyKcal: 165, proteinG: 31, carbohydrateG: 0, fatG: 4 } },
      { sourceText: 'Arroz', name: 'Arroz', quantityText: '50 g', quantityGrams: 50, macroStatus: 'estimado', macros: { energyKcal: 65, proteinG: 1, carbohydrateG: 14, fatG: 0 } },
      ] }) };
    }
    return { ok: true, json: async () => ({ progress: null }) };
  });
  await elements['#registerFoodButton'].dispatch('click');
  elements['#foodDescription'].value = 'pollo';
  await elements['#registerFoodForm'].dispatch('submit');
  await settle();
  const preview = elements['#foodChatMessages'].children.find((child) => child.className === 'food-chat-preview');
  assert.ok(preview);
  const chatChildren = elements['#foodChatMessages'].children;
  const questionIndex = chatChildren.findIndex((child) => child.dataset.role === 'assistant'
    && child.children?.[1]?.textContent === '¿Cuántos gramos?');
  assert.ok(questionIndex > chatChildren.indexOf(preview), 'La pregunta debe aparecer después de los campos editables');
  const rows = preview.children.filter((child) => child.className === 'food-preview-row');
  const description = elements['#foodDescription'];
  assert.equal(description.required, true);
  rows[0].children[1].value = '125 g';
  await rows[0].children[1].dispatch('input');
  assert.equal(rows[0].children[3].hidden, true);
  assert.match(rows[0].children[2].textContent, /recalcular/i);
  assert.ok(!rows[1].children[3].hidden);
  assert.equal(description.value, '');
  assert.equal(description.required, false);
  rows[0].children[1].value = '100 g';
  await rows[0].children[1].dispatch('input');
  assert.equal(rows[0].children[3].hidden, false);
  assert.match(rows[0].children[3].textContent, /165 kcal/);
  assert.equal(rows[0].children[2].textContent, 'Macros estimados');
  assert.equal(description.required, true);
  rows[0].children[0].value = 'Pollo asado';
  await rows[0].children[0].dispatch('input');
  assert.equal(rows[0].children[3].hidden, true);
  rows[0].children[1].value = '150 g';
  elements['#foodDescription'].value = 'El arroz ya estaba cocido.';
  await rows[0].children[1].dispatch('input');
  rows[1].children[1].value = '75 g';
  await rows[1].children[1].dispatch('input');
  assert.equal(elements['#foodDescription'].value, 'El arroz ya estaba cocido.');
  assert.equal(preview.children.at(-1).textContent, 'Aplicar 2 cambios');
  await preview.children.at(-1).dispatch('click');
  await settle();
  assert.match(JSON.parse(foodPosts[1].body).descripcion, /El arroz ya estaba cocido/);
  const sentEdits = JSON.parse(foodPosts[1].body).previewEdits;
  assert.equal(sentEdits.length, 2);
  assert.equal(sentEdits[0].name, 'Pollo asado');
  assert.equal(sentEdits[1].quantityText, '75 g');
  assert.equal(description.required, true);
});

test('restored food drafts place their current question after the editable preview without duplicating it', async () => {
  for (const questionInMessages of [false, true]) {
    const question = '¿Cuántos gramos de pollo consumiste?';
    const messages = [{ role: 'user', content: 'Pollo' }];
    if (questionInMessages) messages.push({ role: 'assistant', content: question },
      { role: 'assistant', content: 'Puedes editar las cantidades.' });
    const flow = loadFlow('', async () => ({ ok: true, json: async () => ({ draft: {
      requestId: 'draft', fecha: '2026-11-18', question, messages,
      previewItems: [{ name: 'Pollo', quantityGrams: null }],
    } }) }));
    await flow.evaluate("restoreFoodDraft(document.querySelector('#foodEntryFeedback'))");
    const children = flow.elements['#foodChatMessages'].children;
    const previewIndex = children.findIndex((child) => child.className === 'food-chat-preview');
    const questions = children.filter((child) => child.dataset.role === 'assistant' && child.children?.[1]?.textContent === question);
    assert.equal(questions.length, 1);
    assert.ok(previewIndex >= 0);
    assert.equal(children.at(-2).className, 'food-chat-preview');
    assert.equal(children.at(-1), questions[0]);
  }
});

test('More tab switches the visible section and scrolls only after activation', () => {
  const tabs = ['today', 'progress', 'more'].map((dashboardTab) => Object.assign(new Element(), { dataset: { dashboardTab } }));
  const views = ['today', 'progress', 'more'].map((dashboardView) => Object.assign(new Element(), { dataset: { dashboardView }, hidden: true }));
  const scrolls = [];
  views.forEach((view) => { view.scrollIntoView = (options) => scrolls.push([view.dataset.dashboardView, options]); });
  const nodeList = (items) => ({ length: items.length, forEach: (callback) => items.forEach(callback), [Symbol.iterator]: function* () { yield* items; } });
  const document = {
    addEventListener() {},
    querySelector: () => null,
    querySelectorAll: (selector) => selector === '[data-dashboard-tab]' ? nodeList(tabs) : selector === '[data-dashboard-view]' ? nodeList(views) : nodeList([]),
  };
  const window = { fetch: async () => ({ ok: true }), addEventListener() {}, location: { search: '', href: 'http://localhost/dashboard_nutricional.html', pathname: '/dashboard_nutricional.html', assign() {} } };
  vm.runInNewContext(readFileSync(require.resolve('./onboarding-flow.js'), 'utf8'), { document, window, fetch: async () => ({ ok: true }), Intl, URL, URLSearchParams, navigator: { wakeLock: null }, setTimeout: (callback, ms) => { if (ms <= 1500) setImmediate(callback); return 0; }, clearTimeout() {} });
  assert.deepEqual(scrolls, []);
  tabs[2].dispatch('click');
  assert.equal(views[2].hidden, false);
  assert.equal(views[0].hidden, true);
  assert.equal(tabs[2].attributes['aria-current'], 'page');
  assert.deepEqual(scrolls, [['more', { block: 'start', behavior: 'smooth' }]]);
  assert.equal(tabs[2].focused, undefined);
});

test('day-type controls are replaced by a time-ordered food list region', () => {
  const html = readFileSync(require.resolve('./dashboard_nutricional.html'), 'utf8');
  assert.match(html, /id="foodEntriesList"/);
  assert.match(html, /con su hora, alimentos y macros/i);
  for (const id of ['dayTypeSelect', 'applyDayTypeButton', 'dayTypeImpact']) assert.doesNotMatch(html, new RegExp(`id="${id}"`));
});

test('More preferences editor shares modal controls and saves changes', async () => {
  const { elements, requests } = loadFlow();
  await elements['#morePreferencesButton'].dispatch('click');
  assert.equal(elements['#preferencesEditDialog'].open, true);
  assert.equal(elements['#editDietPattern'].value, 'vegano');
  elements['#editDietPattern'].value = 'vegetariano';
  await elements['#preferencesEditForm'].dispatch('submit');
  assert.equal(elements['#preferencesEditDialog'].open, false);
  const save = requests.find(([url, options]) => url === '/api/onboarding/preferences' && options?.method === 'POST');
  assert.ok(save);
  assert.equal(JSON.parse(save[1].body).patronAlimentario, 'vegetariano');
});

test('More preferences repeats the onboarding field guidance', () => {
  const dashboard = readFileSync(require.resolve('./dashboard_nutricional.html'), 'utf8');
  const onboarding = readFileSync(require.resolve('./preferencias.html'), 'utf8');
  for (const message of [
    'Este campo es para gustos, no para alergias o restricciones médicas; esas requieren un registro separado.',
    'Se guardan como datos personales de salud para dar contexto; no modifican tratamientos ni sustituyen indicaciones médicas.',
  ]) {
    assert.ok(dashboard.includes(message) && onboarding.includes(message));
  }
});

test('More account and edit forms expose a working X close control', async () => {
  const { elements, requests } = loadFlow();
  elements['#deleteAccountButton'].dispatch('click');
  assert.equal(elements['#deleteAccountDialog'].open, true);
  assert.equal(elements['#deleteAccountPassword'].value, '');
  elements['#closeDeleteAccount'].dispatch('click');
  assert.equal(elements['#deleteAccountDialog'].open, false);

  await elements['#morePreferencesButton'].dispatch('click');
  elements['#closePreferencesEdit'].dispatch('click');
  assert.equal(elements['#preferencesEditDialog'].open, false);

  assert.equal(requests.some(([url]) => url === '/api/auth/logout'), false);
});
