function syncKeyboardViewport() {
  const viewport = window.visualViewport;
  if (!viewport) return;
  document.documentElement.style.setProperty('--keyboard-viewport-height', `${viewport.height}px`);
  document.documentElement.style.setProperty('--keyboard-viewport-top', `${viewport.offsetTop}px`);
}
syncKeyboardViewport();
window.visualViewport?.addEventListener('resize', syncKeyboardViewport);
window.visualViewport?.addEventListener('scroll', syncKeyboardViewport);

const loginForm = document.querySelector('#loginForm');
const registerForm = document.querySelector('#registerForm');
const errorMessage = document.querySelector('#errorMessage');
const modeButtons = document.querySelectorAll('[data-mode]');
const appNoticeDialog = document.querySelector('#appNoticeDialog');
let appNoticeTimer;
const recordDeleteConfirmDialog = document.querySelector('#recordDeleteConfirmDialog');
const notificationsDialog = document.querySelector('#notificationsDialog');
const notificationsList = document.querySelector('#notificationsList');
const notificationsStatus = document.querySelector('#notificationsStatus');
const notificationsBadge = document.querySelector('#notificationsBadge');
const notificationsButton = document.querySelector('#notificationsButton');
const notificationsFilter = document.querySelector('#notificationsFilter');
let notificationItems = [];
const sessionExpiredMessage = 'La sesión expiró. Inicia sesión de nuevo.';
let redirectingToLogin = false;
let progressDataCache = null;
let progressCacheRevision = 0;
const progressRequests = new Map();
let biometricTrendsLoadId = 0;
let biometricTrendsCache = null;
let biometricTrendsRequest = null;
const fetchWithSessionRedirect = window.fetch.bind(window);
window.fetch = async (...args) => {
  const response = await fetchWithSessionRedirect(...args);
  const request = args[0];
  const method = String(args[1]?.method || request?.method || 'GET').toUpperCase();
  if (response.ok && method !== 'GET' && String(request?.url || request).includes('/api/')) {
    progressDataCache = null;
    progressCacheRevision += 1;
    progressRequests.clear();
    biometricTrendsCache = null;
    plicometricProgressCache = null;
    biometricTrendsRequest?.controller.abort();
    biometricTrendsRequest = null;
  }
  if (response.status === 401 && location.pathname !== '/login.html' && !redirectingToLogin) {
    const message = await response.clone().json().then((data) => data.error).catch(() => '');
    if (message === sessionExpiredMessage) {
      redirectingToLogin = true;
      navigateWithNotice(message, '/login.html');
    }
  }
  return response;
};

let screenWakeLock = null;
let screenWakeLockRequest = null;
const analysisDialogs = ['#registerFoodDialog', '#trainingModal', '#trainingPlanDialog'];
function hasAnalysisDialogOpen() { return analysisDialogs.some((selector) => document.querySelector(selector)?.open); }
let analysisHistoryActive = false;
let analysisHistoryState;
async function requestScreenWakeLock() {
  if (!hasAnalysisDialogOpen() || !navigator.wakeLock || document.visibilityState !== 'visible' || screenWakeLock || screenWakeLockRequest) return;
  screenWakeLockRequest = navigator.wakeLock.request('screen').then((sentinel) => {
    screenWakeLock = sentinel;
    sentinel.addEventListener('release', () => { if (screenWakeLock === sentinel) screenWakeLock = null; }, { once: true });
    if (document.visibilityState !== 'visible' || !hasAnalysisDialogOpen()) void sentinel.release();
  }).catch(() => {}).finally(() => { screenWakeLockRequest = null; });
  await screenWakeLockRequest;
}
if (document.querySelector('#todayView')) {
  const wakeLockObserver = new MutationObserver(() => {
    if (hasAnalysisDialogOpen()) {
      void requestScreenWakeLock();
      if (!analysisHistoryActive) {
        analysisHistoryState = history.state;
        history.pushState({ ...(history.state && typeof history.state === 'object' ? history.state : {}), nutriAnalysisDialog: true }, '');
        analysisHistoryActive = true;
      }
    } else {
      if (screenWakeLock) { void screenWakeLock.release(); screenWakeLock = null; }
      if (analysisHistoryActive) {
        history.replaceState(analysisHistoryState, '');
        analysisHistoryActive = false;
      }
    }
  });
  for (const selector of analysisDialogs) {
    const dialog = document.querySelector(selector);
    if (dialog) wakeLockObserver.observe(dialog, { attributes: true, attributeFilter: ['open'] });
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && hasAnalysisDialogOpen()) void requestScreenWakeLock();
  });
}

const trainingPlanGoalsInput = document.querySelector('#trainingPlanGoals');
const trainingPlanGoalsLabel = document.querySelector('label[for="trainingPlanGoals"]');
const trainingPlanSendButton = document.querySelector('#sendTrainingPlanGoals');
const trainingPlanSaveButton = document.querySelector('#saveTrainingPlan');
const goToSavedTrainingPlansButton = document.querySelector('#goToSavedTrainingPlans');
const trainingPlanDialog = document.querySelector('#trainingPlanDialog');
const trainingPlanTrigger = document.querySelector('#createTrainingPlanButton');
const trainingPlanTriggerLoading = document.querySelector('#trainingPlanButtonLoading');
const planChatMessages = document.querySelector('#planChatMessages');
const planLoading = document.querySelector('#planLoading');
const planSummaryText = document.querySelector('#planSummaryText');
const savedTrainingPlansList = document.querySelector('#savedTrainingPlans');
let generatedTrainingPlan = null;
let generatedTrainingPlanRunId = null;
let trainingPlanSessionActive = false;
let generatedTrainingGoals = null;
let generatedTrainingMacros = null;
let savedTrainingPlan = false;
let savedTrainingPlans = [];
let savedTrainingPlansLoadId = 0;
const savedPlansSection = savedTrainingPlansList?.closest('details');
let savedPlansNeedLoad = true;
let selectedActiveTrainingPlan = null;
let trainingPlanTargets = null;
let trainingPlanSessionReady = true;
let trainingPlanGeneration = 0;
let trainingPlanCancelPending = false;
let trainingPlanSaving = false;
let trainingPlanGenerating = false;
let generatedTrainingRevision = 0;
let creatingPlanId = null;

function usePlanRevision(result) {
  generatedTrainingPlan = result.plan;
  generatedTrainingPlanRunId = result.runId;
  generatedTrainingGoals = result.goals;
  generatedTrainingMacros = result.macros;
  generatedTrainingRevision = result.revision;
  const asking = result.state === 'requiere_aclaracion';
  appendTrainingPlanMessage('assistant', asking ? result.question : result.plan);
  trainingPlanGoalsLabel.textContent = asking ? 'Tu respuesta' : '¿Qué quieres cambiar del borrador?';
  trainingPlanGoalsInput.placeholder = asking ? 'Responde la pregunta para continuar…' : 'Ej.: cambia la rutina a tres días.';
  trainingPlanSendButton.textContent = asking ? 'Responder' : 'Aplicar cambios';
  trainingPlanSaveButton.hidden = trainingPlanSaveButton.disabled = asking;
  if (!draftStorage('plan', { runId: result.runId, revision: result.revision, expiresAt: result.expiresAt })) notifyApp('No se pudo guardar la referencia para recuperar el borrador.', 'info');
}

async function refreshChangedPlan() {
  const response = await fetch('/api/training-plan/restore', {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ runId: generatedTrainingPlanRunId }),
  });
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 409) {
      draftStorage('plan', null);
      generatedTrainingPlan = generatedTrainingPlanRunId = null;
      trainingPlanSaveButton.hidden = true;
      trainingPlanSendButton.textContent = 'Generar plan';
    }
    throw new Error(result.error || 'No se pudo recuperar la revisión actual.');
  }
  usePlanRevision(result);
  throw new Error('El borrador cambió en otra pestaña. Revisa la versión actual antes de continuar.');
}

function draftStorage(name, value) {
  const scope = document.body?.dataset.draftStorageScope;
  if (!/^[a-f0-9]{64}$/.test(scope || '')) return null;
  const key = `nutriDraft:${scope}:${name}`;
  try {
    if (value === null) { sessionStorage.removeItem(key); return null; }
    if (value !== undefined) { sessionStorage.setItem(key, JSON.stringify(value)); return value; }
    const draft = JSON.parse(sessionStorage.getItem(key) || 'null');
    if (draft && Number.isFinite(draft.expiresAt) && draft.expiresAt > Date.now()) return draft;
    sessionStorage.removeItem(key);
    if (draft) notifyApp(name === 'plan' ? 'El respaldo temporal del plan venció. Genera un plan nuevo.' : 'El respaldo temporal del entrenamiento venció. Revisa los registros antes de volver a enviarlo.', 'info');
  } catch {}
  return null;
}

const tmbExplanation = 'Tasa metabólica basal: energía estimada que el cuerpo utiliza en reposo. No equivale al gasto total diario ni a la meta de ingesta.';
const mifflinExplanation = 'Mifflin-St Jeor es una ecuación que estima el metabolismo basal a partir de edad, sexo, estatura y peso compatibles; es una estimación, no una medición.';

function createFoodRequestId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function appendPlainText(parent, text) {
  if (!text) return;
  const span = document.createElement('span');
  span.textContent = text;
  parent.append(span);
}

function createTermHelp(term, explanation) {
  const details = document.createElement('details');
  details.className = 'term-help';
  const summary = document.createElement('summary');
  summary.textContent = term;
  summary.setAttribute('aria-label', `Explicación de ${term}`);
  const popup = document.createElement('span');
  popup.className = 'term-help-content';
  popup.setAttribute('role', 'note');
  popup.textContent = explanation;
  details.append(summary, popup);
  return details;
}

document.addEventListener('click', (event) => {
  for (const popup of document.querySelectorAll('.term-help[open]')) {
    if (!popup.contains(event.target)) popup.open = false;
  }
});

function appendTextWithTermHelp(parent, content) {
  const text = String(content || '');
  const terms = /\bTMB\b|Mifflin(?:-St Jeor)?/gi;
  let offset = 0;
  for (const match of text.matchAll(terms)) {
    appendPlainText(parent, text.slice(offset, match.index));
    parent.append(createTermHelp(match[0], /^TMB$/i.test(match[0]) ? tmbExplanation : mifflinExplanation));
    offset = match.index + match[0].length;
  }
  appendPlainText(parent, text.slice(offset));
}

function renderAccountTmbSummary(profile) {
  const summary = document.querySelector('#accountTmbSummary');
  if (!summary) return;
  summary.replaceChildren(createTermHelp('TMB', tmbExplanation));
  if (profile?.restingMetabolismKcal == null) {
    appendPlainText(summary, ' estará disponible cuando haya estatura, sexo y peso biométrico compatibles. ');
    summary.append(createTermHelp('Mifflin', mifflinExplanation));
    appendPlainText(summary, ' requiere edad, sexo, estatura y peso compatibles.');
    return;
  }
  if (profile.restingMetabolismSource === 'mifflin') {
    appendPlainText(summary, ' estimada por ');
    summary.append(createTermHelp('Mifflin', mifflinExplanation));
  } else appendPlainText(summary, profile.restingMetabolismSource === 'bia' ? ' reportada por BIA' : ' registrada');
  appendPlainText(summary, `: ${new Intl.NumberFormat('es-MX', { maximumFractionDigits: 0 }).format(Number(profile.restingMetabolismKcal))} kcal.`);
}

function setTrainingPlanTargets(macros) {
  trainingPlanTargets = macros || null;
  renderMacroCards(currentFoodEntries);
}

function scrollChatToLatest(messages) {
  const thread = messages?.parentElement;
  if (thread) thread.scrollTop = thread.scrollHeight;
}

function placeProgressAfterLatestUserMessage(container, bubble) {
  const latestUserMessage = [...container.querySelectorAll('.food-chat-message[data-role="user"]')].at(-1);
  if (latestUserMessage) latestUserMessage.after(bubble);
  else container.append(bubble);
  scrollChatToLatest(container);
}

function appendTrainingPlanMessage(role, content) {
  const bubble = document.createElement('div');
  bubble.className = 'food-chat-message';
  bubble.dataset.role = role;
  const speaker = document.createElement('span');
  speaker.className = 'food-chat-speaker';
  speaker.textContent = role === 'user' ? 'Tú' : role === 'error' ? 'Error' : 'Asistente';
  const text = document.createElement('div');
  text.className = 'food-chat-text';
  appendTextWithTermHelp(text, content);
  bubble.append(speaker, text);
  planChatMessages.append(bubble);
  scrollChatToLatest(planChatMessages);
  return bubble;
}

function startTrainingProgress(progressId, appendMessage) {
  const bubble = appendMessage('assistant', 'Conectando con el análisis…');
  const text = bubble.querySelector('.food-chat-text');
  let currentLabel = 'Conectando con el análisis…';
  let currentAt = Date.now();
  const completed = [];
  let active = true;
  let finalized = false;
  let pollDelay = 1000;
  const controller = new AbortController();
  const finish = (resultLabel) => {
    if (finalized) return;
    completed.push(`✓ ${currentLabel} (${((Date.now() - currentAt) / 1000).toFixed(1)} s)`);
    if (resultLabel) completed.push(`✓ ${resultLabel}`);
    text.textContent = completed.join('\n');
    scrollChatToLatest(bubble.parentElement);
    finalized = true;
  };
  void (async () => {
    while (active) {
      if (!document.hidden) try {
        const response = await fetch(`/api/training-progress?progressId=${encodeURIComponent(progressId)}`, { credentials: 'same-origin', signal: controller.signal });
        if (response.status === 401) {
          active = false;
          finish('Sesión vencida; inicia sesión de nuevo.');
          break;
        }
        const { progress } = response.ok ? await response.json() : {};
        const changed = Boolean(progress?.label && progress.label !== currentLabel);
        pollDelay = changed ? 1000 : Math.min(pollDelay * 2, 5000);
        if (active && changed && text.isConnected) {
          const now = Date.now();
          completed.push(`✓ ${currentLabel} (${((now - currentAt) / 1000).toFixed(1)} s)`);
          currentLabel = progress.label;
          currentAt = now;
          text.textContent = [...completed, `• ${currentLabel}`].join('\n');
          scrollChatToLatest(bubble.parentElement);
        }
      } catch { pollDelay = Math.min(pollDelay * 2, 5000); }
      if (active) await new Promise((resolve) => setTimeout(resolve, pollDelay));
    }
  })();
  return {
    finish,
    async stop(resultLabel) {
      active = false;
      controller.abort();
      finish(resultLabel);
    },
  };
}

function renderSavedTrainingPlans() {
  savedTrainingPlansList.replaceChildren();
  if (!savedTrainingPlans.length) {
    const empty = document.createElement('li');
    empty.className = 'hint';
    empty.textContent = 'Aún no hay planes guardados.';
    savedTrainingPlansList.append(empty);
    savedTrainingPlansList.setAttribute('aria-busy', 'false');
    return;
  }
  for (const plan of savedTrainingPlans) {
    const item = document.createElement('li');
    item.className = 'saved-training-plan-card';
    const details = document.createElement('details');
    details.className = 'saved-training-plan';
    const summary = document.createElement('summary');
    const date = document.createElement('strong');
    const dateLabel = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(plan.createdAt));
    date.textContent = `Plan · ${dateLabel}`;
    const goals = document.createElement('span');
    goals.textContent = `Objetivo: ${plan.goals}`;
    const macros = document.createElement('span');
    const formatMacro = (value, unit) => value == null ? '—' : `${new Intl.NumberFormat('es-MX', { maximumFractionDigits: 1 }).format(value)} ${unit}`;
    macros.className = 'saved-training-plan-macros';
    macros.textContent = `Meta en reposo: proteína ${formatMacro(plan.macros?.proteinas_g, 'g')} · carbohidratos ${formatMacro(plan.macros?.carbohidratos_g, 'g')} · grasas ${formatMacro(plan.macros?.grasas_g, 'g')} · energía ${formatMacro(plan.macros?.calorias_kcal, 'kcal')}`;
    const active = document.createElement('span');
    active.className = 'saved-training-plan-status';
    if (plan.activePeriod) {
      const scheduled = plan.activePeriod.startDate > localDate();
      active.dataset.state = scheduled ? 'scheduled' : 'active';
      active.textContent = `${scheduled ? 'PLAN PROGRAMADO' : 'PLAN ACTIVO'} · desde ${plan.activePeriod.startDate}`;
    } else active.textContent = 'Sin vigencia activa';
    summary.append(date, goals, macros, active);
    const content = document.createElement('div');
    content.className = 'saved-training-plan-content';
    appendTextWithTermHelp(content, plan.plan);
    const activation = document.createElement('div');
    activation.className = 'training-plan-activation';
    const startLabel = document.createElement('label');
    const startDate = document.createElement('input');
    const today = localDate();
    const activeStart = savedTrainingPlans.find((saved) => saved.activePeriod)?.activePeriod?.startDate;
    const tomorrow = new Date(`${activeStart && activeStart > today ? activeStart : today}T12:00:00Z`);
    tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
    startDate.type = 'date';
    startDate.min = today;
    startDate.value = plan.activePeriod ? tomorrow.toISOString().slice(0, 10) : activeStart ? tomorrow.toISOString().slice(0, 10) : today;
    startDate.id = `trainingPlanStart-${plan.id}`;
    startLabel.htmlFor = startDate.id;
    startLabel.textContent = 'Vigente desde';
    const activate = document.createElement('button');
    activate.type = 'button';
    activate.className = 'button-muted';
    activate.textContent = plan.activePeriod ? 'Cambiar vigencia' : 'Activar plan';
    activate.setAttribute('aria-label', `${activate.textContent}: ${plan.goals}`);
    activate.addEventListener('click', async () => {
      activate.disabled = true;
      try {
        const response = await fetch(`/api/training-plans/${encodeURIComponent(plan.id)}/activate`, {
          method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Client-Timezone': Intl.DateTimeFormat().resolvedOptions().timeZone },
          body: JSON.stringify({ startDate: startDate.value }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'No se pudo activar el plan.');
        notifyApp(`${startDate.value > localDate() ? 'Vigencia del plan programada' : 'Plan activo'} desde ${startDate.value}.`, 'success');
        await Promise.all([refreshSavedPlansIfOpen(), loadTrainingEntries(dayInput?.value || localDate())]);
      } catch (error) {
        notifyApp(error.message || 'No se pudo activar el plan.', 'error');
      } finally { activate.disabled = false; }
    });
    activation.append(startLabel, startDate, activate);
    content.append(activation);
    details.append(summary, content);
    item.append(details);
    if (plan.hasAssociatedDays) {
      const notice = document.createElement('p');
      notice.id = `trainingPlanDeleteNotice-${plan.id}`;
      notice.className = 'saved-training-plan-active';
      notice.textContent = 'No se puede eliminar porque tiene días asociados; se conserva para mantener la trazabilidad.';
      item.append(notice);
    }
    savedTrainingPlansList.append(item);
  }
  savedTrainingPlansList.setAttribute('aria-busy', 'false');
}

async function loadSavedTrainingPlans() {
  if (!savedPlansSection?.open || !savedPlansNeedLoad) return;
  savedPlansNeedLoad = false;
  savedTrainingPlansList.setAttribute('aria-busy', 'true');
  const loadId = ++savedTrainingPlansLoadId;
  try {
    const response = await fetch('/api/training-plans', { credentials: 'same-origin' });
    const result = await response.json();
    if (loadId !== savedTrainingPlansLoadId) return;
    if (!response.ok) throw new Error(result.error || 'No se pudieron cargar los planes guardados.');
    savedTrainingPlans = Array.isArray(result.plans) ? result.plans : [];
    renderSavedTrainingPlans();
  } catch (error) {
    if (loadId !== savedTrainingPlansLoadId) return;
    savedPlansNeedLoad = true;
    const message = document.createElement('li');
    message.className = 'hint';
    message.textContent = error.message || 'No se pudieron cargar los planes guardados.';
    savedTrainingPlansList.replaceChildren(message);
    savedTrainingPlansList.setAttribute('aria-busy', 'false');
    notifyApp(message.textContent, 'error');
  }
}

function refreshSavedPlansIfOpen() {
  savedPlansNeedLoad = true;
  ++savedTrainingPlansLoadId;
  return loadSavedTrainingPlans();
}
savedPlansSection?.addEventListener('toggle', loadSavedTrainingPlans);

trainingPlanTrigger?.addEventListener('click', async () => {
  if (trainingPlanTrigger.disabled) return;
  const draft = !generatedTrainingPlanRunId && !generatedTrainingPlan && draftStorage('plan');
  if (draft) {
    trainingPlanTrigger.disabled = true;
    try {
      const response = await fetch('/api/training-plan/restore', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draft.runId ? { runId: draft.runId } : { draftToken: draft.draftToken }),
      });
      const result = await response.json();
      if (!response.ok) {
        if (response.status === 409) draftStorage('plan', null);
        throw new Error(result.error || 'No se pudo recuperar el borrador. Inténtalo de nuevo.');
      }
      trainingPlanSessionActive = true;
      savedTrainingPlan = false;
      appendTrainingPlanMessage('user', result.goals);
      usePlanRevision(result);
      planSummaryText.textContent = result.question ? 'Aclaración pendiente · plan no guardado' : 'Borrador recuperado · no guardado · caduca a las 24 horas';
      notifyApp(planSummaryText.textContent, 'info');
    } catch (error) { notifyApp(error.message, 'error'); return; }
    finally { trainingPlanTrigger.disabled = false; }
  }
  if (!generatedTrainingPlanRunId && !savedTrainingPlan) planSummaryText.textContent = 'Cuéntame tus objetivos y generaré un plan con tus datos registrados.';
  trainingPlanSessionReady = true;
  trainingPlanGoalsInput.disabled = false;
  trainingPlanSendButton.disabled = false;
  planSummaryText.classList.remove('food-session-error');
  trainingPlanDialog?.showModal();
  trainingPlanGoalsInput?.focus();
});
async function cancelTrainingPlan() {
  if (trainingPlanSaving) { notifyApp('Espera a que termine el guardado del plan antes de cancelar.', 'info'); return; }
  if (trainingPlanCancelPending) return;
  const hasSession = trainingPlanSessionActive || Boolean(generatedTrainingPlanRunId) || !planLoading.hidden
    || Boolean(trainingPlanGoalsInput?.value.trim()) || !savedTrainingPlan && Boolean(planChatMessages?.querySelector('[data-role="user"]'));
  if (!hasSession) { trainingPlanDialog?.close(); return; }
  if (!await confirmFlowExit('El plan generado y su conversación no guardados se eliminarán. ¿Quieres salir?')) return;
  const generation = ++trainingPlanGeneration;
  trainingPlanCancelPending = true;
  trainingPlanTrigger.disabled = true;
  trainingPlanSendButton.disabled = true;
  trainingPlanSaveButton.disabled = true;
  try {
    const runId = creatingPlanId || generatedTrainingPlanRunId;
    if (runId) {
      const response = await fetch('/api/training-plan/session', { method: 'DELETE', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ runId, revision: creatingPlanId ? 0 : generatedTrainingRevision }) });
      if (response.status === 409 && generatedTrainingPlanRunId) await refreshChangedPlan();
      if (!response.ok) throw new Error('No se pudo cancelar el borrador del plan.');
    }
    if (generation !== trainingPlanGeneration) return;
    generatedTrainingPlan = generatedTrainingPlanRunId = generatedTrainingGoals = generatedTrainingMacros = null;
    creatingPlanId = null;
    generatedTrainingRevision = 0;
    trainingPlanGoalsInput.value = '';
    draftStorage('plan', null);
    planChatMessages.replaceChildren();
    trainingPlanGoalsLabel.textContent = 'Tus objetivos';
    trainingPlanGoalsInput.placeholder = 'Ej.: Quiero ganar fuerza y masa muscular, entrenar 4 días por semana y priorizar piernas. Tengo experiencia intermedia y dispongo de mancuernas y gimnasio.';
    trainingPlanSendButton.textContent = 'Enviar mensaje';
    trainingPlanSessionActive = false;
    planLoading.hidden = true;
    trainingPlanDialog?.close();
    notifyApp('Sesión e historial del plan eliminados.', 'success');
  } catch (error) { trainingPlanSessionActive = true; notifyApp(error.message, 'error'); }
  finally {
    trainingPlanGenerating = false;
    trainingPlanCancelPending = false;
    trainingPlanTrigger.disabled = false;
    trainingPlanTrigger.removeAttribute('aria-busy');
    trainingPlanTriggerLoading.hidden = true;
    trainingPlanGoalsInput.disabled = false;
    trainingPlanSendButton.disabled = !trainingPlanSessionReady;
    trainingPlanSaveButton.disabled = !generatedTrainingPlan || savedTrainingPlan;
  }
}
document.querySelector('#closeTrainingPlanDialog')?.addEventListener('click', cancelTrainingPlan);
trainingPlanDialog?.addEventListener('cancel', (event) => { event.preventDefault(); void cancelTrainingPlan(); });
trainingPlanDialog?.addEventListener('click', (event) => { if (event.target === trainingPlanDialog) void cancelTrainingPlan(); });
trainingPlanDialog?.addEventListener('close', () => trainingPlanTrigger?.focus());

trainingPlanSendButton?.addEventListener('click', async () => {
  if (!trainingPlanSessionReady || trainingPlanGenerating || trainingPlanSaving || trainingPlanCancelPending) return;
  const goals = trainingPlanGoalsInput.value.trim();
  if (!goals) {
    trainingPlanGoalsInput.focus();
    notifyApp('Describe tus objetivos para generar el plan.', 'error');
    return;
  }
  trainingPlanSendButton.disabled = true;
  const generation = ++trainingPlanGeneration;
  trainingPlanGenerating = true;
  trainingPlanSaveButton.disabled = true;
  const refining = Boolean(generatedTrainingPlanRunId && !savedTrainingPlan);
  trainingPlanGoalsLabel.textContent = refining ? generatedTrainingPlan ? '¿Qué quieres cambiar del borrador?' : 'Tu respuesta' : 'Tus objetivos';
  trainingPlanGoalsInput.disabled = true;
  if (!refining) {
    trainingPlanSaveButton.hidden = true;
    trainingPlanSaveButton.disabled = true;
    trainingPlanSaveButton.textContent = 'Guardar';
    trainingPlanSaveButton.title = 'Guardar el plan generado';
    savedTrainingPlan = false;
    setTrainingPlanTargets(selectedActiveTrainingPlan?.macros || null);
  }
  planSummaryText.textContent = refining ? 'Aplicando cambios al borrador…' : 'Generando plan…';
  planLoading.hidden = false;
  void requestScreenWakeLock();
  trainingPlanTrigger.setAttribute('aria-busy', 'true');
  trainingPlanTriggerLoading.hidden = false;
  appendTrainingPlanMessage('user', goals);
  trainingPlanGoalsInput.value = '';
  const progressId = createFoodRequestId();
  if (!refining) creatingPlanId = progressId;
  let succeeded = false;
  const progress = startTrainingProgress(progressId, appendTrainingPlanMessage);
  notifyApp(refining ? 'Actualizando el borrador del plan.' : 'Generando tu plan de entrenamiento.', 'info');
  try {
    const response = await fetch(refining ? '/api/training-plan/refine' : '/api/training-plan', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(refining ? { runId: generatedTrainingPlanRunId, changes: goals, revision: generatedTrainingRevision, progressId } : { goals, progressId, suppressNotification: true }),
    });
    const result = await response.json();
    if (generation !== trainingPlanGeneration) return;
    if (response.status === 409 && refining) await refreshChangedPlan();
    if (!response.ok) throw new Error(result.error || 'No se pudo generar el plan.');
    if (generation !== trainingPlanGeneration) return;
    trainingPlanSessionActive = true;
    usePlanRevision(result);
    succeeded = true;
    if (result.state === 'requiere_aclaracion') {
      planSummaryText.textContent = 'Responde la pregunta para continuar. El plan todavía no se puede guardar.';
      notifyApp(planSummaryText.textContent, 'info');
      await notifyResultIfHidden(trainingPlanDialog, 'plan', 'requiere_respuesta', 'Plan: falta una aclaración', result.question);
      return;
    }
    trainingPlanSaveButton.title = '';
    planSummaryText.textContent = `${refining ? 'Borrador actualizado' : 'Plan generado'} · no guardado · respaldo temporal de 24 horas`;
    notifyApp(refining ? 'Cambios aplicados. El borrador sigue sin guardar.' : 'Plan generado. Revisa el borrador y pulsa Guardar para conservarlo como plan.', 'success');
    await notifyResultIfHidden(trainingPlanDialog, 'plan', 'generado', refining ? 'Borrador actualizado' : 'Plan generado, aún sin guardar', 'Tu plan está listo para revisar y guardar.');
  } catch (error) {
    if (generation !== trainingPlanGeneration) return;
    trainingPlanGoalsInput.value = goals;
    planSummaryText.textContent = refining && generatedTrainingPlan ? 'No se confirmó la actualización. Revisa el borrador antes de continuar.' : 'No se pudo generar el plan. Puedes corregir o reenviar tus objetivos.';
    appendTrainingPlanMessage('error', error.message || 'No se pudo generar el plan.');
    notifyApp(error.message || 'No se pudo generar el plan.', 'error');
    await notifyResultIfHidden(trainingPlanDialog, 'plan', 'error', 'No se pudo generar el plan', 'Revisa el modal de plan e inténtalo de nuevo.');
  } finally {
    await progress.stop(succeeded ? generatedTrainingPlan ? 'Plan listo para revisar y guardar.' : 'Esperando tu aclaración.' : 'Solicitud finalizada sin confirmar cambios.');
    if (generation !== trainingPlanGeneration) return;
    creatingPlanId = null;
    trainingPlanGenerating = false;
    planLoading.hidden = true;
    trainingPlanTrigger.setAttribute('aria-busy', 'false');
    trainingPlanTriggerLoading.hidden = true;
    trainingPlanSendButton.disabled = !trainingPlanSessionReady;
    trainingPlanGoalsInput.disabled = !trainingPlanSessionReady;
    trainingPlanSaveButton.disabled = !generatedTrainingPlan || savedTrainingPlan;
    if (trainingPlanSessionReady) trainingPlanGoalsInput.focus();
  }
});

trainingPlanSaveButton?.addEventListener('click', async () => {
  if (!generatedTrainingPlan || !generatedTrainingGoals || !generatedTrainingMacros || savedTrainingPlan
    || trainingPlanGenerating || trainingPlanSaving || trainingPlanCancelPending) return;
  trainingPlanSaving = true;
  trainingPlanSaveButton.disabled = true;
  trainingPlanSendButton.disabled = true;
  trainingPlanGoalsInput.disabled = true;
  notifyApp('Guardando el plan de entrenamiento.', 'info');
  try {
    const response = await fetch('/api/training-plans', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runId: generatedTrainingPlanRunId, revision: generatedTrainingRevision, suppressNotification: true }),
    });
    const result = await response.json();
    if (response.status === 409) await refreshChangedPlan();
    if (!response.ok) throw new Error(result.error || 'No se pudo guardar el plan.');
    const savedAt = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(result.createdAt));
    savedTrainingPlan = true;
    draftStorage('plan', null);
    generatedTrainingRevision = 0;
    trainingPlanSessionActive = false;
    generatedTrainingPlanRunId = null;
    trainingPlanSendButton.disabled = true;
    void refreshSavedPlansIfOpen();
    trainingPlanSaveButton.textContent = 'Guardado';
    trainingPlanSaveButton.title = `Plan guardado el ${savedAt}`;
    planSummaryText.textContent = `Plan guardado · ${savedAt}. Para usar sus metas en las tarjetas, ve a la lista y activa el plan.`;
    appendTrainingPlanMessage('assistant', `Plan guardado el ${savedAt}.`);
    goToSavedTrainingPlansButton.hidden = false;
    goToSavedTrainingPlansButton.focus();
    notifyApp('Plan de entrenamiento guardado.', 'success');
    await notifyResultIfHidden(trainingPlanDialog, 'plan', 'guardado', 'Plan guardado', 'Tu plan de entrenamiento quedó guardado.', result.id);
  } catch (error) {
    trainingPlanSaveButton.disabled = !generatedTrainingPlan;
    appendTrainingPlanMessage('error', error.message || 'No se pudo guardar el plan.');
    notifyApp(error.message || 'No se pudo guardar el plan.', 'error');
    await notifyResultIfHidden(trainingPlanDialog, 'plan', 'error', 'No se pudo guardar el plan', 'Intenta guardar el plan nuevamente.');
  } finally {
    trainingPlanSaving = false;
    trainingPlanSendButton.disabled = savedTrainingPlan || !trainingPlanSessionReady;
    trainingPlanGoalsInput.disabled = savedTrainingPlan || !trainingPlanSessionReady;
  }
});

goToSavedTrainingPlansButton?.addEventListener('click', async () => {
  trainingPlanDialog.close();
  if (savedPlansSection) savedPlansSection.open = true;
  await loadSavedTrainingPlans();
  savedTrainingPlansList?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  savedTrainingPlansList?.focus({ preventScroll: true });
});

let flowExitConfirmationPending = false;
function confirmRecordDelete(message) {
  if (!recordDeleteConfirmDialog) return Promise.resolve(false);
  document.querySelector('#recordDeleteConfirmMessage').textContent = message;
  recordDeleteConfirmDialog.returnValue = '';
  return new Promise((resolve) => {
    recordDeleteConfirmDialog.addEventListener('close', () => resolve(recordDeleteConfirmDialog.returnValue === 'confirm'), { once: true });
    recordDeleteConfirmDialog.showModal();
  });
}

async function confirmFlowExit(message) {
  if (flowExitConfirmationPending) return false;
  flowExitConfirmationPending = true;
  const title = document.querySelector('#recordDeleteConfirmTitle');
  const action = document.querySelector('#acceptRecordDeleteConfirm');
  const previousTitle = title.textContent;
  const previousAction = action.textContent;
  title.textContent = 'Salir sin guardar';
  action.textContent = 'Salir y limpiar';
  try {
    const confirmed = await confirmRecordDelete(message);
    if (!confirmed && !analysisHistoryActive && hasAnalysisDialogOpen()) {
      history.pushState({ ...(history.state && typeof history.state === 'object' ? history.state : {}), nutriAnalysisDialog: true }, '');
      analysisHistoryActive = true;
    }
    return confirmed;
  } finally {
    title.textContent = previousTitle;
    action.textContent = previousAction;
    flowExitConfirmationPending = false;
  }
}

document.querySelector('#closeRecordDeleteConfirm')?.addEventListener('click', () => recordDeleteConfirmDialog.close('cancel'));
document.querySelector('#cancelRecordDeleteConfirm')?.addEventListener('click', () => recordDeleteConfirmDialog.close('cancel'));
document.querySelector('#acceptRecordDeleteConfirm')?.addEventListener('click', () => recordDeleteConfirmDialog.close('confirm'));

function notifyApp(message, kind = 'info') {
  if (!message || !appNoticeDialog) return;
  const text = document.querySelector('#appNoticeText');
  text.textContent = message;
  text.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  text.setAttribute('aria-live', kind === 'error' ? 'assertive' : 'polite');
  appNoticeDialog.dataset.kind = kind;
  if (!appNoticeDialog.matches(':popover-open')) appNoticeDialog.showPopover();
  clearTimeout(appNoticeTimer);
  appNoticeTimer = setTimeout(() => appNoticeDialog.hidePopover(), 5000);
}

const notificationStateLabels = { requiere_respuesta: 'Requiere respuesta', guardado: 'Guardado', generado: 'Generado', error: 'Error', resuelta: 'Resuelta' };
async function notifyResultIfHidden(dialog, category, state, title, message, referenceId = null) {
  if (dialog?.open && !document.hidden) return;
  try {
    const response = await fetch('/api/notifications', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ category, state, title, message: String(message).slice(0, 2000), referenceId }),
    });
    if (!response.ok) throw new Error();
    void refreshNotifications();
  } catch { notifyApp('No se pudo guardar el aviso; revisa las notificaciones e inténtalo de nuevo.', 'error'); }
}
let notificationLoadId = 0;
async function refreshNotifications() {
  if (!notificationsList) return;
  const loadId = ++notificationLoadId;
  notificationsList.setAttribute('aria-busy', 'true');
  try {
    const response = await fetch('/api/notifications', { credentials: 'same-origin' });
    if (!response.ok) throw new Error();
    const result = await response.json();
    if (loadId !== notificationLoadId) return;
    notificationItems = result.notifications || [];
    renderNotifications();
    const unread = Number(result.unreadCount) || 0;
    notificationsBadge.hidden = unread < 1;
    notificationsBadge.textContent = unread > 99 ? '99+' : String(unread);
    notificationsButton.setAttribute('aria-label', `Alertas${unread ? `, ${unread} sin leer` : ''}`);
  } catch {
    if (notificationsStatus && loadId === notificationLoadId) notificationsStatus.textContent = 'No se pudieron cargar las alertas. Intenta nuevamente.';
  } finally {
    if (loadId === notificationLoadId) notificationsList.setAttribute('aria-busy', 'false');
  }
}

function renderNotifications() {
  notificationsList.replaceChildren();
  const filter = notificationsFilter?.value || 'todas';
  const visibleItems = notificationItems.filter((notification) => filter === 'todas'
    || filter === 'sin-leer' && !notification.readAt
    || filter === 'requiere_respuesta' && notification.state === filter
    || ['comida', 'entrenamiento', 'plan'].includes(filter) && notification.category === filter);
  for (const notification of visibleItems) {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.id = notification.id;
      button.dataset.category = notification.category;
      button.dataset.state = notification.state;
      button.dataset.message = notification.message;
      button.dataset.unread = String(!notification.readAt);
      const heading = document.createElement('span');
      heading.className = 'notification-heading';
      const title = document.createElement('strong');
      title.textContent = notification.title;
      const state = document.createElement('span');
      state.className = 'notification-state';
      state.textContent = notificationStateLabels[notification.state] || 'Aviso';
      heading.append(title, state);
      const message = document.createElement('p');
      message.className = 'notification-message';
      message.textContent = notification.message;
      const date = document.createElement('span');
      date.className = 'notification-date';
      date.textContent = new Intl.DateTimeFormat('es-MX', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(notification.createdAt));
      const action = document.createElement('span');
      action.className = 'notification-action';
      action.textContent = notification.state === 'requiere_respuesta' ? 'Abrir y responder →' : 'Marcar como leída';
      button.append(heading, message, date, action);
      item.append(button);
      notificationsList.append(item);
  }
  notificationsStatus.textContent = visibleItems.length ? '' : notificationItems.length ? 'No hay alertas que coincidan con este filtro.' : 'No tienes alertas recientes.';
}

notificationsButton?.addEventListener('click', () => { void refreshNotifications(); notificationsDialog.showModal(); });
document.querySelector('#closeNotificationsDialog')?.addEventListener('click', () => notificationsDialog.close());
notificationsDialog?.addEventListener('close', () => notificationsButton?.focus());
notificationsFilter?.addEventListener('change', renderNotifications);
document.querySelector('#markNotificationsRead')?.addEventListener('click', async (event) => {
  const button = event.currentTarget;
  const filter = notificationsFilter?.value || 'todas';
  const ids = notificationItems.filter((item) => !item.readAt && (filter === 'todas'
    || filter === 'sin-leer'
    || filter === 'requiere_respuesta' && item.state === filter
    || ['comida', 'entrenamiento', 'plan'].includes(filter) && item.category === filter)).map((item) => item.id);
  if (!ids.length) { button.textContent = 'No hay alertas sin leer'; return; }
  button.disabled = true;
  try {
    const response = await fetch('/api/notifications/read', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids }),
    });
    if (!response.ok) throw new Error();
    await refreshNotifications();
    button.textContent = 'Alertas marcadas como leídas';
    notifyApp(button.textContent, 'success');
  } catch {
    await refreshNotifications();
    notificationsStatus.textContent = 'No se pudieron actualizar todas las alertas visibles.';
    notifyApp(notificationsStatus.textContent, 'error');
  }
  finally { button.disabled = false; setTimeout(() => { button.textContent = 'Marcar visibles como leídas'; }, 2500); }
});
notificationsList?.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-id]');
  if (!button) return;
  if (button.dataset.category === 'plan' && button.dataset.unread !== 'true') return;
  try {
    const response = await fetch(`/api/notifications/${encodeURIComponent(button.dataset.id)}/read`, { method: 'POST', credentials: 'same-origin' });
    if (!response.ok) throw new Error('No se pudo marcar la alerta como leída.');
    await refreshNotifications();
  } catch (error) { notifyApp(error.message || 'No se pudo marcar la alerta como leída.', 'error'); return; }
  if (button.dataset.state === 'error') return;
  if (button.dataset.category === 'plan') {
    notificationsDialog.close();
    trainingPlanTrigger?.click();
    return;
  }
  if (button.dataset.state !== 'requiere_respuesta') return;
  notificationsDialog.close();
  if (button.dataset.category === 'comida') document.querySelector('#registerFoodButton')?.click();
  if (button.dataset.category === 'entrenamiento') {
    document.querySelector('#addTrainingButton')?.click();
    if (!trainingChatMessages.textContent.includes(button.dataset.message)) appendTrainingMessage('assistant', button.dataset.message);
  }
});
if (notificationsList) {
  void refreshNotifications();
  setInterval(() => { if (!document.hidden) void refreshNotifications(); }, 60000);
}

function navigateWithNotice(message, url) {
  try { sessionStorage.setItem('nutriAppNotice', message); } catch {}
  window.location.assign(url);
}

document.querySelector('#appNoticeClose')?.addEventListener('click', () => {
  clearTimeout(appNoticeTimer);
  appNoticeTimer = undefined;
  appNoticeDialog.hidePopover();
});
try {
  const pendingNotice = sessionStorage.getItem('nutriAppNotice');
  if (pendingNotice) { sessionStorage.removeItem('nutriAppNotice'); notifyApp(pendingNotice, pendingNotice === sessionExpiredMessage ? 'error' : 'success'); }
} catch {}

function setMode(mode) {
  const registering = mode === 'register';
  loginForm.hidden = registering;
  registerForm.hidden = !registering;
  document.querySelector('#recoveryRequestForm').hidden = true;
  document.querySelector('#resetPasswordForm').hidden = true;
  document.querySelector('.mode-buttons').hidden = false;
  modeButtons.forEach((button) => {
    button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
  });
  errorMessage.textContent = '';
}

modeButtons.forEach((button) => {
  button.addEventListener('click', () => setMode(button.dataset.mode));
});

document.querySelector('#cancelRegister')?.addEventListener('click', () => setMode('login'));

const recoveryRequestForm = document.querySelector('#recoveryRequestForm');
const resetPasswordForm = document.querySelector('#resetPasswordForm');
const modeControls = document.querySelector('.mode-buttons');

function showLoginAfterRecovery() {
  setMode('login');
  document.querySelector('#newPassword').value = '';
  document.querySelector('#confirmNewPassword').value = '';
  window.history?.replaceState({}, '', '/login.html');
}

document.querySelector('#forgotPasswordButton')?.addEventListener('click', () => {
  document.querySelector('#recoveryEmail').value = document.querySelector('#loginEmail').value.trim().toLowerCase();
  loginForm.hidden = true;
  registerForm.hidden = true;
  modeControls.hidden = true;
  recoveryRequestForm.hidden = false;
  document.querySelector('#recoveryEmail').focus();
});

document.querySelector('#cancelRecoveryRequest')?.addEventListener('click', () => setMode('login'));
document.querySelector('#cancelPasswordReset')?.addEventListener('click', showLoginAfterRecovery);

recoveryRequestForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const response = await fetch('/api/auth/request-password-reset', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: document.querySelector('#recoveryEmail').value.trim().toLowerCase() }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo solicitar el enlace.');
    showLoginAfterRecovery();
    notifyApp(result.message || 'Si existe una cuenta con ese correo, enviaremos instrucciones para restablecer la contraseña.');
  } catch (error) {
    notifyApp(error.message || 'No se pudo solicitar el enlace.', 'error');
  }
});

const resetToken = new URLSearchParams(window.location.search || '').get('reset');
if (resetToken) {
  window.history?.replaceState({}, '', '/login.html');
  loginForm.hidden = true;
  registerForm.hidden = true;
  recoveryRequestForm.hidden = true;
  modeControls.hidden = true;
  resetPasswordForm.hidden = false;
}

resetPasswordForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const password = document.querySelector('#newPassword').value;
  const confirmation = document.querySelector('#confirmNewPassword');
  if (password !== confirmation.value) {
    confirmation.setCustomValidity('Las contraseñas no coinciden.');
    confirmation.reportValidity();
    return;
  }
  try {
    const response = await fetch('/api/auth/reset-password', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: resetToken, password }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo actualizar la contraseña.');
    showLoginAfterRecovery();
    notifyApp(result.message || 'Contraseña actualizada. Ya puedes iniciar sesión.');
  } catch (error) {
    notifyApp(error.message || 'No se pudo actualizar la contraseña.', 'error');
  }
});

document.querySelector('#confirmNewPassword')?.addEventListener('input', (event) => event.currentTarget.setCustomValidity(''));

loginForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  errorMessage.textContent = '';
  try {
    const response = await fetch('/api/auth/login', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: document.querySelector('#loginEmail').value.trim().toLowerCase(),
        password: document.querySelector('#loginPassword').value,
      }),
    });
    if (!response.ok) {
      const result = await response.json();
      throw new Error(result.error || 'No se pudo iniciar sesión.');
    }
    navigateWithNotice('Sesión iniciada.', '/dashboard_nutricional.html');
  } catch (error) {
    errorMessage.textContent = error.message || 'No se pudo iniciar sesión. Intenta de nuevo.';
    notifyApp(errorMessage.textContent, 'error');
  }
});

registerForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const password = document.querySelector('#registerPassword');
  const confirmation = document.querySelector('#confirmPassword');
  if (password.value !== confirmation.value) {
    confirmation.setCustomValidity('Las contraseñas no coinciden.');
    confirmation.reportValidity();
    return;
  }
  errorMessage.textContent = '';
  try {
    const response = await fetch('/api/auth/register', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: document.querySelector('#registerName').value,
        countryIso: document.querySelector('#registerCountryCode').value,
        email: document.querySelector('#registerEmail').value.trim().toLowerCase(),
        phone: document.querySelector('#registerCelular').value,
        password: password.value,
        age: document.querySelector('#registerAge').value,
        heightCm: document.querySelector('#registerHeight').value,
        sex: document.querySelector('#registerSex').value,
      }),
    });
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error || 'No se pudo crear la cuenta.');
    }
    navigateWithNotice('Cuenta creada. Sesión iniciada.', '/');
  } catch (error) {
    errorMessage.textContent = error.message === 'Datos no válidos.'
      ? 'No se pudo crear la cuenta. Revisa los datos o inicia sesión si ya tienes una cuenta.'
      : error.message || 'No se pudo crear la cuenta. Intenta de nuevo.';
    notifyApp(errorMessage.textContent, 'error');
  }
});

const verificationToken = new URLSearchParams(window.location.search || '').get('verify');
if (verificationToken) {
  void (async () => {
    try {
      const response = await fetch('/api/auth/verify-email', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: verificationToken }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'El enlace de verificación no es válido o ya venció.');
      if (typeof result.email === 'string') document.querySelector('#loginEmail').value = result.email;
      notifyApp('Correo verificado.');
    } catch (error) {
      notifyApp(error.message || 'No se pudo verificar el correo.', 'error');
    } finally {
      window.history?.replaceState({}, '', '/login.html');
    }
  })();
}

document.querySelector('#confirmPassword')?.addEventListener('input', (event) => {
  event.currentTarget.setCustomValidity('');
});

const preferencesForm = document.querySelector('#preferencesForm');
const preferencesEditMode = /(?:\?|&)edit=1(?:&|$)/.test(window.location.search || '');
const garminDeviceOption = document.querySelector('#deviceModeGarmin');
const manualDeviceOption = document.querySelector('#deviceModeManual');
const garminCredentialsSection = document.querySelector('#integrationCredentialsSection');
const garminVerifyButton = document.querySelector('#verifyGarminButton');
let garminProof = '';
let garminSaved = false;
let garminExisting = false;
let garminChanged = false;
function updateGarminButton() {
  garminVerifyButton.disabled = garminSaved;
  garminVerifyButton.classList.toggle('is-verified', garminSaved);
  garminVerifyButton.textContent = garminSaved ? 'Cuenta correcta' : 'Probar cuenta';
}
function showGarminCredentials() {
  const visible = !!garminDeviceOption?.checked;
  if (garminCredentialsSection) garminCredentialsSection.hidden = !visible;
  if (garminVerifyButton) garminVerifyButton.hidden = !visible;
  if (!visible) {
    const username = document.querySelector('#garminUsername');
    const password = document.querySelector('#garminPassword');
    if (username && !garminExisting) username.value = '';
    if (password) password.value = '';
  }
}
garminDeviceOption?.addEventListener('change', showGarminCredentials);
manualDeviceOption?.addEventListener('change', () => {
  if (!garminExisting) { garminProof = ''; garminSaved = false; updateGarminButton(); }
  showGarminCredentials();
});
for (const field of ['#garminUsername', '#garminPassword']) {
  document.querySelector(field)?.addEventListener('input', () => {
    garminProof = '';
    garminSaved = false;
    garminExisting = false;
    garminChanged = true;
    updateGarminButton();
    document.querySelector('#integrationCredentialsNote').textContent = 'Vuelve a probar la cuenta después de cambiar las credenciales.';
  });
}
showGarminCredentials();
garminVerifyButton?.addEventListener('click', async () => {
  const email = document.querySelector('#garminUsername').value.trim();
  const password = document.querySelector('#garminPassword').value;
  const note = document.querySelector('#integrationCredentialsNote');
  if (!email || !password) {
    note.textContent = 'Introduce correo y contraseña para probar la cuenta.';
    notifyApp(note.textContent, 'warning');
    return;
  }
  garminVerifyButton.disabled = true;
  garminVerifyButton.textContent = 'Probando cuenta…';
  document.querySelector('#garminUsername').disabled = true;
  document.querySelector('#garminPassword').disabled = true;
  garminDeviceOption.disabled = true;
  manualDeviceOption.disabled = true;
  garminProof = '';
  garminSaved = false;
  note.textContent = 'Validando credenciales con Garmin Connect…';
  try {
    const response = await fetch('/api/garmin/verify', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo validar la cuenta Garmin.');
    garminProof = result.proof;
    garminSaved = true;
    garminExisting = false;
    garminChanged = false;
    note.textContent = 'Cuenta Garmin correcta. Al guardar las preferencias, las credenciales se almacenarán cifradas.';
    updateGarminButton();
    notifyApp(note.textContent, 'success');
  } catch (error) {
    note.textContent = error.message || 'No se pudo validar la cuenta Garmin.';
    notifyApp(note.textContent, 'error');
  } finally {
    document.querySelector('#garminUsername').disabled = false;
    document.querySelector('#garminPassword').disabled = false;
    garminDeviceOption.disabled = false;
    manualDeviceOption.disabled = false;
    if (!garminSaved) updateGarminButton();
  }
});
if (preferencesEditMode) {
  document.querySelector('#preferencesStep').textContent = 'Más · Edición de preferencias';
  document.querySelector('#preferencesTitle').textContent = 'Actualizar preferencias personales';
  document.querySelector('#preferencesIntro').textContent = 'Corrige tus preferencias guardadas. Los cambios reemplazarán la información actual de tu perfil.';
  document.querySelector('#savePreferencesButton').textContent = 'Guardar cambios';
  document.querySelector('#cancelPreferences').textContent = 'Cancelar';
}
function toggleDetails(statusId, labelId, detailsId, visibleValue, clearWhenHidden = false) {
  const visible = document.querySelector(`#${statusId}`).value === visibleValue;
  const details = document.querySelector(`#${detailsId}`);
  document.querySelector(`#${labelId}`).hidden = !visible;
  details.hidden = !visible;
  details.required = visible;
  if (!visible && clearWhenHidden) details.value = '';
}

for (const [status, label, details, value] of [
  ['allergiesStatus', 'allergiesDetailsLabel', 'allergiesDetails', 'registradas'],
  ['medicationsStatus', 'medicationsDetailsLabel', 'medicationsDetails', 'registrados'],
]) {
  const select = document.querySelector(`#${status}`);
  select?.addEventListener('change', () => toggleDetails(status, label, details, value, true));
  if (select) toggleDetails(status, label, details, value);
}
for (const [status, label, details, value] of [
  ['editAllergiesStatus', 'editAllergiesDetailsLabel', 'editAllergiesDetails', 'registradas'],
  ['editMedicationsStatus', 'editMedicationsDetailsLabel', 'editMedicationsDetails', 'registrados'],
]) {
  document.querySelector(`#${status}`)?.addEventListener('change', () => toggleDetails(status, label, details, value, true));
}

if (preferencesForm && preferencesEditMode) {
  const saveButton = document.querySelector('#savePreferencesButton');
  let loaded = false;
  saveButton.disabled = true;
  fetch('/api/onboarding/preferences?includeGarminEmail=1', { credentials: 'same-origin' }).then(async (response) => {
    if (!response.ok) throw new Error();
    return (await response.json()).preferences;
  }).then((saved) => {
    const set = (id, value) => { document.querySelector(`#${id}`).value = value ?? ''; };
    set('dietPattern', saved.patronAlimentario);
    set('preferredFoods', saved.preferredFoods);
    set('avoidedFoods', saved.avoidedFoods);
    set('allergiesStatus', saved.allergiesStatus);
    set('allergiesDetails', saved.allergiesDetails);
    set('medicationsStatus', saved.medicationsStatus);
    set('medicationsDetails', saved.medicationsDetails);
    set('garminUsername', saved.garminEmail);
    document.querySelector('#deviceModeManual').checked = saved.deviceMode === 'ninguno';
    document.querySelector('#deviceModeGarmin').checked = saved.deviceMode === 'garmin';
    garminExisting = saved.garminConnected === true;
    garminSaved = garminExisting;
    garminChanged = false;
    if (garminSaved) document.querySelector('#integrationCredentialsNote').textContent = 'Cuenta Garmin ya guardada y verificada.';
    updateGarminButton();
    showGarminCredentials();
    toggleDetails('allergiesStatus', 'allergiesDetailsLabel', 'allergiesDetails', 'registradas');
    toggleDetails('medicationsStatus', 'medicationsDetailsLabel', 'medicationsDetails', 'registrados');
    document.querySelector('#testDataNotice').hidden = true;
    loaded = true;
  }).catch(() => {
    document.querySelector('#formError').textContent = 'No se pudieron cargar tus preferencias.';
    notifyApp(document.querySelector('#formError').textContent, 'error');
  }).finally(() => { saveButton.disabled = !loaded; });
} else if (preferencesForm && !document.querySelector('#dietPattern').value) {
  document.querySelector('#deviceModeManual').checked = true;
  showGarminCredentials();
  document.querySelector('#dietPattern').value = 'sin_preferencia';
  document.querySelector('#preferredFoods').value = 'Comidas variadas y sencillas';
  document.querySelector('#avoidedFoods').value = 'Alimentos muy picantes';
  document.querySelector('#allergiesStatus').value = 'sin_informacion';
  document.querySelector('#medicationsStatus').value = 'sin_informacion';
  document.querySelector('#testDataNotice').hidden = false;
}

preferencesForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (!timezone) {
    document.querySelector('#formError').textContent = 'No se pudo detectar la zona horaria del navegador.';
    notifyApp(document.querySelector('#formError').textContent, 'error');
    return;
  }
  try {
    const response = await fetch('/api/onboarding/preferences', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Client-Timezone': timezone },
      body: JSON.stringify({
        deviceMode: document.querySelector('#deviceModeManual').checked ? 'ninguno'
          : document.querySelector('#deviceModeGarmin').checked ? 'garmin' : '',
        patronAlimentario: document.querySelector('#dietPattern').value,
        preferredFoods: document.querySelector('#preferredFoods').value,
        avoidedFoods: document.querySelector('#avoidedFoods').value,
        allergiesStatus: document.querySelector('#allergiesStatus').value,
        allergiesDetails: document.querySelector('#allergiesDetails').value,
        medicationsStatus: document.querySelector('#medicationsStatus').value,
        medicationsDetails: document.querySelector('#medicationsDetails').value,
        ...(garminDeviceOption.checked && garminProof ? {
          garminEmail: document.querySelector('#garminUsername').value.trim(),
          garminPassword: document.querySelector('#garminPassword').value,
          garminProof,
        } : garminDeviceOption.checked ? { garminCredentialsModified: garminChanged } : {}),
      }),
    });
    if (!response.ok) {
      const result = await response.json();
      throw new Error(result.error || 'No se pudieron guardar las preferencias.');
    }
    navigateWithNotice('Preferencias guardadas.', preferencesEditMode ? '/dashboard_nutricional.html?view=more' : '/terminos.html');
  } catch (error) {
    document.querySelector('#formError').textContent = error.message || 'No se pudieron guardar las preferencias.';
    notifyApp(document.querySelector('#formError').textContent, 'error');
  }
});

async function logout(statusElement) {
  if (statusElement) statusElement.textContent = '';
  try {
    const response = await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' });
    if (!response.ok) throw new Error();
    navigateWithNotice('Sesión cerrada.', '/login.html');
  } catch {
    if (statusElement) statusElement.textContent = 'No se pudo cerrar la sesión. Intenta de nuevo.';
    notifyApp(statusElement?.textContent || 'No se pudo cerrar la sesión.', 'error');
  }
}

document.querySelector('#cancelPreferences')?.addEventListener('click', () => preferencesEditMode
  ? window.location.assign('/dashboard_nutricional.html?view=more')
  : logout(document.querySelector('#formError')));

const preferencesEditDialog = document.querySelector('#preferencesEditDialog');
const preferencesEditForm = document.querySelector('#preferencesEditForm');
let editGarminProof = '';
let editGarminSaved = false;
let editGarminStored = false;
let editGarminChanged = false;
function updateEditGarminState() {
  const button = document.querySelector('#editVerifyGarminButton');
  const stored = document.querySelector('#editUnlinkGarminButton');
  button.disabled = editGarminSaved;
  button.hidden = !document.querySelector('#editDeviceModeGarmin').checked;
  button.classList.toggle('garmin-verified-button', editGarminSaved);
  button.textContent = editGarminSaved ? 'Cuenta correcta' : 'Probar cuenta';
  stored.hidden = !editGarminStored;
}
function showEditGarminCredentials() {
  document.querySelector('#editGarminCredentialsSection').hidden = !document.querySelector('#editDeviceModeGarmin').checked && !editGarminStored;
  updateEditGarminState();
}
document.querySelector('#editDeviceModeManual')?.addEventListener('change', showEditGarminCredentials);
document.querySelector('#editDeviceModeGarmin')?.addEventListener('change', showEditGarminCredentials);
for (const id of ['editGarminUsername', 'editGarminPassword']) {
  document.querySelector(`#${id}`)?.addEventListener('input', () => {
    editGarminProof = '';
    editGarminSaved = false;
    editGarminChanged = true;
    document.querySelector('#editGarminCredentialsNote').textContent = 'Vuelve a probar la cuenta después de cambiar las credenciales.';
    updateEditGarminState();
  });
}
document.querySelector('#editVerifyGarminButton')?.addEventListener('click', async () => {
  const email = document.querySelector('#editGarminUsername').value.trim();
  const password = document.querySelector('#editGarminPassword').value;
  const note = document.querySelector('#editGarminCredentialsNote');
  const button = document.querySelector('#editVerifyGarminButton');
  if (!email || !password) { note.textContent = 'Introduce correo y contraseña para probar la cuenta.'; return; }
  button.disabled = true;
  button.textContent = 'Probando cuenta…';
  document.querySelector('#editGarminUsername').disabled = true;
  document.querySelector('#editGarminPassword').disabled = true;
  document.querySelector('#editDeviceModeManual').disabled = true;
  document.querySelector('#editDeviceModeGarmin').disabled = true;
  editGarminProof = '';
  editGarminSaved = false;
  note.textContent = 'Validando credenciales con Garmin Connect…';
  try {
    const response = await fetch('/api/garmin/verify', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo validar la cuenta Garmin.');
    editGarminProof = result.proof;
    editGarminSaved = true;
    editGarminChanged = false;
    note.textContent = 'Cuenta correcta. Se guardará cifrada al guardar las preferencias.';
    notifyApp(note.textContent, 'success');
  } catch (error) {
    note.textContent = error.message || 'No se pudo validar la cuenta Garmin.';
    notifyApp(note.textContent, 'error');
  } finally {
    document.querySelector('#editGarminUsername').disabled = false;
    document.querySelector('#editGarminPassword').disabled = false;
    document.querySelector('#editDeviceModeManual').disabled = false;
    document.querySelector('#editDeviceModeGarmin').disabled = false;
    updateEditGarminState();
  }
});
document.querySelector('#editUnlinkGarminButton')?.addEventListener('click', async () => {
  const button = document.querySelector('#editUnlinkGarminButton');
  const feedback = document.querySelector('#preferencesEditFeedback');
  button.disabled = true;
  try {
    const response = await fetch('/api/integrations/garmin', { method: 'DELETE', credentials: 'same-origin' });
    if (!response.ok) throw new Error((await response.json()).error || 'No se pudo desvincular Garmin.');
    editGarminProof = '';
    editGarminSaved = false;
    editGarminStored = false;
    editGarminChanged = false;
    document.querySelector('#editDeviceModeManual').checked = true;
    document.querySelector('#editGarminUsername').value = '';
    document.querySelector('#editGarminPassword').value = '';
    document.querySelector('#editGarminCredentialsNote').textContent = 'Cuenta desvinculada. Puedes continuar en modo manual.';
    showEditGarminCredentials();
    updateEditGarminState();
    feedback.textContent = 'Cuenta Garmin desvinculada.';
    notifyApp(feedback.textContent, 'success');
  } catch (error) {
    feedback.textContent = error.message || 'No se pudo desvincular Garmin.';
    notifyApp(feedback.textContent, 'error');
  } finally { button.disabled = false; }
});
document.querySelector('#morePreferencesButton')?.addEventListener('click', async () => {
  preferencesEditDialog.showModal();
  const save = document.querySelector('#savePreferencesEditButton');
  const feedback = document.querySelector('#preferencesEditFeedback');
  let loaded = false;
  save.disabled = true;
  feedback.textContent = 'Cargando preferencias guardadas…';
  try {
    const response = await fetch('/api/onboarding/preferences?includeGarminEmail=1', { credentials: 'same-origin' });
    if (!response.ok) throw new Error('No se pudieron cargar las preferencias.');
    const { preferences } = await response.json();
    const set = (id, value) => { document.querySelector(`#${id}`).value = value ?? ''; };
    set('editDietPattern', preferences.patronAlimentario);
    set('editPreferredFoods', preferences.preferredFoods);
    set('editAvoidedFoods', preferences.avoidedFoods);
    set('editAllergiesStatus', preferences.allergiesStatus);
    set('editAllergiesDetails', preferences.allergiesDetails);
    set('editMedicationsStatus', preferences.medicationsStatus);
    set('editMedicationsDetails', preferences.medicationsDetails);
    set('editGarminUsername', preferences.garminEmail);
    document.querySelector('#editDeviceModeManual').checked = preferences.deviceMode === 'ninguno';
    document.querySelector('#editDeviceModeGarmin').checked = preferences.deviceMode === 'garmin';
    editGarminStored = preferences.garminConnected === true;
    editGarminSaved = editGarminStored;
    editGarminProof = '';
    editGarminChanged = false;
    document.querySelector('#editGarminCredentialsNote').textContent = editGarminStored
      ? 'Tu cuenta Garmin ya está guardada.' : 'Prueba la cuenta antes de guardar. Las credenciales se almacenan cifradas.';
    showEditGarminCredentials();
    updateEditGarminState();
    toggleDetails('editAllergiesStatus', 'editAllergiesDetailsLabel', 'editAllergiesDetails', 'registradas');
    toggleDetails('editMedicationsStatus', 'editMedicationsDetailsLabel', 'editMedicationsDetails', 'registrados');
    feedback.textContent = '';
    loaded = true;
  } catch (error) {
    feedback.textContent = error.message || 'No se pudieron cargar las preferencias.';
    notifyApp(feedback.textContent, 'error');
  } finally {
    save.disabled = !loaded;
  }
});
document.querySelector('#closePreferencesEdit')?.addEventListener('click', () => preferencesEditDialog.close());
document.querySelector('#cancelPreferencesEdit')?.addEventListener('click', () => preferencesEditDialog.close());
preferencesEditForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const feedback = document.querySelector('#preferencesEditFeedback');
  const save = document.querySelector('#savePreferencesEditButton');
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  feedback.textContent = '';
  save.disabled = true;
  try {
    const response = await fetch('/api/onboarding/preferences', {
      method: 'POST', credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-Client-Timezone': timezone },
      body: JSON.stringify({
        deviceMode: document.querySelector('#editDeviceModeManual').checked ? 'ninguno'
          : document.querySelector('#editDeviceModeGarmin').checked ? 'garmin' : '',
        patronAlimentario: document.querySelector('#editDietPattern').value,
        preferredFoods: document.querySelector('#editPreferredFoods').value,
        avoidedFoods: document.querySelector('#editAvoidedFoods').value,
        allergiesStatus: document.querySelector('#editAllergiesStatus').value,
        allergiesDetails: document.querySelector('#editAllergiesDetails').value,
        medicationsStatus: document.querySelector('#editMedicationsStatus').value,
        medicationsDetails: document.querySelector('#editMedicationsDetails').value,
        ...(document.querySelector('#editDeviceModeGarmin').checked && editGarminProof ? {
          garminEmail: document.querySelector('#editGarminUsername').value.trim(),
          garminPassword: document.querySelector('#editGarminPassword').value,
          garminProof: editGarminProof,
        } : document.querySelector('#editDeviceModeGarmin').checked ? { garminCredentialsModified: editGarminChanged } : {}),
      }),
    });
    if (!response.ok) {
      const result = await response.json();
      throw new Error(result.error || 'No se pudieron guardar las preferencias.');
    }
    preferencesEditDialog.close();
    notifyApp('Preferencias actualizadas.', 'success');
  } catch (error) {
    feedback.textContent = error.message || 'No se pudieron guardar las preferencias.';
    notifyApp(feedback.textContent, 'error');
  } finally {
    save.disabled = false;
  }
});

document.querySelector('#logoutButton')?.addEventListener('click', () => logout());

const biometricsModal = document.querySelector('#biometricsModal');
const biometricForm = document.querySelector('#biometricsForm');
const biometricSource = document.querySelector('#biometricSource');
const biaFields = document.querySelector('#biometricBiaFields');
let biometricTrigger;

function updateBiometricSource() {
  if (!biaFields || !biometricSource) return;
  biaFields.hidden = biometricSource.value !== 'bia';
  biometricSource.setAttribute('aria-expanded', String(!biaFields.hidden));
  if (biaFields.hidden) biaFields.querySelectorAll('input').forEach((input) => { input.value = ''; });
}

async function loadBiometrics() {
  const tableBody = document.querySelector('#biometricsTableBody');
  if (!tableBody) return;
  tableBody.setAttribute('aria-busy', 'true');
  try {
    const response = await fetch('/api/biometrics', { credentials: 'same-origin' });
    if (!response.ok) throw new Error();
    const { records } = await response.json();
    tableBody.replaceChildren();
    if (!records.length) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      appendPlainText(empty, 'Sin registros biométricos todavía. Registra el peso aquí y agrega tu estatura en Perfil de cuenta para disponer de una ');
      empty.append(createTermHelp('TMB', tmbExplanation));
      appendPlainText(empty, ' estimada por ');
      empty.append(createTermHelp('Mifflin', mifflinExplanation));
      appendPlainText(empty, '.');
      tableBody.append(empty);
      return;
    }
    const table = document.createElement('table');
    table.className = 'biometric-records-table';
    const labels = ['Fecha', 'Fuente', 'Edad corporal', 'Grasa %', 'RM kcal', 'Grasa visceral', 'IMC', 'Peso kg', 'Músculo %'];
    const header = table.createTHead().insertRow();
    labels.forEach((label) => { const cell = document.createElement('th'); cell.scope = 'col'; cell.textContent = label; header.append(cell); });
    const body = table.createTBody();
    for (const record of records) {
      const row = body.insertRow();
      const values = [record.measuredAt, null, record.bodyAge, record.bodyFatPct, record.restingMetabolismKcal, record.visceralFat, record.bmi, record.weightKg, record.musclePct];
      for (const [index, value] of values.entries()) {
        const cell = row.insertCell();
        if (index === 1 && record.source === 'mifflin') {
          appendPlainText(cell, 'Manual · ');
          cell.append(createTermHelp('Mifflin', mifflinExplanation));
          appendPlainText(cell, ' (estimado)');
        } else if (index === 1) cell.textContent = record.source === 'bia' ? 'BIA' : 'Manual';
        else cell.textContent = value == null || value === '' ? '—' : String(value);
      }
    }
    tableBody.append(table);
    if (!records.some((record) => record.restingMetabolismKcal != null)) {
      const hint = document.createElement('div');
      hint.className = 'hint';
      appendPlainText(hint, 'Aún no hay ');
      hint.append(createTermHelp('TMB', tmbExplanation));
      appendPlainText(hint, '. Registra peso biométrico y estatura en Perfil de cuenta; ');
      hint.append(createTermHelp('Mifflin', mifflinExplanation));
      appendPlainText(hint, ' usa edad y sexo del perfil.');
      tableBody.append(hint);
    }
  } catch {
    tableBody.textContent = 'No se pudieron cargar las mediciones.';
    notifyApp('No se pudieron cargar las mediciones.', 'error');
    return false;
  } finally {
    tableBody.setAttribute('aria-busy', 'false');
  }
}

function openBiometrics(event) {
  if (!biometricsModal) return;
  biometricTrigger = event.currentTarget;
  if (!biometricsModal.open) biometricsModal.showModal();
  updateBiometricSource();
  document.querySelector('#biometricWeight').focus();
  loadBiometrics();
}

function closeBiometrics() {
  if (biometricsModal?.open) biometricsModal.close();
  biometricTrigger?.focus();
}

document.querySelector('#moreBiometricsButton')?.addEventListener('click', openBiometrics);
document.querySelector('#closeBiometricsModal')?.addEventListener('click', closeBiometrics);
biometricsModal?.addEventListener('click', (event) => { if (event.target === biometricsModal) closeBiometrics(); });
biometricSource?.addEventListener('change', updateBiometricSource);
biometricForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const submit = biometricForm.querySelector('button[type="submit"]');
  if (submit.disabled) return;
  const originalText = submit.textContent;
  submit.disabled = true;
  submit.textContent = 'Guardando…';
  const feedback = document.querySelector('#biometricsFormFeedback');
  feedback.textContent = '';
  const isBia = biometricSource.value === 'bia';
  const value = (id) => document.querySelector(`#${id}`).value;
  try {
    const response = await fetch('/api/biometrics', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: biometricSource.value, weightKg: value('biometricWeight'),
        bodyAge: isBia ? value('biometricBodyAge') : '', bodyFatPct: isBia ? value('biometricBodyFat') : '',
        restingMetabolismKcal: isBia ? value('biometricBmr') : '', visceralFat: isBia ? value('biometricVisceral') : '',
        bmi: isBia ? value('biometricBmi') : '', musclePct: isBia ? value('biometricMuscle') : '', notes: value('biometricNotes'),
      }),
    });
    const result = await response.json();
    if (!response.ok) {
      throw new Error(result.error || 'No se pudo guardar la medición.');
    }
    biometricForm.reset();
    updateBiometricSource();
    feedback.textContent = result.tmbStatus === 'created' ? 'Registro biométrico guardado; se agregó una estimación del metabolismo basal.' : 'Registro biométrico guardado.';
    notifyApp(feedback.textContent, 'success');
    const [historyLoaded, profile] = await Promise.all([loadBiometrics(), loadAccountProfile()]);
    if (historyLoaded === false || !profile) {
      feedback.textContent = 'La medición quedó guardada. No se pudo actualizar la vista; no vuelvas a enviarla.';
      notifyApp(feedback.textContent, 'info');
    }
  } catch (error) {
    feedback.textContent = error.message || 'No se pudo guardar la medición.';
    notifyApp(feedback.textContent, 'error');
  } finally {
    submit.disabled = false;
    submit.textContent = originalText;
  }
});

const plicometroModal = document.querySelector('#plicometroModal');
const plicometroForm = document.querySelector('#plicometroForm');
let plicometroTrigger;
const plicometroFields = [
  ['tricepsMm', 'Tríceps'], ['bicepsMm', 'Bíceps'], ['subescapularMm', 'Subescapular'],
  ['suprailiacoMm', 'Suprailíaco'], ['abdominalMm', 'Abdominal'], ['musloAnteriorMm', 'Muslo anterior'],
  ['pantorrillaMm', 'Pantorrilla'],
];
const localDate = () => {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};

async function loadPlicometrics() {
  const tableBody = document.querySelector('#plicometroTableBody');
  tableBody.setAttribute('aria-busy', 'true');
  try {
    const response = await fetch('/api/plicometrics', { credentials: 'same-origin' });
    if (!response.ok) throw new Error();
    const { records } = await response.json();
    tableBody.replaceChildren();
    if (!records.length) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = 'Todavía no hay mediciones de plicómetro.';
      tableBody.append(empty);
      return;
    }
    const table = document.createElement('table');
    table.className = 'biometric-records-table';
    const headings = ['Fecha', ...plicometroFields.map(([, label]) => `${label} mm`)];
    const header = table.createTHead().insertRow();
    headings.forEach((label) => { const cell = document.createElement('th'); cell.scope = 'col'; cell.textContent = label; header.append(cell); });
    const body = table.createTBody();
    for (const record of records) {
      const row = body.insertRow();
      for (const value of [record.fecha, ...plicometroFields.map(([key]) => record[key])]) {
        row.insertCell().textContent = value == null || value === '' ? '—' : String(value);
      }
    }
    tableBody.append(table);
  } catch {
    tableBody.textContent = 'No se pudieron cargar las mediciones de plicómetro.';
    notifyApp('No se pudieron cargar las mediciones de plicómetro.', 'error');
  } finally {
    tableBody.setAttribute('aria-busy', 'false');
  }
}

document.querySelector('#morePlicometroButton')?.addEventListener('click', (event) => {
  plicometroTrigger = event.currentTarget;
  document.querySelector('#plicometroDate').value = document.querySelector('#daySelect')?.value || localDate();
  plicometroModal.showModal();
  document.querySelector('#plicometroDate').focus();
  loadPlicometrics();
});
const closePlicometro = () => plicometroModal.close();
document.querySelector('#closePlicometroModal')?.addEventListener('click', closePlicometro);
document.querySelector('#cancelPlicometroModal')?.addEventListener('click', closePlicometro);
plicometroModal?.addEventListener('close', () => plicometroTrigger?.focus());
plicometroForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const feedback = document.querySelector('#plicometroFormFeedback');
  const submit = plicometroForm.querySelector('button[type="submit"]');
  feedback.textContent = '';
  submit.disabled = true;
  try {
    const value = (id) => document.querySelector(`#plicometro${id}`).value;
    const response = await fetch('/api/plicometrics', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fecha: value('Date'), tricepsMm: value('Triceps'), bicepsMm: value('Biceps'),
        subescapularMm: value('Subescapular'), suprailiacoMm: value('Suprailiaco'),
        abdominalMm: value('Abdominal'), musloAnteriorMm: value('Muslo'), pantorrillaMm: value('Pantorrilla'),
      }),
    });
    if (!response.ok) throw new Error((await response.json()).error || 'No se pudo guardar el registro.');
    plicometroForm.reset();
    document.querySelector('#plicometroDate').value = document.querySelector('#daySelect')?.value || localDate();
    feedback.textContent = 'Registro de plicómetro guardado.';
    await loadPlicometrics();
    notifyApp(feedback.textContent, 'success');
  } catch (error) {
    feedback.textContent = error.message || 'No se pudo guardar el registro.';
    notifyApp(feedback.textContent, 'error');
  } finally {
    submit.disabled = false;
  }
});

const trainingDialog = document.querySelector('#trainingModal');
const trainingTrigger = document.querySelector('#addTrainingButton');
const trainingInput = document.querySelector('#trainingDescription');
const trainingAnalyzeButton = document.querySelector('#trainingAnalyzeButton');
const trainingLoading = document.querySelector('#trainingLoading');
const trainingLoadingText = document.querySelector('#trainingLoadingText');
const trainingFeedback = document.querySelector('#trainingFeedback');
const trainingChatMessages = document.querySelector('#trainingChatMessages');
const syncGarminTrainingButton = document.querySelector('#syncGarminTrainingButton');
const trainingModeToggle = document.querySelector('#trainingModeToggle');
const trainingDescriptionFields = document.querySelector('#trainingDescriptionFields');
let trainingOpenGeneration = 0;
let trainingSessionReady = false;
let trainingSessionUiInitialized = false;
let trainingOpenCodeSessionActive = false;
let trainingPending = false;
let trainingSaving = false;
let trainingSavedAt = null;
let trainingEntryDate = '';
let garminInclusionPending = false;
let pendingTrainingSave = draftStorage('training');
let trainingGarminConnected = false;
const trainingModeStorageKey = 'nutriTrainingMode';
function savedTrainingMode() {
  try { return localStorage.getItem(trainingModeStorageKey) === 'garmin' ? 'garmin' : 'description'; }
  catch { return 'description'; }
}
function updateTrainingMode() {
  const useGarmin = !pendingTrainingSave && trainingGarminConnected && document.querySelector('[name="trainingMode"]:checked')?.value === 'garmin';
  trainingAnalyzeButton.hidden = useGarmin;
  trainingAnalyzeButton.textContent = pendingTrainingSave ? 'Reintentar guardado' : 'Enviar mensaje';
  syncGarminTrainingButton.hidden = !useGarmin;
  trainingDescriptionFields.hidden = useGarmin;
  const prompt = document.querySelector('#trainingInitialPrompt');
  if (prompt) prompt.textContent = pendingTrainingSave ? 'Hay un guardado pendiente. Pulsa Reintentar guardado para reenviar los mismos datos, sin volver a analizar.' : useGarmin
    ? `Consultaré las actividades y el resumen Garmin del ${trainingEntryDate}.`
    : `Describe tu entrenamiento o tus pasos del ${trainingEntryDate}. Incluye actividad, duración e intensidad si hiciste ejercicio.`;
}
async function showGarminTrainingSync(generation) {
  syncGarminTrainingButton.hidden = true;
  trainingModeToggle.hidden = true;
  try {
    const response = await fetch('/api/onboarding/preferences', { credentials: 'same-origin' });
    if (!response.ok) return;
    const { preferences } = await response.json();
    if (generation === trainingOpenGeneration) {
      trainingGarminConnected = preferences?.garminConnected === true && preferences.deviceMode === 'garmin';
      trainingModeToggle.hidden = !trainingGarminConnected;
      updateTrainingMode();
    }
  } catch {}
}
trainingTrigger?.addEventListener('click', () => {
  if (trainingPending || trainingSessionUiInitialized) { trainingDialog?.showModal(); return; }
  trainingSessionUiInitialized = true;
  trainingEntryDate = pendingTrainingSave?.body.date || dayInput?.value || localDate();
  const generation = ++trainingOpenGeneration;
  trainingSessionReady = true;
  trainingOpenCodeSessionActive = false;
  trainingSavedAt = null;
  trainingInput.value = '';
  trainingInput.disabled = Boolean(pendingTrainingSave);
  trainingAnalyzeButton.disabled = false;
  trainingFeedback.classList.remove('food-session-error');
  trainingGarminConnected = false;
  document.querySelector(`[name="trainingMode"][value="${savedTrainingMode()}"]`).checked = true;
  updateTrainingMode();
  trainingFeedback.textContent = pendingTrainingSave ? `Hay un guardado pendiente para ${pendingTrainingSave.body.date}. Reinténtalo sin volver a analizar.` : '';
  trainingChatMessages.replaceChildren();
  appendTrainingMessage('assistant', 'Cuéntame qué entrenamiento hiciste. Por ejemplo: actividad, tiempo, distancia e intensidad.');
  document.querySelector('#trainingChatMessages .food-chat-message:first-child .food-chat-text').id = 'trainingInitialPrompt';
  updateTrainingMode();
  if (pendingTrainingSave) appendTrainingMessage('user', pendingTrainingSave.body.description);
  trainingDialog?.showModal();
  void showGarminTrainingSync(generation);
  trainingInput.focus();
});
trainingModeToggle?.addEventListener('change', (event) => {
  try { localStorage.setItem(trainingModeStorageKey, event.target.value); } catch {}
  updateTrainingMode();
});
syncGarminTrainingButton?.addEventListener('click', async () => {
  const date = trainingEntryDate;
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  syncGarminTrainingButton.disabled = true;
  trainingFeedback.textContent = `Consultando actividades Garmin del ${date}…`;
  trainingFeedback.setAttribute('aria-busy', 'true');
  notifyApp(trainingFeedback.textContent, 'info');
  try {
    const response = await fetch('/api/integrations/garmin/sync', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Client-Timezone': timezone },
      body: JSON.stringify({ date }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudieron sincronizar las actividades Garmin.');
    if (!dayInput?.value || dayInput.value === date) await Promise.all([loadTrainingEntries(date), loadDailySteps(date)]);
    const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;
    const activityParts = [
      result.saved ? plural(result.saved, 'actividad nueva guardada', 'actividades nuevas guardadas') : '',
      result.updated ? plural(result.updated, 'actividad actualizada por cambios en Garmin', 'actividades actualizadas por cambios en Garmin') : '',
      result.unchanged ? plural(result.unchanged, 'actividad sin cambios', 'actividades sin cambios') : '',
    ].filter(Boolean);
    const activityMessage = result.activitiesUnavailable ? `No se pudieron consultar las actividades Garmin del ${date}; se conservaron los registros existentes.`
      : !result.activities ? `Garmin no tiene actividades para el ${date}.`
        : activityParts.length ? `Actividades Garmin del ${date}: ${activityParts.join('; ')}.`
          : `No hubo cambios registrados en las actividades Garmin del ${date}.`;
    const stepsMessages = (result.dailySummaries || []).map((summary) => {
      const steps = summary.stepsSaved
        ? `${new Intl.NumberFormat('es-MX').format(summary.stepsCount)} pasos guardados`
        : 'pasos no disponibles para guardar';
      const activeCalories = summary.activeCaloriesSaved
        ? `${summary.activeKilocalories} kcal activas guardadas`
        : summary.activeKilocalories == null
          ? 'Garmin no proporcionó kcal activas'
          : `${summary.activeKilocalories} kcal activas recibidas, no guardadas porque faltó un conteo válido de pasos`;
      return `Resumen Garmin ${summary.date}: ${steps}; ${activeCalories}.`;
    });
    const message = `${activityMessage}${stepsMessages.length ? ` ${stepsMessages.join(' ')}` : ''}`;
    appendTrainingMessage('assistant', message);
    trainingFeedback.textContent = message;
    const partialFailure = result.activitiesUnavailable || (result.dailySummaries || []).some((summary) =>
      !summary.stepsSaved || summary.activeKilocalories == null || !summary.activeCaloriesSaved);
    notifyApp(message, partialFailure ? 'warning' : 'success');
  } catch (error) {
    trainingFeedback.textContent = error.message || 'No se pudieron sincronizar las actividades Garmin.';
    appendTrainingMessage('error', trainingFeedback.textContent);
    notifyApp(trainingFeedback.textContent, 'error');
  } finally {
    trainingFeedback.removeAttribute('aria-busy');
    syncGarminTrainingButton.disabled = false;
  }
});
async function cancelTrainingDialog() {
  if (trainingSaving) { notifyApp('Espera a que termine el guardado antes de cancelar.', 'info'); return; }
  const hasWork = trainingOpenCodeSessionActive || trainingPending || Boolean(trainingInput?.value.trim())
    || Boolean(trainingChatMessages?.querySelector('[data-role="user"]'));
  if (!hasWork && !pendingTrainingSave) { trainingSessionUiInitialized = false; trainingDialog?.close(); return; }
  if (!await confirmFlowExit('El análisis y la conversación de entrenamiento sin guardar se eliminarán. ¿Quieres salir?')) return;
  const generation = ++trainingOpenGeneration;
  try {
    const response = await fetch('/api/training/session', { method: 'DELETE', credentials: 'same-origin' });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'No se pudo eliminar la sesión de entrenamiento.');
    trainingSessionReady = trainingSessionUiInitialized = false;
    trainingOpenCodeSessionActive = false;
    trainingPending = false;
    trainingSavedAt = null;
    pendingTrainingSave = null;
    garminInclusionPending = false;
    draftStorage('training', null);
    trainingDialog?.close();
    notifyApp('Sesión e historial del entrenamiento eliminados.', 'success');
  } catch (error) {
    if (generation === trainingOpenGeneration) {
      trainingSessionReady = true;
      trainingOpenCodeSessionActive = true;
      trainingAnalyzeButton.disabled = false;
      trainingInput.disabled = false;
      notifyApp(error.message, 'error');
    }
  }
}
document.querySelector('#closeTrainingModal')?.addEventListener('click', cancelTrainingDialog);
trainingDialog?.addEventListener('cancel', (event) => { event.preventDefault(); void cancelTrainingDialog(); });
trainingDialog?.addEventListener('click', (event) => { if (event.target === trainingDialog) void cancelTrainingDialog(); });
trainingDialog?.addEventListener('close', () => trainingTrigger?.focus());
function appendTrainingMessage(role, content) {
  const bubble = document.createElement('div');
  bubble.className = 'food-chat-message';
  bubble.dataset.role = role;
  const speaker = document.createElement('span');
  speaker.className = 'food-chat-speaker';
  speaker.textContent = role === 'user' ? 'Tú' : role === 'error' ? 'Error' : 'Asistente';
  const text = document.createElement('p');
  text.className = 'food-chat-text';
  text.textContent = content;
  bubble.append(speaker, text);
  trainingChatMessages.append(bubble);
  scrollChatToLatest(trainingChatMessages);
  return bubble;
}
function askGarminSessionInclusion(question) {
  return new Promise((resolve) => {
    const message = appendTrainingMessage('assistant', question);
    const choices = document.createElement('div');
    choices.className = 'training-garmin-confirmation';
    const yes = document.createElement('button');
    yes.type = 'button';
    yes.className = 'button-primary';
    yes.textContent = 'Sí, Garmin la registró';
    const no = document.createElement('button');
    no.type = 'button';
    no.className = 'button-muted';
    no.textContent = 'No, Garmin no la registró';
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      trainingDialog.removeEventListener('close', closed);
      yes.disabled = no.disabled = true;
      choices.remove();
      if (value !== null) message.querySelector('.food-chat-text').textContent = `${question}\nRespuesta registrada: ${value ? 'Garmin ya la contó.' : 'Garmin no la contó.'}`;
      resolve(value);
    };
    const closed = () => finish(null);
    yes.addEventListener('click', () => finish(true));
    no.addEventListener('click', () => finish(false));
    choices.append(yes, no);
    message.append(choices);
    trainingDialog.addEventListener('close', closed, { once: true });
    yes.focus();
  });
}
async function savePendingTraining(generation) {
  const pending = pendingTrainingSave;
  const saveBody = pending.body;
  trainingSaving = true;
  trainingLoadingText.textContent = 'Guardando entrenamiento…';
  trainingFeedback.textContent = 'Guardando el entrenamiento…';
  const send = () => fetch('/api/training-entries', {
    method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Client-Timezone': pending.timezone },
    body: JSON.stringify(saveBody),
  });
  let response = await send();
  let saved = await response.json();
  if (response.ok && saved.requiresGarminConfirmation) {
    garminInclusionPending = true;
    trainingSaving = false;
    trainingLoading.hidden = true;
    trainingFeedback.textContent = saved.question;
    notifyApp(saved.question, 'info');
    const included = await askGarminSessionInclusion(saved.question);
    garminInclusionPending = false;
    if (included == null || generation !== trainingOpenGeneration) return;
    saveBody.garminIncluded = included;
    draftStorage('training', pending);
    trainingSaving = true;
    trainingLoading.hidden = false;
    response = await send();
    saved = await response.json();
    if (response.ok && saved.requiresGarminConfirmation) throw new Error('No se pudo confirmar si Garmin ya cuenta esta sesión.');
  }
  if (!response.ok) {
    if (response.status === 400 || response.status === 409 && saved.entryId) {
      pendingTrainingSave = null;
      draftStorage('training', null);
      trainingSavedAt = null;
      if (response.status === 409) {
        trainingSessionReady = trainingSessionUiInitialized = false;
        trainingDialog.close();
        await loadTrainingEntries(dayInput?.value || saveBody.date);
        throw new Error(`Ya existe el registro «${saved.activity}» del ${saved.date}. Revisa ese día antes de crear otro entrenamiento.`);
      }
      trainingInput.value = saveBody.description;
    }
    throw new Error(saved.error || 'No se pudo guardar el entrenamiento.');
  }
  pendingTrainingSave = null;
  draftStorage('training', null);
  trainingSavedAt = null;
  trainingSaving = false;
  trainingOpenCodeSessionActive = false;
  trainingSessionReady = trainingSessionUiInitialized = false;
  trainingDialog.close();
  let refreshed = true;
  try { refreshed = await loadTrainingEntries(saveBody.date) !== false; } catch { refreshed = false; }
  trainingFeedback.textContent = (saved.savedAt ? `Entrenamiento guardado a las ${saved.savedAt}.` : 'Entrenamiento guardado.')
    + (refreshed ? '' : ' No se pudo actualizar la vista. Actualiza el día; no vuelvas a guardar el entrenamiento.');
  notifyApp(trainingFeedback.textContent, refreshed ? 'success' : 'info');
  await notifyResultIfHidden(trainingDialog, 'entrenamiento', 'guardado', 'Entrenamiento guardado', trainingFeedback.textContent);
}

trainingAnalyzeButton?.addEventListener('click', async () => {
  const generation = trainingOpenGeneration;
  const description = trainingInput.value.trim();
  const retrying = Boolean(pendingTrainingSave?.body);
  if ((!description && !retrying) || trainingAnalyzeButton.disabled || trainingPending) { if (!description && !retrying) trainingFeedback.textContent = 'Describe el entrenamiento para continuar.'; return; }
  const nutritionDate = trainingEntryDate || dayInput?.value || localDate();
  trainingPending = true;
  trainingTrigger.setAttribute('aria-busy', 'true');
  document.querySelector('#trainingButtonLoading').hidden = false;
  trainingFeedback.textContent = 'Enviando la descripción…';
  trainingLoading.hidden = false;
  void requestScreenWakeLock();
  trainingLoadingText.textContent = 'Analizando entrenamiento…';
  trainingInput.disabled = true;
  trainingAnalyzeButton.disabled = true;
  const userMessage = !retrying && appendTrainingMessage('user', description);
  let analyzing = !retrying;
  const progressId = createFoodRequestId();
  const progress = retrying ? null : startTrainingProgress(progressId, appendTrainingMessage);
  trainingInput.value = '';
  notifyApp(retrying ? 'Reintentando el mismo guardado, sin repetir el análisis.' : 'Analizando el entrenamiento.', 'info');
  try {
    if (retrying) { await savePendingTraining(generation); return; }
    const response = await fetch('/api/training-analysis', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Client-Timezone': Intl.DateTimeFormat().resolvedOptions().timeZone },
      body: JSON.stringify({ description, date: nutritionDate, progressId, userMessages: [...trainingChatMessages.querySelectorAll('.food-chat-message[data-role="user"] .food-chat-text')].map((node) => node.textContent.trim()).slice(-20), suppressNotification: true }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo analizar el entrenamiento.');
    analyzing = false;
    if (generation !== trainingOpenGeneration) return;
    trainingOpenCodeSessionActive = true;
    const analysis = result.analysis;
    if (analysis.stepsSaved) {
      const stepEnergyMessage = analysis.stepsSaved.caloriesKcal == null ? ' No se pudo estimar el gasto de pasos porque falta peso biométrico reciente o estatura.'
        : analysis.stepsSaved.energyMethod === 'garmin_active' ? ` Garmin reporta ${new Intl.NumberFormat('es-MX').format(analysis.stepsSaved.caloriesKcal)} kcal activas para ese día.`
          : ` Gasto por pasos estimado: ~${new Intl.NumberFormat('es-MX').format(analysis.stepsSaved.caloriesKcal)} kcal.`;
      const stepsMessage = `${new Intl.NumberFormat('es-MX').format(analysis.stepsSaved.stepsCount)} pasos guardados para ${analysis.stepsSaved.date}.${stepEnergyMessage}`;
      appendTrainingMessage('assistant', stepsMessage);
      notifyApp(stepsMessage, 'success');
      void loadDailySteps(analysis.stepsSaved.date);
    }
    if (!analysis.trainingSession) {
      trainingFeedback.textContent = analysis.stepsSaved ? 'Pasos guardados; no se registró una sesión de entrenamiento.' : 'No se registró una sesión de entrenamiento.';
      appendTrainingMessage('assistant', analysis.stepsSaved
        ? 'Guardé tus pasos, pero no identifiqué una sesión de entrenamiento, así que no se guardó ninguna. Si hiciste ejercicio, descríbelo con actividad y duración, por ejemplo: «Corrí 30 minutos a ritmo moderado».'
        : 'No identifiqué una sesión de entrenamiento en tu mensaje, así que no se guardó nada. Describe qué actividad hiciste y cuánto duró, por ejemplo: «Corrí 30 minutos a ritmo moderado».');
      await notifyResultIfHidden(trainingDialog, 'entrenamiento', 'generado', 'Resultado del entrenamiento', trainingFeedback.textContent);
      return;
    }
    if (analysis.saveTimeStatus === 'invalid') throw new Error('La hora indicada no es válida.');
    if (analysis.saveTimeStatus === 'specified') trainingSavedAt = analysis.requestedSaveTime;
    const context = analysis.biometricContext;
    const profile = [
      context.latestWeightKg == null ? '' : `Peso registrado: ${context.latestWeightKg} kg${context.weightMeasuredAt ? ` (${context.weightMeasuredAt})` : ''}`,
      context.latestWeightStale ? `El peso registrado supera 60 días (${context.weightMeasuredAt || 'fecha desconocida'}); confirma tu peso actual.` : '',
      context.registeredHeightCm == null ? '' : `Estatura registrada: ${context.registeredHeightCm} cm`,
    ].filter(Boolean).join(' · ');
    const message = analysis.caloriesKcal == null ? analysis.question
      : `Gasto bruto estimado: ~${new Intl.NumberFormat('es-MX', { maximumFractionDigits: 0 }).format(analysis.caloriesKcal)} kcal.\n${analysis.activity} · ${analysis.durationMinutes} min · ${analysis.weightKg} kg · ${analysis.met} MET (estimado).\nFórmula: ${analysis.formula}${profile ? `\nContexto del perfil: ${profile}` : ''}`;
    if (message) appendTrainingMessage('assistant', message);
    if (analysis.saveTimeStatus === 'ambiguous') {
      appendTrainingMessage('assistant', 'Indica la hora con a. m./p. m. o en formato de 24 horas para guardarla correctamente.');
      trainingFeedback.textContent = 'Aclara la hora de guardado; todavía no se guardó el entrenamiento.';
      await notifyResultIfHidden(trainingDialog, 'entrenamiento', 'requiere_respuesta', 'Entrenamiento: falta la hora', 'Indica la hora para guardar la sesión.', null);
      return;
    }
    if (analysis.caloriesKcal == null) {
      trainingFeedback.textContent = analysis.question || 'Falta un dato para completar el análisis.';
      await notifyResultIfHidden(trainingDialog, 'entrenamiento', 'requiere_respuesta', 'Entrenamiento: falta una aclaración', trainingFeedback.textContent);
      return;
    }
    const turns = [...trainingChatMessages.querySelectorAll('.food-chat-message[data-role="user"] .food-chat-text')].map((node) => node.textContent.trim()).filter(Boolean);
    const userTurns = turns.filter((turn, index) => !index || turn !== turns[index - 1]);
    const descriptionToSave = userTurns.join(' · ').length <= 1200 ? userTurns.join(' · ')
      : `${userTurns[0].slice(0, 550)} … ${userTurns.at(-1).slice(-600)}`;
    const timezone = analysis.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    const clock = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: timezone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date()).map(({ type, value }) => [type, value]));
    pendingTrainingSave = { expiresAt: Date.now() + 24 * 60 * 60 * 1000, timezone, body: {
      requestId: createFoodRequestId(), description: descriptionToSave, analysis, savedAt: trainingSavedAt || `${clock.hour}:${clock.minute}`, date: nutritionDate, suppressNotification: true,
    } };
    if (!draftStorage('training', pendingTrainingSave)) notifyApp('El guardado puede reintentarse aquí, pero no pudo respaldarse para una recarga.', 'info');
    await savePendingTraining(generation);
  } catch (error) {
    if (generation !== trainingOpenGeneration) return;
    if (analyzing) { trainingInput.value = description; userMessage.remove(); }
    appendTrainingMessage('error', error.message || 'No se pudo analizar el entrenamiento.');
    trainingFeedback.textContent = error.message || 'No se pudo analizar el entrenamiento.';
    notifyApp(trainingFeedback.textContent, 'error');
    await notifyResultIfHidden(trainingDialog, 'entrenamiento', 'error', 'No se pudo completar el entrenamiento', trainingFeedback.textContent);
  } finally {
    if (progress) await progress.stop(trainingOpenCodeSessionActive ? 'Análisis terminado.' : 'Análisis finalizado.');
    trainingSaving = false;
    trainingPending = false;
    trainingTrigger.setAttribute('aria-busy', 'false');
    document.querySelector('#trainingButtonLoading').hidden = true;
    if (generation === trainingOpenGeneration) {
      trainingLoading.hidden = true;
      trainingInput.disabled = Boolean(pendingTrainingSave);
      trainingAnalyzeButton.disabled = !trainingSessionReady;
      updateTrainingMode();
      if (trainingDialog.open) trainingInput.focus();
    }
  }
});

const foodDialog = document.querySelector('#registerFoodDialog');
const chefDialog = document.querySelector('#chefDialog');
const chefForm = document.querySelector('#chefForm');
const chefMessages = document.querySelector('#chefChatMessages');
const chefMessage = document.querySelector('#chefMessage');
const chefSendButton = document.querySelector('#chefSendButton');
const chefLoading = document.querySelector('#chefLoading');
const chefFeedback = document.querySelector('#chefFeedback');
let chefPending = false;
let chefClosing = false;
let chefSessionActive = false;

document.querySelector('#chefButton')?.addEventListener('click', () => {
  chefDialog?.showModal();
});

function appendChefMessage(role, content) {
  const bubble = document.createElement('div');
  bubble.className = 'food-chat-message';
  bubble.dataset.role = role;
  const speaker = document.createElement('span');
  speaker.className = 'food-chat-speaker';
  speaker.textContent = role === 'user' ? 'Tú' : role === 'error' ? 'Error' : 'Chef';
  const text = document.createElement('p');
  text.className = 'food-chat-text';
  text.textContent = content;
  bubble.append(speaker, text);
  chefMessages.append(bubble);
  scrollChatToLatest(chefMessages);
}

async function closeChefChat() {
  if (chefClosing) return;
  if (chefPending) { notifyApp('Espera a que Chef termine de responder antes de salir.', 'info'); return; }
  chefClosing = true;
  chefMessage.disabled = chefSendButton.disabled = true;
  try {
    const hasConversation = chefSessionActive || Boolean(chefMessages.querySelector('[data-role="user"]'));
    if (hasConversation && !await confirmFlowExit('La conversación temporal de Chef se eliminará. ¿Quieres salir?')) return;
    if (hasConversation) {
      const response = await fetch('/api/chef-chat/session', { method: 'DELETE', credentials: 'same-origin' });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || 'No se pudo cerrar el chat Chef.');
    }
    chefSessionActive = false;
    chefFeedback.textContent = '';
    chefMessages.replaceChildren();
    appendChefMessage('assistant', 'Para ayudarte con las calorías y macros que te quedan, dime qué ingredientes tienes y cuántas comidas quieres preparar para el resto del día.');
    chefDialog.close();
    if (hasConversation) notifyApp('Sesión temporal de Chef eliminada.', 'success');
  } catch (error) { notifyApp(error.message || 'No se pudo cerrar el chat Chef.', 'error'); }
  finally {
    chefClosing = false;
    chefMessage.disabled = chefSendButton.disabled = false;
  }
}

document.querySelector('#closeChefDialog')?.addEventListener('click', closeChefChat);
chefDialog?.addEventListener('cancel', (event) => { event.preventDefault(); void closeChefChat(); });
chefDialog?.addEventListener('click', (event) => { if (event.target === chefDialog) void closeChefChat(); });
chefDialog?.addEventListener('close', () => document.querySelector('#chefButton')?.focus());
chefForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const message = chefMessage.value.trim();
  if (!message || chefPending || chefClosing) return;
  appendChefMessage('user', message);
  chefMessage.value = '';
  chefPending = chefSessionActive = true;
  chefMessage.disabled = chefSendButton.disabled = true;
  chefLoading.hidden = false;
  chefFeedback.textContent = 'Enviando mensaje a Chef…';
  chefDialog.setAttribute('aria-busy', 'true');
  notifyApp('Consultando a Chef.', 'info');
  try {
    const response = await fetch('/api/chef-chat', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Client-Timezone': Intl.DateTimeFormat().resolvedOptions().timeZone },
      body: JSON.stringify({ message, date: dayInput?.value || localDate() }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo generar una respuesta de Chef.');
    appendChefMessage('assistant', result.answer);
    chefFeedback.textContent = '';
  } catch (error) {
    chefMessage.value = message;
    appendChefMessage('error', error.message || 'No se pudo generar una respuesta de Chef.');
    chefFeedback.textContent = error.message || 'No se pudo generar una respuesta de Chef.';
    notifyApp(chefFeedback.textContent, 'error');
  } finally {
    chefPending = false;
    chefMessage.disabled = chefSendButton.disabled = false;
    chefLoading.hidden = true;
    chefDialog.removeAttribute('aria-busy');
    if (chefDialog.open) chefMessage.focus();
  }
});
const foodForm = document.querySelector('#registerFoodForm');
let foodTrigger;
let foodEntryDate = '';
const foodDate = () => foodEntryDate || document.querySelector('#daySelect')?.value || localDate();
let foodRequestId = '';
let foodTargetEntryId = null;
let foodPending = false;
let foodPreviewEdits = [];
let foodPendingQuestion = '';
function updateFoodButtonLabel() {
  const label = document.querySelector('#foodButtonLabel');
  if (!label) return;
  const typed = document.querySelector('#foodDescription').value.trim() || foodPreviewEdits.length;
  label.textContent = foodPending ? 'Ver análisis en curso'
    : foodSessionReady && typed ? 'Continuar texto sin enviar'
    : foodSessionReady && foodPendingQuestion ? `Responder: ${foodPendingQuestion.length > 90 ? `${foodPendingQuestion.slice(0, 89)}…` : foodPendingQuestion}`
    : foodSessionReady && foodOpenCodeSessionActive ? 'Continuar borrador de comida'
    : 'Registrar comida';
}
let foodSessionReady = false;
let foodSessionPreparing = false;
let foodOpenCodeSessionActive = false;
let foodSessionGeneration = 0;
let foodAudioContext;
let foodPhotoPending = false;
let foodPhotoController;
function foodMacroLines(text) {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const nutrient = /(?:calor(?:ies|[ií]as?)|kcal|energy|energ[ií]a|prote[ií]nas?|proteins?|carbohydrates?|carbohidratos?|total\s+carbs?|hidratos?\s+de\s+carbono|total\s+fat|grasas?\s+totales?|\bfat\b|grasas?)/i;
  const excluded = /saturated|grasas?\s+saturadas?|trans\s+fat|grasas?\s+trans|calor(?:ies|[ií]as?)\s+(?:from|de)\s+fat|calor[ií]as?\s+de\s+grasa|fiber|fibra|sugar|az[uú]car/i;
  const result = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index].includes('|')) {
      const cells = lines[index].split('|').map(cell => cell.trim());
      for (let cell = 0; cell < cells.length; cell += 1) {
        const label = cells[cell];
        if (!nutrient.test(label) || excluded.test(label)) continue;
        if (/\d/.test(label)) result.push(label);
        else if (/^\d/.test(cells[cell + 1] || '') && !/^\d/.test(cells[cell + 2] || '')) result.push(`${label} ${cells[++cell]}`);
      }
      continue;
    }
    if (!nutrient.test(lines[index]) || excluded.test(lines[index])) continue;
    result.push(lines[index]);
    if (!/\d/.test(lines[index]) && /^\d/.test(lines[index + 1] || '')) result.push(lines[++index]);
  }
  return [...new Set(result)].join('\n');
}

let foodCameraStream;
function closeFoodCamera() {
  foodCameraStream?.getTracks().forEach(track => track.stop());
  foodCameraStream = null;
  document.querySelector('#foodCameraVideo').srcObject = null;
  document.querySelector('#foodCameraDialog').close();
}
document.querySelector('#takeFoodPhotoButton')?.addEventListener('click', async () => {
  if (!foodSessionReady || foodPending || foodPhotoPending) {
    notifyApp('Espera a que el borrador de comida esté listo para leer una foto.', 'info');
    return;
  }
  if (foodCameraStream) return;
  const button = document.querySelector('#takeFoodPhotoButton');
  button.disabled = true;
  const dialog = document.querySelector('#foodCameraDialog');
  const draftId = foodRequestId;
  try {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Este navegador no permite acceder a la cámara.');
    foodCameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
    if (draftId !== foodRequestId || !foodDialog.open || !foodSessionReady || foodPending) {
      foodCameraStream.getTracks().forEach(track => track.stop());
      foodCameraStream = null;
      button.disabled = false;
      return;
    }
    document.querySelector('#foodCameraVideo').srcObject = foodCameraStream;
    document.querySelector('#captureFoodPhoto').disabled = false;
    document.querySelector('#foodCameraFeedback').textContent = 'Encuadra la etiqueta y toma la foto.';
    dialog.showModal();
  } catch (error) {
    foodCameraStream?.getTracks().forEach(track => track.stop());
    foodCameraStream = null;
    button.disabled = false;
    notifyApp(error.name === 'NotAllowedError' ? 'Permite el acceso a la cámara para tomar la foto.' : error.message || 'No se pudo abrir la cámara.', 'error');
  }
});
document.querySelector('#closeFoodCamera')?.addEventListener('click', closeFoodCamera);
document.querySelector('#cancelFoodCamera')?.addEventListener('click', closeFoodCamera);
document.querySelector('#foodCameraDialog')?.addEventListener('close', () => {
  foodCameraStream?.getTracks().forEach(track => track.stop());
  foodCameraStream = null;
  document.querySelector('#foodCameraVideo').srcObject = null;
  document.querySelector('#captureFoodPhoto').disabled = true;
  document.querySelector('#takeFoodPhotoButton').disabled = false;
});
document.querySelector('#captureFoodPhoto')?.addEventListener('click', () => {
  const video = document.querySelector('#foodCameraVideo');
  const canvas = document.createElement('canvas');
  if (!video.videoWidth || !video.videoHeight) {
    notifyApp('La cámara todavía no está lista. Inténtalo de nuevo.', 'error');
    return;
  }
  const scale = Math.min(1, 1920 / Math.max(video.videoWidth, video.videoHeight));
  canvas.width = Math.round(video.videoWidth * scale);
  canvas.height = Math.round(video.videoHeight * scale);
  canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
  const draftId = foodRequestId;
  canvas.toBlob(async (photo) => {
    if (draftId !== foodRequestId || !document.querySelector('#foodCameraDialog').open) return;
    closeFoodCamera();
    if (photo) await readFoodPhoto(new File([photo], 'etiqueta.jpg', { type: 'image/jpeg' }));
    else notifyApp('No se pudo capturar la foto.', 'error');
  }, 'image/jpeg', 0.8);
});
async function readFoodPhoto(photo) {
  if (!photo) return;
  if (photo.size > 10 * 1024 * 1024) {
    notifyApp('La foto supera el límite de 10 MB.', 'error');
    return;
  }
  if (!['image/jpeg', 'image/png', 'image/webp', 'image/tiff'].includes(photo.type)) {
    notifyApp('Elige una imagen JPEG, PNG, WebP o TIFF.', 'error');
    return;
  }
  if (!foodSessionReady || foodPending || foodPhotoPending) return;
  const button = document.querySelector('#takeFoodPhotoButton');
  const saveButton = document.querySelector('#saveFoodButton');
  const feedback = document.querySelector('#foodEntryFeedback');
  foodPhotoPending = true;
  const draftId = foodRequestId;
  const controller = new AbortController();
  foodPhotoController = controller;
  button.disabled = true;
  saveButton.disabled = true;
  feedback.textContent = 'Leyendo la etiqueta…';
  try {
    const response = await fetch('/api/food-ocr', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': photo.type },
      body: photo,
      signal: controller.signal,
    });
    if (response.status === 413) throw new Error('La foto es demasiado grande para leerla. Intenta con una imagen más pequeña.');
    const result = await response.json().catch(() => ({}));
    if (draftId !== foodRequestId) return;
    if (!response.ok) throw new Error(result.error || 'No se pudo leer la foto.');
    const recognizedText = typeof result.text === 'string' ? foodMacroLines(result.text) : '';
    if (!result.text?.trim()) throw new Error('No se reconoció texto en la etiqueta. Intenta con otra foto o introduce los valores manualmente.');
    resetFoodLabel();
    const reference = document.querySelector('#labelOcrText');
    reference.textContent = result.text;
    reference.hidden = false;
    const patterns = [/^(?:calories|calorías|energía|energy)\s*[: ]*\s*(\d+(?:[.,]\d+)?)\s*(?:kcal)?$/i,
      /^(?:proteínas?|proteins?)\s*[: ]*\s*(\d+(?:[.,]\d+)?)\s*g$/i,
      /^(?:carbohidratos?|carbohydrates?|total carbs?)\s*[: ]*\s*(\d+(?:[.,]\d+)?)\s*g$/i,
      /^(?:grasa(?:s totales?)?|total fat|fat)\s*[: ]*\s*(\d+(?:[.,]\d+)?)\s*g$/i];
    patterns.forEach((pattern, index) => {
      const matches = recognizedText.split('\n').map(line => line.match(pattern)).filter(Boolean);
      if (matches.length === 1) labelForm.elements[foodMacroKeys[index]].value = matches[0][1].replace(',', '.');
    });
    const basis = result.text.match(/(?:por|per)\s*100\s*g\b/i)
      ? { type: '100' }
      : result.text.match(/(?:tamaño|size)\s*(?:de\s*)?(?:la\s*)?porción\s*[:\-]?\s*(\d+(?:[.,]\d+)?)\s*g/i)
        || result.text.match(/(?:por|per)\s*(?:porción|serving)\s*(?:de\s*)?(\d+(?:[.,]\d+)?)\s*g/i)
        ? { type: 'portion', grams: (result.text.match(/(?:tamaño|size)\s*(?:de\s*)?(?:la\s*)?porción\s*[:\-]?\s*(\d+(?:[.,]\d+)?)\s*g/i)
          || result.text.match(/(?:por|per)\s*(?:porción|serving)\s*(?:de\s*)?(\d+(?:[.,]\d+)?)\s*g/i))[1].replace(',', '.') }
        : null;
    if (basis) {
      labelForm.elements.basis.value = basis.type;
      if (basis.grams) labelForm.elements.portion.value = basis.grams;
    }
    const productName = result.text.split(/\r?\n/).map(line => line.replace(/[|:]/g, ' ').trim())
      .find(line => line && !foodMacroLines(line) && !/(?:por|per)\s*100\s*g|(?:tamaño|size)\s*(?:de\s*)?(?:la\s*)?porción/i.test(line));
    if (productName) labelForm.elements.food.value = productName.slice(0, 150);
    document.querySelector('#foodLabelPanel').open = true;
    (basis ? labelForm.elements.grams : labelForm.elements.basis).focus();
    feedback.textContent = basis
      ? 'Revisa los datos reconocidos e indica cuántos gramos consumiste.'
      : 'Indica cuántos gramos consumiste y confirma la base de la etiqueta que no se pudo reconocer.';
    notifyApp(feedback.textContent, 'info');
  } catch (error) {
    if (error.name === 'AbortError') return;
    if (draftId !== foodRequestId) return;
    feedback.textContent = error.message || 'No se pudo leer la foto.';
    notifyApp(feedback.textContent, 'error');
  } finally {
    if (foodPhotoController === controller) {
      foodPhotoController = null;
      foodPhotoPending = false;
      button.disabled = false;
      saveButton.disabled = !foodSessionReady || foodPending;
    }
  }
}

function unlockFoodAudio() {
  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return Promise.resolve();
    foodAudioContext ||= new AudioContext();
    return foodAudioContext.resume().catch(() => {});
  } catch { return Promise.resolve(); }
}

function playFoodAddedSound() {
  try {
    if (foodAudioContext?.state !== 'running') return;
    const oscillator = foodAudioContext.createOscillator();
    const gain = foodAudioContext.createGain();
    const now = foodAudioContext.currentTime;
    oscillator.frequency.value = 880;
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.exponentialRampToValueAtTime(0.08, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    oscillator.connect(gain);
    gain.connect(foodAudioContext.destination);
    oscillator.start(now);
    oscillator.stop(now + 0.19);
  } catch {}
}

function appendFoodChatMessage(role, content) {
  document.querySelector('#foodChatThread').hidden = false;
  const chat = document.querySelector('#foodChatMessages');
  chat.hidden = false;
  const isError = role === 'assistant' && content.startsWith('[ERROR_REGISTRO] ');
  if (isError) { role = 'error'; content = content.slice('[ERROR_REGISTRO] '.length); }
  const bubble = document.createElement('div');
  bubble.className = 'food-chat-message';
  bubble.dataset.role = role;
  if (role === 'error') bubble.setAttribute('aria-live', 'assertive');
  const speaker = document.createElement('span');
  speaker.className = 'food-chat-speaker';
  speaker.textContent = role === 'user' ? 'Tú' : role === 'error' ? 'Error' : 'Asistente';
  const text = document.createElement('p');
  text.className = 'food-chat-text';
  text.textContent = content;
  bubble.append(speaker, text);
  chat.append(bubble);
  scrollChatToLatest(chat);
  return bubble;
}

function renderFoodChat(messages, previewItems = [], question = null) {
  foodPendingQuestion = question || '';
  const chat = document.querySelector('#foodChatMessages');
  chat.replaceChildren();
  const thread = document.querySelector('#foodChatThread');
  thread.hidden = !messages.length && document.querySelector('#foodLoading').hidden;
  const questionIndex = question ? messages.findLastIndex((message) => message.role === 'assistant' && message.content === question) : -1;
  for (const [index, message] of messages.entries()) {
    if (index === questionIndex) renderFoodPreview(previewItems);
    if (index === questionIndex) appendFoodQuestion(question);
    else appendFoodChatMessage(message.role, message.content);
  }
  if (questionIndex < 0) {
    renderFoodPreview(previewItems);
    if (question) appendFoodQuestion(question);
  }
  scrollChatToLatest(chat);
}

function foodQuestionChoices(question) {
  const match = question.match(/\nOpciones: ([^\n]+)$/);
  if (!match) return [];
  const options = match[1].split('|').map(value => value.trim());
  return options.length >= 2 && options.length <= 3 && options.every(value => value && value.length <= 80)
    ? options : [];
}

function appendFoodQuestion(question) {
  const options = foodQuestionChoices(question);
  const bubble = appendFoodChatMessage('assistant', options.length ? question.slice(0, question.lastIndexOf('\n')) : question);
  for (const option of options) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'button-muted food-quick-reply';
    button.textContent = option;
    button.addEventListener('click', () => {
      if (foodPending || !foodSessionReady) return;
      const input = document.querySelector('#foodDescription');
      input.value = [option, input.value.trim()].filter(Boolean).join('\n');
      void submitFoodMessage();
    });
    bubble.append(button);
  }
}

function setFoodPreviewEdits(edits) {
  foodPreviewEdits = edits;
  document.querySelector('#foodDescription').required = edits.length === 0;
}

function renderFoodPreview(items = []) {
  const chat = document.querySelector('#foodChatMessages');
  const previewItems = Array.isArray(items) ? items : [];
  setFoodPreviewEdits([]);
  if (!previewItems.length) return;
  const fields = [];
  const apply = document.createElement('button');
  apply.type = 'button';
  apply.className = 'button-muted';
  apply.disabled = true;
  apply.textContent = 'Aplicar cambios';
  const update = () => {
    const edits = [];
    for (const { item, name, quantity, originalQuantity, status, nutrition, originalStatus } of fields) {
      const changed = name.value.trim() !== item.name || quantity.value.trim() !== originalQuantity;
      if (nutrition.hidden !== changed) {
        nutrition.hidden = changed;
        status.textContent = changed ? 'Pendiente de recalcular' : originalStatus;
      }
      if (changed) edits.push({
        originalName: item.name, originalSourceText: item.sourceText || item.name, originalQuantityText: originalQuantity,
        name: name.value.trim(), quantityText: quantity.value.trim(),
      });
    }
    setFoodPreviewEdits(edits);
    apply.disabled = !foodPreviewEdits.length;
    apply.textContent = `Aplicar ${foodPreviewEdits.length} cambio${foodPreviewEdits.length === 1 ? '' : 's'}`;
  };
  apply.addEventListener('click', () => void submitFoodMessage());
  const preview = document.createElement('section');
  preview.className = 'food-chat-preview';
  preview.setAttribute('aria-label', 'Vista previa editable de alimentos');
  const heading = document.createElement('strong');
  heading.textContent = 'Vista previa';
  preview.append(heading);
  const hint = document.createElement('span');
  hint.textContent = 'Ajusta alimento o cantidad y luego envía la respuesta para recalcular.';
  preview.append(hint);
  for (const item of previewItems) {
    const row = document.createElement('div');
    row.className = 'food-preview-row';
    const name = document.createElement('input');
    name.value = item.name || '';
    name.setAttribute('aria-label', 'Alimento');
    const quantity = document.createElement('input');
    quantity.value = item.quantityText || (item.quantityGrams != null ? `${item.quantityGrams} g` : '');
    quantity.placeholder = 'Cantidad';
    quantity.setAttribute('aria-label', `Cantidad de ${item.name || 'alimento'}`);
    const status = document.createElement('span');
    status.textContent = item.macroStatus === 'estimado' ? 'Macros estimados' : 'Macros disponibles';
    const macros = item.macros || {};
    const nutrition = document.createElement('span');
    nutrition.textContent = Number.isFinite(macros.energyKcal)
      ? `${macros.energyKcal} kcal · P ${macros.proteinG ?? '—'} g · C ${macros.carbohydrateG ?? '—'} g · G ${macros.fatG ?? '—'} g`
      : '';
    fields.push({ item, name, quantity, originalQuantity: quantity.value.trim(), status, nutrition, originalStatus: status.textContent });
    name.addEventListener('input', update);
    quantity.addEventListener('input', update);
    row.append(name, quantity, status, nutrition);
    preview.append(row);
  }
  preview.append(apply);
  chat.append(preview);
  scrollChatToLatest(chat);
}

async function restoreFoodDraft(feedback) {
  const response = await fetch('/api/food-entries/pending', { credentials: 'same-origin' });
  if (!response.ok) {
    const error = await response.json().catch(() => null);
    throw new Error(error?.error || 'No se pudo recuperar el borrador de comida.');
  }
  const { draft } = await response.json();
  const description = document.querySelector('#foodDescription');
  const label = document.querySelector('#foodDescriptionLabel');
  const save = document.querySelector('#saveFoodButton');
  if (draft) {
    foodRequestId = draft.requestId;
    foodEntryDate = draft.fecha;
    foodTargetEntryId = draft.targetEntryId || null;
    renderFoodChat(draft.messages || [], draft.previewItems, draft.question);
    document.querySelector('#foodEntryDate').textContent = `Borrador del día ${draft.fecha}; todavía no está guardado como comida.`;
    label.textContent = draft.question ? 'Tu respuesta' : 'Alimentos consumidos';
    description.placeholder = draft.question ? 'Responde la pregunta del asistente…' : 'Describe o corrige los alimentos…';
    save.textContent = 'Enviar mensaje';
    feedback.textContent = draft.question ? '' : 'Este borrador sigue pendiente; aún no se muestra como comida guardada.';
  } else {
    foodRequestId = createFoodRequestId();
    foodEntryDate = '';
    foodTargetEntryId = null;
    renderFoodChat([]);
    document.querySelector('#foodEntryDate').textContent = `Se guardará para el día ${foodDate()}.`;
    label.textContent = 'Alimentos consumidos';
    description.placeholder = 'Ej.: 150 g de pollo, 100 g de arroz cocido y 1 manzana';
    save.textContent = 'Enviar mensaje';
    feedback.textContent = 'Describe los alimentos; te pediré cualquier aclaración antes de guardarlos.';
  }
  return draft;
}

document.querySelector('#registerFoodButton')?.addEventListener('click', (event) => openFoodComposer(event.currentTarget));
async function openFoodComposer(trigger, correction = null) {
  await calendarDayReady;
  foodTrigger = trigger;
  const keepComposer = foodSessionReady && (foodOpenCodeSessionActive || foodPreviewEdits.length || foodTargetEntryId ||
    document.querySelector('#foodDescription').value.trim() || document.querySelector('#foodChatMessages')?.querySelector('[data-role="user"]'));
  if (keepComposer || (foodSessionReady && document.querySelector('#foodLabelPanel')?.open) || foodPending || foodPhotoPending || foodSessionPreparing) {
    if (!foodDialog.open) foodDialog.showModal();
    if (correction) notifyApp('Continúa o descarta el borrador abierto antes de corregir otra comida.', 'info');
    return;
  }
  const feedback = document.querySelector('#foodEntryFeedback');
  const foodLoading = document.querySelector('#foodLoading');
  const foodChatThread = document.querySelector('#foodChatThread');
  const description = document.querySelector('#foodDescription');
  const saveButton = document.querySelector('#saveFoodButton');
  const generation = foodPending ? foodSessionGeneration : ++foodSessionGeneration;
  resetFoodLabel();
  if (!foodPending) {
    foodSessionReady = false;
    foodSessionPreparing = true;
    description.disabled = true;
    feedback.classList.remove('food-session-error');
  }
  foodLoading.hidden = false;
  void requestScreenWakeLock();
  document.querySelector('#foodLoadingText').textContent = foodPending ? 'Esperando respuesta…' : 'Cargando borrador…';
  saveButton.disabled = true;
  foodForm.hidden = false;
  feedback.textContent = foodPending ? 'Esperando respuesta…' : 'Revisando borradores…';
  foodDialog.showModal();
  if (foodPending) return;
  foodChatThread.hidden = false;
  try {
    const draft = await restoreFoodDraft(feedback);
    if (generation !== foodSessionGeneration) return;
    if (!draft) {
      foodEntryDate = correction?.fecha || foodDate();
      if (correction) {
        foodTargetEntryId = String(correction.id);
        document.querySelector('#foodEntryDate').textContent = `Corregir comida del ${correction.fecha}: ${correction.items.map((item) => [item.name, item.quantity].filter(Boolean).join(' · ')).join('; ') || correction.description}`;
        feedback.textContent = 'Indica el alimento y la corrección. Se actualizará esta misma comida.';
        description.placeholder = 'Ej.: Corrige las tortillas: fueron 2, no 3.';
      }
    } else if (correction) notifyApp('Hay un borrador pendiente. Continúalo o descártalo primero.', 'info');
    foodSessionReady = true;
    foodOpenCodeSessionActive = Boolean(draft);
    description.disabled = false;
    saveButton.disabled = false;
    description.focus();
  } catch (error) {
    if (generation !== foodSessionGeneration) return;
    foodSessionReady = false;
    description.disabled = true;
    saveButton.disabled = true;
    feedback.textContent = error instanceof Error ? error.message : 'No se pudo abrir la sesión de comidas';
    feedback.classList.add('food-session-error');
    notifyApp(feedback.textContent, 'error');
  } finally {
    if (generation === foodSessionGeneration) foodSessionPreparing = false;
    updateFoodButtonLabel();
    foodLoading.hidden = true;
    foodChatThread.hidden = !document.querySelector('#foodChatMessages').children.length;
    saveButton.disabled = !foodSessionReady;
  }
}
function closeFoodDialog() { updateFoodButtonLabel(); foodDialog.close(); }
function cancelFoodPhotoRead() {
  if (!foodPhotoController) return;
  const controller = foodPhotoController;
  foodPhotoController = null;
  foodPhotoPending = false;
  controller.abort();
}
async function discardFoodDraft() {
  const description = document.querySelector('#foodDescription');
  const saveButton = document.querySelector('#saveFoodButton');
  if (foodPending || foodSessionPreparing || !foodSessionReady) { notifyApp('Espera a que el borrador esté disponible para descartarlo.', 'info'); return; }
  if (!await confirmFlowExit('Se eliminarán este borrador y su conversación. La comida original se conserva. ¿Descartar?')) return;
  cancelFoodPhotoRead();
  const generation = ++foodSessionGeneration;
  foodSessionReady = false;
  foodSessionPreparing = true;
  description.disabled = saveButton.disabled = true;
  try {
    if (foodOpenCodeSessionActive || document.querySelector('#foodChatMessages')?.querySelector('[data-role="user"]')) {
      const response = await fetch('/api/food/session', {
        method: 'DELETE', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: foodRequestId }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || 'No se pudo eliminar la sesión de comida.');
    }
    foodRequestId = '';
    foodTargetEntryId = null;
    foodEntryDate = '';
    foodOpenCodeSessionActive = false;
    description.value = '';
    setFoodPreviewEdits([]);
    updateFoodButtonLabel();
    foodDialog.close();
    notifyApp('Borrador descartado.', 'success');
  } catch (error) {
    if (generation === foodSessionGeneration) {
      foodSessionReady = foodOpenCodeSessionActive = true;
      description.disabled = false;
      saveButton.disabled = false;
      notifyApp(error.message, 'error');
    }
  } finally { foodSessionPreparing = false; }
}
document.querySelector('#discardFoodButton')?.addEventListener('click', discardFoodDraft);
document.querySelector('#pauseFoodButton')?.addEventListener('click', closeFoodDialog);
document.querySelector('#closeFoodDialog')?.addEventListener('click', closeFoodDialog);
foodDialog?.addEventListener('cancel', (event) => { event.preventDefault(); void closeFoodDialog(); });
foodDialog?.addEventListener('click', (event) => { if (event.target === foodDialog) void closeFoodDialog(); });
window.addEventListener('popstate', () => {
  if (!analysisHistoryActive || !hasAnalysisDialogOpen()) return;
  analysisHistoryActive = false;
  if (foodDialog.open) void closeFoodDialog();
  else if (trainingDialog.open) void cancelTrainingDialog();
  else if (trainingPlanDialog.open) void cancelTrainingPlan();
});
foodDialog?.addEventListener('close', () => foodTrigger?.focus());
foodForm?.addEventListener('submit', (event) => {
  event.preventDefault();
  void submitFoodMessage();
});

async function submitFoodMessage(retry = null) {
  if (foodPending || foodPhotoPending || !foodSessionReady) return;
  await calendarDayReady;
  if (foodPending || !foodSessionReady) return;
  const feedback = document.querySelector('#foodEntryFeedback');
  const saveButton = document.querySelector('#saveFoodButton');
  const foodLoading = document.querySelector('#foodLoading');
  const registerFoodButton = document.querySelector('#registerFoodButton');
  const description = document.querySelector('#foodDescription');
  if (retry && (description.value.trim() || foodPreviewEdits.length)) {
    notifyApp('Hay cambios sin enviar. Envíalos o deshazlos antes de reintentar el mensaje anterior.', 'info');
    return;
  }
  if (!retry && foodPreviewEdits.some((edit) => !edit.name || !edit.quantityText)) {
    notifyApp('Completa el alimento y su cantidad antes de enviar los cambios.', 'error'); return;
  }
  const corrections = foodPreviewEdits.map((edit) =>
    `Corregir «${edit.originalName}» (${edit.originalQuantityText || 'sin cantidad'}) a «${edit.name}», ${edit.quantityText}.`);
  const draftText = retry?.draftText ?? description.value;
  const text = retry?.text || [draftText.trim(), ...corrections].filter(Boolean).join('\n');
  if (!text) return;
  if (text.length > 5000) { notifyApp('El mensaje con las correcciones supera los 5000 caracteres.', 'error'); return; }
  retry?.button.remove();
  const audioReady = unlockFoodAudio();
  const message = foodTargetEntryId && !foodOpenCodeSessionActive ? `Corrige esta comida: ${text}` : text;
  const body = retry?.body || { requestId: foodRequestId, fecha: foodDate(), descripcion: message, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, targetEntryId: foodTargetEntryId, previewEdits: foodPreviewEdits, suppressNotification: true };
  setFoodPreviewEdits([]);
  let draftRestored = false;
  let resultNotificationHandled = false;
  foodPending = true;
  foodForm.querySelectorAll('.food-quick-reply').forEach(button => button.remove());
  updateFoodButtonLabel();
  description.value = '';
  description.disabled = true;
  const pendingMessage = retry?.pendingMessage || appendFoodChatMessage('user', text);
  const progressMessage = appendFoodChatMessage('assistant', 'Conectando con el análisis…');
  const progressText = progressMessage.querySelector('.food-chat-text');
  let currentProgressLabel = 'Conectando con el análisis…';
  let currentProgressAt = Date.now();
  let seenProgressSteps = 0;
  const completedProgress = [];
  let progressFinalized = false;
  const finishFoodProgress = (label) => {
    if (progressFinalized) return;
    const now = Date.now();
    completedProgress.push(`✓ ${currentProgressLabel} (${((now - currentProgressAt) / 1000).toFixed(1)} s)`);
    if (label) completedProgress.push(`✓ ${label}`);
    progressText.textContent = completedProgress.join('\n');
    scrollChatToLatest(document.querySelector('#foodChatMessages'));
    progressFinalized = true;
  };
  let pollingProgress = true;
  let foodPollDelay = 1000;
  const foodProgressController = new AbortController();
  void (async () => {
    while (pollingProgress) {
      if (!document.hidden) try {
        const response = await fetch(`/api/food-entries/progress?requestId=${encodeURIComponent(body.requestId)}`, { credentials: 'same-origin', signal: foodProgressController.signal });
        if (response.status === 401) {
          pollingProgress = false;
          finishFoodProgress('Sesión vencida; inicia sesión de nuevo.');
          break;
        }
        const { progress } = response.ok ? await response.json() : {};
        const steps = Array.isArray(progress?.steps) ? progress.steps : progress?.label ? [progress.label] : [];
        const newSteps = steps.slice(seenProgressSteps);
        seenProgressSteps = Math.max(seenProgressSteps, steps.length);
        const changed = newSteps.length > 0;
        foodPollDelay = changed ? 1000 : Math.min(foodPollDelay * 2, 5000);
        if (pollingProgress && !progressFinalized && changed && progressText.isConnected) {
          for (const [index, label] of newSteps.entries()) {
            const now = Date.now();
            completedProgress.push(index === 0
              ? `✓ ${currentProgressLabel} (${((now - currentProgressAt) / 1000).toFixed(1)} s)`
              : `✓ ${currentProgressLabel}`);
            currentProgressLabel = label;
            currentProgressAt = now;
          }
          progressText.textContent = [...completedProgress, `• ${currentProgressLabel}`].join('\n');
          progressMessage.dataset.progressStage = currentProgressLabel;
          scrollChatToLatest(document.querySelector('#foodChatMessages'));
        }
      } catch { foodPollDelay = Math.min(foodPollDelay * 2, 5000); }
      if (pollingProgress) await new Promise((resolve) => setTimeout(resolve, foodPollDelay));
    }
  })();
  feedback.textContent = 'Enviando la descripción…';
  foodLoading.hidden = false;
  void requestScreenWakeLock();
  document.querySelector('#foodLoadingText').textContent = 'Analizando los alimentos…';
  const foodChatThread = document.querySelector('#foodChatThread');
  foodChatThread.hidden = false;
  scrollChatToLatest(document.querySelector('#foodChatMessages'));
  registerFoodButton.setAttribute('aria-busy', 'true');
  document.querySelector('#foodButtonLoading').hidden = false;
  saveButton.disabled = true;
  try {
    const response = await fetch('/api/food-entries', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    if (!response.ok) {
      resultNotificationHandled = true;
      await notifyResultIfHidden(foodDialog, 'comida', 'error', 'No se pudo completar el registro de comida', result.message || result.error || 'Revisa el registro e inténtalo de nuevo.', result.entryId || null);
      if (result.entryId && result.requestId) {
        foodRequestId = result.requestId;
        foodTargetEntryId = result.targetEntryId || foodTargetEntryId;
        const draft = await restoreFoodDraft(feedback);
        placeProgressAfterLatestUserMessage(document.querySelector('#foodChatMessages'), progressMessage);
        draftRestored = Boolean(draft?.messages?.some((message) => message.role === 'assistant' && message.content.startsWith('[ERROR_REGISTRO] ')));
      } else if (response.status < 500 && response.status !== 429) {
        pendingMessage.remove();
        description.value = draftText;
        setFoodPreviewEdits(body.previewEdits);
      }
      throw new Error(result.error || result.message || 'No se pudo guardar la comida.');
    }
    pendingMessage.remove();
    renderFoodChat(result.messages || [], result.state === 'requiere_aclaracion' ? result.previewItems : [],
      result.state === 'requiere_aclaracion' ? result.question : null);
    finishFoodProgress(result.state === 'requiere_aclaracion' ? 'Esperando aclaración.' : 'Registro completado.');
    placeProgressAfterLatestUserMessage(document.querySelector('#foodChatMessages'), progressMessage);
    if (result.state === 'requiere_aclaracion') {
      foodOpenCodeSessionActive = true;
      foodRequestId = result.requestId;
      foodEntryDate = foodDate();
      foodTargetEntryId = result.targetEntryId ?? null;
      document.querySelector('#foodDescriptionLabel').textContent = 'Tu respuesta';
      description.placeholder = 'Responde la pregunta…';
      saveButton.textContent = 'Enviar mensaje';
      feedback.textContent = '';
      resultNotificationHandled = true;
      await notifyResultIfHidden(foodDialog, 'comida', 'requiere_respuesta', 'Comida: falta una aclaración', result.question || result.message, result.entryId);
    } else if (result.state === 'cancelado') {
      const selectedDate = foodDate();
      if (dayInput?.value === selectedDate) await loadFoodEntries(selectedDate);
      foodSessionReady = foodOpenCodeSessionActive = false;
      foodDialog.close();
      foodRequestId = createFoodRequestId();
      foodEntryDate = '';
      foodTargetEntryId = null;
      notifyApp(result.message, 'info');
      resultNotificationHandled = true;
    } else {
      resultNotificationHandled = true;
      await notifyResultIfHidden(foodDialog, 'comida', 'guardado', 'Comida guardada', result.message || 'El registro de comida quedó guardado.', result.entryId);
      if (result.appended) { await audioReady; playFoodAddedSound(); }
      foodSessionReady = foodOpenCodeSessionActive = false;
      if (result.fecha && result.fecha !== dayInput?.value && foodDialog.open) {
        foodDialog.close();
        const url = new URL(window.location.href);
        url.searchParams.set('date', result.fecha);
        navigateWithNotice(result.message || 'Comida guardada en la fecha calendario anterior.', `${url.pathname}${url.search}${url.hash}`);
        return;
      }
      if (!result.fecha || result.fecha === dayInput?.value) {
        if (Array.isArray(result.records)) {
          foodEntriesLoadId += 1;
          renderFoodEntries(result.records);
          document.querySelector('#foodEntriesList')?.setAttribute('aria-busy', 'false');
        } else await loadFoodEntries(result.fecha || foodDate());
      }
      foodDialog.close();
      foodRequestId = createFoodRequestId();
      foodEntryDate = '';
      foodTargetEntryId = null;
      saveButton.textContent = 'Enviar mensaje';
      feedback.textContent = result.message || 'Comida guardada.';
      notifyApp(feedback.textContent, result.refreshRequired ? 'info' : 'success');
    }
  } catch (error) {
    finishFoodProgress('Análisis detenido; se conserva el borrador si llegó a guardarse.');
    if (!progressMessage.isConnected) placeProgressAfterLatestUserMessage(document.querySelector('#foodChatMessages'), progressMessage);
    if (pendingMessage.isConnected) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'button-muted food-chat-retry';
      button.textContent = 'Reintentar envío';
      button.addEventListener('click', () => void submitFoodMessage({ body, text, draftText, pendingMessage, button }));
      pendingMessage.append(button);
    }
    feedback.textContent = error.message || 'No se pudo guardar la comida.';
    if (!draftRestored) appendFoodChatMessage('error', feedback.textContent);
    notifyApp(feedback.textContent, 'error');
    if (!draftRestored && !resultNotificationHandled) await notifyResultIfHidden(foodDialog, 'comida', 'error', 'No se pudo completar el registro de comida', feedback.textContent, foodTargetEntryId);
  } finally {
    pollingProgress = false;
    foodProgressController.abort();
    if (!progressFinalized) finishFoodProgress('Solicitud finalizada.');
    if (!progressMessage.isConnected) placeProgressAfterLatestUserMessage(document.querySelector('#foodChatMessages'), progressMessage);
    foodPending = false;
    updateFoodButtonLabel();
    foodLoading.hidden = true;
    document.querySelector('#foodChatThread').hidden = !document.querySelector('#foodChatMessages').children.length;
    registerFoodButton.setAttribute('aria-busy', 'false');
    document.querySelector('#foodButtonLoading').hidden = true;
    description.disabled = false;
    saveButton.disabled = false;
  }
}

async function decideTerms(decision) {
  const message = document.querySelector('#termsError');
  message.textContent = '';
  try {
    const response = await fetch('/api/terms/decision', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision }),
    });
    if (!response.ok) throw new Error('No se pudo guardar la decisión. Intenta de nuevo.');
    navigateWithNotice('Decisión guardada.', decision === 'accepted' ? '/dashboard_nutricional.html' : '/login.html');
  } catch (error) {
    message.textContent = error.message || 'No se pudo guardar la decisión.';
    notifyApp(message.textContent, 'error');
  }
}

document.querySelector('#acceptTermsButton')?.addEventListener('click', () => decideTerms('accepted'));
document.querySelector('#rejectTermsButton')?.addEventListener('click', () => decideTerms('rejected'));

const deleteDialog = document.querySelector('#deleteAccountDialog');
document.querySelector('#deleteAccountButton')?.addEventListener('click', () => {
  document.querySelector('#deleteAccountPassword').value = '';
  deleteDialog?.showModal();
});
document.querySelector('#cancelDeleteAccount')?.addEventListener('click', () => deleteDialog?.close());
document.querySelector('#closeDeleteAccount')?.addEventListener('click', () => deleteDialog?.close());
document.querySelector('#deleteAccountForm')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const message = document.querySelector('#deleteAccountError');
  message.textContent = '';
  try {
    const response = await fetch('/api/auth/delete', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: document.querySelector('#deleteAccountPassword').value }),
    });
    if (!response.ok) {
      const result = await response.json();
      throw new Error(result.error || 'No se pudo eliminar la cuenta.');
    }
    navigateWithNotice('Cuenta eliminada.', '/login.html');
  } catch (error) {
    message.textContent = error.message || 'No se pudo eliminar la cuenta. Intenta de nuevo.';
    notifyApp(message.textContent, 'error');
  }
});

const dashboardTabs = document.querySelectorAll('[data-dashboard-tab]');
const dashboardViews = document.querySelectorAll('[data-dashboard-view]');
if (dashboardTabs.length) {
  const params = new URLSearchParams(window.location.search || '');
  const showView = (view, scroll = false) => {
    dashboardTabs.forEach((button) => button.setAttribute('aria-current', String(button.dataset.dashboardTab === view ? 'page' : 'false')));
    dashboardViews.forEach((section) => {
      section.hidden = section.dataset.dashboardView !== view;
      if (scroll && !section.hidden) section.scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
    const url = new URL(window.location.href);
    if (url.searchParams.has('view')) {
      url.searchParams.set('view', view);
      history.replaceState(history.state, '', url);
    }
  };
  const initialView = [...dashboardTabs].some((button) => button.dataset.dashboardTab === params.get('view')) ? params.get('view') : 'today';
  showView(initialView);
  dashboardTabs.forEach((button) => button.addEventListener('click', () => showView(button.dataset.dashboardTab, true)));
}

let progressLoadId = 0;
let plicometricProgressCache = null;
let plicometricProgressRequest = null;
let biometricOverviewRecords = [];

function renderBiometricOverview() {
  const container = document.querySelector('#progressBiometricOverview');
  const selector = document.querySelector('#progressBiometricMetric');
  if (!container || !selector) return;
  const fields = [
    ['weightKg', 'Peso', 'kg'], ['bmi', 'IMC', 'kg/m²'], ['bodyFatPct', 'Grasa corporal', '%'],
    ['musclePct', 'Músculo esquelético', '%'], ['restingMetabolismKcal', 'Metabolismo basal', 'kcal/día'],
    ['visceralFat', 'Grasa visceral', 'nivel'], ['bodyAge', 'Edad corporal', 'años'],
  ];
  const [key, label, unit] = fields.find(([field]) => field === selector.value) || fields[0];
  const format = new Intl.NumberFormat('es-MX', { maximumFractionDigits: 1 });
  const points = biometricOverviewRecords.filter(record => record[key] != null && record[key] !== '' && (key !== 'weightKg' || record.source !== 'mifflin'))
    .map(record => ({ date: String(record.measuredAt || '').slice(0, 10), value: Number(record[key]), source: record.source === 'bia' ? 'BIA' : record.source === 'mifflin' ? 'estimado Mifflin' : 'manual' }))
    .filter(point => /^\d{4}-\d{2}-\d{2}$/.test(point.date) && Number.isFinite(point.value))
    .sort((a, b) => a.date.localeCompare(b.date));
  container.replaceChildren();
  if (!points.length) {
    container.textContent = `Sin registros históricos de ${label.toLowerCase()}.`;
    return;
  }
  const chart = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  chart.setAttribute('viewBox', '0 0 640 240');
  chart.setAttribute('class', 'biometric-overview-chart');
  chart.setAttribute('role', 'img');
  chart.setAttribute('aria-label', `Evolución histórica de ${label}: ${points.length} registros entre ${points[0].date} y ${points.at(-1).date}, en ${unit}.`);
  const values = points.map(point => point.value);
  const low = Math.min(...values);
  const high = Math.max(...values);
  const padding = Math.max((high - low) * 0.15, Math.abs(high || low) * 0.02, 0.1);
  const min = low - padding;
  const max = high + padding;
  const left = 62, right = 620, top = 24, bottom = 184;
  const startTime = Date.parse(`${points[0].date}T00:00:00Z`);
  const endTime = Date.parse(`${points.at(-1).date}T00:00:00Z`);
  const x = point => left + (Date.parse(`${point.date}T00:00:00Z`) - startTime) / Math.max(endTime - startTime, 1) * (right - left);
  const y = value => bottom - (value - min) / (max - min) * (bottom - top);
  const line = (x1, y1, x2, y2, className = 'axis') => {
    const element = document.createElementNS(chart.namespaceURI, 'line');
    element.setAttribute('x1', x1); element.setAttribute('y1', y1);
    element.setAttribute('x2', x2); element.setAttribute('y2', y2);
    element.setAttribute('class', className);
    chart.append(element);
  };
  for (const fraction of [0, 0.5, 1]) {
    const value = min + (max - min) * fraction;
    const yy = y(value);
    line(left, yy, right, yy);
    const tick = document.createElementNS(chart.namespaceURI, 'text');
    tick.setAttribute('x', left - 8); tick.setAttribute('y', yy + 4);
    tick.setAttribute('text-anchor', 'end'); tick.textContent = format.format(value);
    chart.append(tick);
  }
  for (let index = 1; index < points.length; index++) line(x(points[index - 1]), y(points[index - 1].value), x(points[index]), y(points[index].value), 'trend');
  for (const point of points) {
    const circle = document.createElementNS(chart.namespaceURI, 'circle');
    circle.setAttribute('cx', x(point)); circle.setAttribute('cy', y(point.value)); circle.setAttribute('r', '5');
    circle.setAttribute('aria-label', `${point.date}: ${format.format(point.value)} ${unit}, ${point.source}`);
    chart.append(circle);
  }
  for (const point of [...new Map([points[0], points[Math.floor((points.length - 1) / 2)], points.at(-1)].map(point => [point.date, point])).values()]) {
    const tick = document.createElementNS(chart.namespaceURI, 'text');
    tick.setAttribute('x', x(point)); tick.setAttribute('y', bottom + 24);
    tick.setAttribute('text-anchor', 'middle'); tick.textContent = point.date.slice(5);
    chart.append(tick);
  }
  const caption = document.createElement('p');
  caption.className = 'biometric-overview-caption';
  caption.textContent = `${label} · ${points.length} registros · ${points[0].date}: ${format.format(points[0].value)} ${unit} → ${points.at(-1).date}: ${format.format(points.at(-1).value)} ${unit}. Cada punto conserva su procedencia (manual, BIA o estimación cuando aplica).`;
  container.append(chart, caption);
}

async function loadBiometricTrends(days, end) {
  const container = document.querySelector('#progressBiometricsCharts');
  const panel = container?.closest('.progress-biometrics');
  if (!container) return;
  const loadId = ++biometricTrendsLoadId;
  const revision = progressCacheRevision;
  const cacheKey = 'all';
  if (biometricTrendsRequest && biometricTrendsRequest.key !== cacheKey) {
    biometricTrendsRequest.controller.abort();
    biometricTrendsRequest = null;
  }
  panel?.setAttribute('aria-busy', 'true');
  try {
    const periodStart = new Date(`${end}T12:00:00Z`);
    periodStart.setUTCDate(periodStart.getUTCDate() - days + 1);
    const start = periodStart.toISOString().slice(0, 10);
    let records = biometricTrendsCache?.key === cacheKey && Date.now() - biometricTrendsCache.savedAt < 30000
      ? biometricTrendsCache.records : null;
    if (!records) {
      if (!biometricTrendsRequest) {
        const controller = new AbortController();
        const promise = fetch('/api/biometrics?all=1', { credentials: 'same-origin', signal: controller.signal })
          .then(async (response) => {
            if (!response.ok) throw new Error();
            const data = await response.json();
            if (!Array.isArray(data.records)) throw new Error();
            if (revision === progressCacheRevision && !controller.signal.aborted) biometricTrendsCache = { key: cacheKey, records: data.records, savedAt: Date.now() };
            return data.records;
          })
          .finally(() => { if (biometricTrendsRequest?.promise === promise) biometricTrendsRequest = null; });
        biometricTrendsRequest = { key: cacheKey, controller, promise };
      }
      records = await biometricTrendsRequest.promise;
    }
    if (loadId !== biometricTrendsLoadId || revision !== progressCacheRevision) return;
    biometricOverviewRecords = records;
    const selector = document.querySelector('#progressBiometricMetric');
    if (selector) selector.onchange = renderBiometricOverview;
    renderBiometricOverview();
    const periodRecords = records.filter((record) => {
      const date = String(record.measuredAt || '').slice(0, 10);
      return date >= start && date <= end;
    }).sort((a, b) => String(b.measuredAt).localeCompare(String(a.measuredAt)));
    const weights = periodRecords.filter(record => record.source !== 'mifflin' && record.weightKg != null);
    const fields = [
      ['Peso', 'weightKg', 'kg'], ['IMC', 'bmi', 'kg/m²'], ['Grasa corporal', 'bodyFatPct', '%'],
      ['Músculo esquelético', 'musclePct', '%'], ['Metabolismo basal', 'restingMetabolismKcal', 'kcal/día'],
      ['Grasa visceral', 'visceralFat', 'nivel'], ['Edad corporal', 'bodyAge', 'años'],
    ];
    const format = new Intl.NumberFormat('es-MX', { maximumFractionDigits: 1 });
    container.replaceChildren();
    for (const [label, key, unit] of fields) {
      const sourceRecords = (key === 'weightKg' ? weights.slice() : periodRecords.filter(record => record[key] != null).slice(0, 5)).reverse();
      const points = sourceRecords.map((record, index) => ({
        index, date: String(record.measuredAt || '').slice(0, 10), value: record[key] === '' ? null : Number(record[key]),
        source: record.source === 'mifflin' ? 'estimación Mifflin' : record.source === 'bia' ? 'BIA' : 'manual',
      })).filter((point) => Number.isFinite(point.value) && point.date);
      if (!points.length) continue;
      const card = document.createElement('article');
      card.className = 'biometric-trend-card';
      const title = document.createElement('h3');
      title.textContent = label;
      const chart = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      chart.setAttribute('viewBox', '0 0 320 112');
      chart.setAttribute('class', 'biometric-trend-chart');
      chart.setAttribute('role', 'img');
      chart.setAttribute('aria-label', `${label}, ${points.length} mediciones en el periodo; unidad ${unit}`);
      const values = points.map((point) => point.value);
      const min = Math.min(...values);
      const max = Math.max(...values);
    const x = (point) => 12 + (Date.parse(`${point.date}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / Math.max(Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`), 1) * 296;
      const y = (value) => 68 - (max === min ? 0 : (value - min) / (max - min) * 48);
      for (let index = 1; index < points.length; index++) {
        const line = document.createElementNS(chart.namespaceURI, 'line');
        line.setAttribute('x1', x(points[index - 1]));
        line.setAttribute('y1', y(points[index - 1].value));
        line.setAttribute('x2', x(points[index]));
        line.setAttribute('y2', y(points[index].value));
        chart.append(line);
      }
      if (key === 'weightKg' && points.length >= 3) {
        const averages = points.map((point, index) => index < 2 ? null : points.slice(index - 2, index + 1).reduce((sum, item) => sum + item.value, 0) / 3);
        for (let index = 2; index < points.length; index++) {
          const circle = document.createElementNS(chart.namespaceURI, 'circle');
          circle.setAttribute('cx', x(points[index]));
          circle.setAttribute('cy', y(averages[index]));
          circle.setAttribute('r', '3');
          circle.setAttribute('class', 'weight-moving-average');
          chart.append(circle);
        }
        for (let index = 3; index < points.length; index++) {
          const line = document.createElementNS(chart.namespaceURI, 'line');
          line.setAttribute('x1', x(points[index - 1]));
          line.setAttribute('y1', y(averages[index - 1]));
          line.setAttribute('x2', x(points[index]));
          line.setAttribute('y2', y(averages[index]));
          line.setAttribute('class', 'weight-moving-average');
          chart.append(line);
        }
      }
      for (const point of points) {
        const circle = document.createElementNS(chart.namespaceURI, 'circle');
        circle.setAttribute('cx', x(point));
        circle.setAttribute('cy', y(point.value));
        circle.setAttribute('r', '4');
        circle.setAttribute('aria-label', `${point.date}: ${format.format(point.value)} ${unit}, ${point.source}`);
        chart.append(circle);
        const date = document.createElementNS(chart.namespaceURI, 'text');
        date.setAttribute('x', x(point));
        date.setAttribute('y', '96');
        date.setAttribute('text-anchor', 'middle');
        date.textContent = point.date.slice(5);
        chart.append(date);
      }
      const details = document.createElement('p');
      details.className = 'biometric-trend-values';
      details.textContent = `${points.map((point) => `${point.date}: ${format.format(point.value)} ${unit} (${point.source})`).join(' · ')}${key === 'weightKg' && points.length >= 3 ? ' · Línea adicional: promedio móvil de 3 mediciones.' : ''}`;
      card.append(title, chart, details);
      container.append(card);
    }
    if (!container.childElementCount) container.textContent = 'Aún no hay mediciones biométricas disponibles.';
    document.querySelector('#progressBiometricsCaption').textContent = `La gráfica principal abarca ${biometricOverviewRecords.length} registros históricos. Las tarjetas muestran hasta 5 mediciones por métrica y ${weights.length} pesajes del ${start} al ${end}; usan fechas reales y no interpolan faltantes.`;
  } catch {
    if (loadId !== biometricTrendsLoadId || revision !== progressCacheRevision) return;
    container.textContent = 'No se pudieron cargar los registros biométricos.';
    const overview = document.querySelector('#progressBiometricOverview');
    if (overview) overview.textContent = 'No se pudo cargar la gráfica biométrica.';
    notifyApp('No se pudieron cargar las tendencias biométricas.', 'error');
  } finally {
    if (loadId === biometricTrendsLoadId) panel?.setAttribute('aria-busy', 'false');
  }
}

function weeklyReviewText(current, body, start, end) {
  const { evaluated, met } = current.weeklyProtein || { evaluated: 0, met: 0 };
  const protein = evaluated > 0
    ? `Alcanzaste la meta de proteína en ${met} de ${evaluated} días evaluables según las comidas guardadas (pueden incluir estimaciones).`
    : 'No hay días con proteína registrada completa y una meta vigente para comparar.';
  const weight = body.measurements > 1 && body.firstDate !== body.lastDate
    ? `${body.measurements} pesajes manuales o BIA: de ${body.firstKg} kg (${body.firstDate}) a ${body.lastKg} kg (${body.lastDate}).`
    : `${body.measurements} ${body.measurements === 1 ? 'pesaje' : 'pesajes'}; faltan pesajes en fechas distintas para comparar el peso.`;
  return `${start} al ${end}: registraste comidas en ${current.loggedDays} de 7 días. ${protein} Los días sin registro o sin meta no cuentan como incumplimientos. ${weight}`;
}

function renderWeeklyDays(days) {
  const container = document.querySelector('#weeklyReviewDays');
  if (!container) return;
  const labels = { met: 'Meta alcanzada', below: 'Bajo lo registrado', no_goal: 'Sin meta', incomplete: 'Macros incompletos', pending: 'Pendiente', none: 'Sin registro' };
  container.replaceChildren(...(days || []).map(day => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'weekly-review-day';
    button.dataset.state = day.state;
    button.setAttribute('aria-label', `${day.date}: ${labels[day.state]}${day.protein != null ? `, ${day.protein} g de proteína${day.goal != null ? ` de meta ${day.goal} g` : ''}` : ''}${day.estimated ? ', contiene macros estimados' : ''}. Abrir diario`);
    const weekday = document.createElement('strong');
    weekday.textContent = new Intl.DateTimeFormat('es-MX', { weekday: 'short', timeZone: 'UTC' }).format(new Date(`${day.date}T12:00:00Z`));
    const status = document.createElement('span');
    status.className = 'weekly-review-status';
    status.textContent = `${labels[day.state]}${day.estimated ? ' · estimado' : ''}`;
    if (day.protein != null && day.goal != null) {
      const protein = document.createElement('span');
      protein.className = 'weekly-review-protein';
      protein.textContent = `${formatWeeklyNumber(day.protein)} / ${formatWeeklyNumber(day.goal)} g`;
      button.append(weekday, protein, status);
    } else {
      button.append(weekday, status);
    }
    button.addEventListener('click', () => {
      const url = new URL(window.location.href);
      url.searchParams.set('date', day.date);
      url.searchParams.set('view', 'today');
      window.location.assign(url.href);
    });
    return button;
  }));
}
function formatWeeklyNumber(value) { return new Intl.NumberFormat('es-MX', { maximumFractionDigits: 1 }).format(value); }

async function loadPlicometricProgress(days, end, loadId) {
  const container = document.querySelector('#progressPlicometricsMetrics');
  const panel = container?.closest('.progress-plicometrics');
  if (!container) return;
  const startDate = new Date(`${end}T12:00:00Z`);
  startDate.setUTCDate(startDate.getUTCDate() - days + 1);
  const start = startDate.toISOString().slice(0, 10);
  const key = `${days}:${end}`;
  panel?.setAttribute('aria-busy', 'true');
  try {
    if (!plicometricProgressCache || plicometricProgressCache.key !== key || Date.now() - plicometricProgressCache.savedAt >= 30000) {
      if (!plicometricProgressRequest) {
        const promise = fetch('/api/plicometrics', { credentials: 'same-origin' })
          .then(async response => {
            if (!response.ok) throw new Error();
            const data = await response.json();
            if (!Array.isArray(data.records)) throw new Error();
            plicometricProgressCache = { records: data.records, key, savedAt: Date.now() };
            return data.records;
          }).finally(() => { if (plicometricProgressRequest === promise) plicometricProgressRequest = null; });
        plicometricProgressRequest = promise;
      }
      const records = await plicometricProgressRequest;
      plicometricProgressCache = { records, key, savedAt: Date.now() };
    }
    if (loadId !== progressLoadId) return;
    const labels = [['tricepsMm', 'Tríceps'], ['bicepsMm', 'Bíceps'], ['subescapularMm', 'Subescapular'], ['suprailiacoMm', 'Suprailíaco'], ['abdominalMm', 'Abdominal'], ['musloAnteriorMm', 'Muslo anterior'], ['pantorrillaMm', 'Pantorrilla']];
    const records = plicometricProgressCache.records.filter(record => record.fecha >= start && record.fecha <= end).sort((a, b) => a.fecha.localeCompare(b.fecha));
    const format = new Intl.NumberFormat('es-MX', { maximumFractionDigits: 2 });
    container.replaceChildren();
    let siteCount = 0;
    for (const [key, label] of labels) {
      const points = records.filter(record => record[key] != null && Number.isFinite(Number(record[key])));
      if (!points.length) continue;
      siteCount += 1;
      const first = points[0];
      const last = points.at(-1);
      const differentDates = first.fecha !== last.fecha;
      const item = document.createElement('article');
      item.className = 'progress-nutrition-metric';
      const title = document.createElement('h3');
      title.textContent = label;
      const value = document.createElement('strong');
      value.textContent = differentDates ? `${format.format(Number(last[key]) - Number(first[key]))} mm` : 'Una fecha';
      const detail = document.createElement('p');
      detail.textContent = `${points.length} medición${points.length === 1 ? '' : 'es'} · ${first.fecha}: ${format.format(first[key])} mm${differentDates ? ` → ${last.fecha}: ${format.format(last[key])} mm` : ''}`;
      item.append(title, value, detail);
      container.append(item);
    }
    if (!siteCount) container.textContent = `Sin pliegues registrados del ${start} al ${end}.`;
    document.querySelector('#progressPlicometricsCaption').textContent = `Hasta 100 registros recientes, del ${start} al ${end}; diferencia por sitio solo cuando hay fechas distintas. Los milímetros no se convierten en porcentaje de grasa.`;
  } catch {
    if (loadId === progressLoadId) container.textContent = 'No se pudieron cargar las mediciones de pliegues.';
  } finally {
    if (loadId === progressLoadId) panel?.setAttribute('aria-busy', 'false');
  }
}

async function loadProgressNutrition() {
  const loadId = ++progressLoadId;
  const metrics = document.querySelector('#progressNutritionMetrics');
  const summary = document.querySelector('#progressSummaryText');
  const nutritionChart = document.querySelector('#progressNutritionChart');
  const summaryChart = document.querySelector('#progressSummaryChart');
  const correlation = document.querySelector('#progressCorrelationMetrics');
  const activityMetrics = document.querySelector('#progressActivityMetrics');
  const activityChart = document.querySelector('#progressActivityChart');
  const quality = document.querySelector('#progressQualityMetrics');
  const nutritionPanel = metrics?.closest('.progress-nutrition');
  const summaryPanel = summary?.closest('.progress-period-summary');
  if (!metrics || !summary) return;
  const days = Number(document.querySelector('#rangeSelect')?.value || 30);
  const weekly = document.querySelector('#weeklyReview');
  const weeklyText = document.querySelector('#weeklyReviewText');
  const weeklyDays = document.querySelector('#weeklyReviewDays');
  if (weekly) weekly.hidden = days !== 7;
  if (weeklyText && days === 7) weeklyText.textContent = 'Cargando cierre semanal…';
  const end = document.querySelector('#daySelect')?.value || localDate();
  void loadPlicometricProgress(days, end, loadId);
  const shiftDate = (date, offset) => {
    const shifted = new Date(`${date}T12:00:00Z`);
    shifted.setUTCDate(shifted.getUTCDate() + offset);
    return shifted.toISOString().slice(0, 10);
  };
  const formatDate = (date) => new Intl.DateTimeFormat('es-MX', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(`${date}T12:00:00Z`));
    const currentStart = shiftDate(end, 1 - days);
  const previousEnd = shiftDate(currentStart, -1);
  const previousStart = shiftDate(previousEnd, 1 - days);
  const rangeCaption = document.querySelector('#progressRangeCaption');
    if (rangeCaption) rangeCaption.textContent = `Seleccionado: ${formatDate(currentStart)}–${formatDate(end)} (${days} días). Comparación anterior: ${formatDate(previousStart)}–${formatDate(previousEnd)} (${days} días).`;
  void loadBiometricTrends(days, end);
  const cacheKey = `${days}:${end}`;
  nutritionPanel.setAttribute('aria-busy', 'true');
  summaryPanel.setAttribute('aria-busy', 'true');
  try {
    let data = progressDataCache?.key === cacheKey && Date.now() - progressDataCache.savedAt < 30000 ? progressDataCache.data : null;
    if (!data) {
      let pending = progressRequests.get(cacheKey);
      if (!pending) {
        const revision = progressCacheRevision;
        const request = fetch(`/api/progress/nutrition?dias=${days}&hasta=${encodeURIComponent(end)}`, { credentials: 'same-origin' })
          .then(async (response) => { if (!response.ok) throw new Error(); return response.json(); })
          .then((result) => {
            if (revision === progressCacheRevision) progressDataCache = { key: cacheKey, data: result, savedAt: Date.now() };
            return result;
          })
          .finally(() => { if (progressRequests.get(cacheKey) === request) progressRequests.delete(cacheKey); });
        progressRequests.set(cacheKey, request);
        pending = request;
      }
      data = await pending;
    }
    if (loadId !== progressLoadId) return;
    const { nutrition, body, activity, plicometric } = data;
    if (rangeCaption && nutrition.goalChanges?.length) {
      const goals = nutrition.goalChanges.map(change => `${formatDate(change.date)}: proteína ${change.protein == null ? 'sin meta' : `${formatWeeklyNumber(change.protein)} g`}, energía ${change.kcal == null ? 'sin meta' : `${formatWeeklyNumber(change.kcal)} kcal`}`).join('; ');
      rangeCaption.textContent += ` Cambios de plan: ${goals}.`;
    }
    if (weeklyText && days === 7) {
      weeklyText.textContent = weeklyReviewText(nutrition.current, body.current, currentStart, end);
      renderWeeklyDays(nutrition.current.weeklyDays || []);
    } else if (weeklyDays) weeklyDays.replaceChildren();
    const format = new Intl.NumberFormat('es-MX', { maximumFractionDigits: 1 });
    const labels = [['Calorías', 'kcal', 'kcal', 'var(--kcal)'], ['Proteína', 'protein', 'g', 'var(--protein)'], ['Carbohidratos', 'carbs', 'g', 'var(--carbs)'], ['Grasas', 'fat', 'g', 'var(--fat)']];
    metrics.replaceChildren(...labels.map(([label, key, unit]) => {
      const item = document.createElement('article');
      item.className = 'progress-nutrition-metric';
      const title = document.createElement('h3');
      title.textContent = label;
      const value = document.createElement('strong');
      const amount = nutrition.current[key];
      value.textContent = amount == null ? '—' : `${format.format(amount)} ${unit}`;
      const goal = nutrition.goals?.[key];
      const detail = document.createElement('p');
      detail.textContent = !nutrition.goals
        ? 'Sin comparación: ningún plan estuvo vigente durante todo el periodo.'
        : goal == null ? 'El plan vigente durante todo el periodo no tiene una meta registrada para este indicador.'
          : `Meta: ${format.format(goal)} ${unit}; el mismo plan estuvo vigente todo el periodo.`;
      item.append(title, value, detail);
      return item;
    }));
    nutritionChart.replaceChildren();
    const chartTargets = labels.filter(([, key]) => nutrition.goals?.[key] > 0 && nutrition.current[key] != null);
    if (chartTargets.length) {
      const legend = document.createElement('p');
      legend.className = 'progress-chart-legend';
      legend.textContent = 'Promedio de ingesta registrada en días con macros completos, frente a la meta del mismo plan vigente todo el periodo; no confirma registro de todas las comidas del día.';
      nutritionChart.append(legend);
      for (const [label, key, unit, color] of chartTargets) {
        const goal = Number(nutrition.goals[key]);
        const amount = Number(nutrition.current[key]);
        const row = document.createElement('div');
        row.className = 'progress-chart-row';
        const caption = document.createElement('div');
        caption.className = 'progress-chart-row-label';
        caption.textContent = `${label}: ${format.format(amount)} / ${format.format(goal)} ${unit} (${format.format(amount / goal * 100)}%)`;
        const track = document.createElement('div');
        track.className = 'progress-chart-track';
        track.setAttribute('aria-hidden', 'true');
        const bar = document.createElement('span');
        bar.className = 'progress-chart-bar';
        bar.style.setProperty('--bar-color', color);
        bar.style.setProperty('--bar-width', `${Math.min(100, amount / goal / 1.5 * 100)}%`);
        const target = document.createElement('span');
        target.className = 'progress-chart-target';
        track.append(bar, target);
        row.append(caption, track);
        nutritionChart.append(row);
      }
    } else {
      nutritionChart.textContent = !nutrition.goals
        ? 'No se compara con una meta porque ningún plan estuvo vigente durante todo el periodo.'
        : 'No hay metas numéricas para comparar en el plan que cubrió todo el periodo.';
    }
    document.querySelector('#progressNutritionCaption').textContent = `Promedio de ingesta registrada en ${nutrition.current.completeDays} de ${days} días con macros completos. Esto no confirma que se hayan registrado todas las comidas; incluye macros estimados y no cuenta días sin datos como cero.`;
    const adherence = document.querySelector('#progressAdherence');
    if (adherence) adherence.textContent = !nutrition.goals || nutrition.goals.kcal <= 0 || nutrition.current.kcal == null
      ? `Adherencia calórica no disponible; cobertura: ${nutrition.current.completeDays} días completos de ${days}.`
      : `La ingesta calórica registrada promedia ${format.format(nutrition.current.kcal / nutrition.goals.kcal * 100)}% de la meta, en ${nutrition.current.completeDays} de ${days} días con macros completos; no confirma registro total del día ni representa días individuales dentro del objetivo.`;
    const current = nutrition.current;
    const previous = nutrition.previous;
    summaryChart.replaceChildren();
    const metric = (label, value, detail = '') => {
      const item = document.createElement('article');
      item.className = 'progress-nutrition-metric';
      const title = document.createElement('h3');
      title.textContent = label;
      const reading = document.createElement('strong');
      reading.textContent = value;
      item.append(title, reading);
      if (detail) {
        const note = document.createElement('p');
        note.textContent = detail;
        item.append(note);
      }
      return item;
    };
    const weightDelta = (period) => period.measurements > 1 && period.firstDate !== period.lastDate && period.firstKg != null && period.lastKg != null
      ? Number(period.lastKg) - Number(period.firstKg) : null;
    const weightCoverage = (period) => !period.measurements ? 'Sin mediciones' : `${period.measurements} medición${period.measurements === 1 ? '' : 'es'}${period.firstDate ? `; primera ${period.firstDate}${period.firstKg == null ? '' : `: ${format.format(Number(period.firstKg))} kg`}` : ''}${period.lastDate && period.lastDate !== period.firstDate ? `; última ${period.lastDate}${period.lastKg == null ? '' : `: ${format.format(Number(period.lastKg))} kg`}` : ''}`;
    const currentWeightDelta = weightDelta(body.current);
    const previousWeightDelta = weightDelta(body.previous);
    const signedKg = (value) => `${value > 0 ? '+' : ''}${format.format(value)} kg`;
    const nutritionComparable = current.completeDays >= Math.ceil(days / 2) && previous.completeDays >= Math.ceil(days / 2)
      && Math.abs(current.completeDays - previous.completeDays) <= 2;
    correlation.replaceChildren(
      metric('Ingesta promedio registrada', current.kcal == null ? 'Sin datos suficientes' : `${format.format(current.kcal)} kcal/día`, `${current.completeDays}/${days} días con macros completos; anterior: ${previous.kcal == null ? 'sin promedio' : `${format.format(previous.kcal)} kcal/día, ${previous.completeDays}/${days} días`}${nutritionComparable ? '' : '. Cobertura insuficiente o desigual: no se concluye una tendencia entre periodos.'}`),
      metric('Cambio entre mediciones de peso', currentWeightDelta == null ? body.current.measurements ? 'Sin cambio calculable entre fechas distintas' : 'Sin mediciones' : signedKg(currentWeightDelta), `${weightCoverage(body.current)}. Anterior: ${weightCoverage(body.previous)}.`),
    );
    const activityRows = [
      ['Promedio de pasos/día', activity.current.avgSteps, activity.previous.avgSteps, 'pasos'],
      ['Sesiones', activity.current.trainingSessions, activity.previous.trainingSessions, 'sesiones'],
      ['Duración manual', activity.current.manualMinutes, activity.previous.manualMinutes, 'min'],
      ['Duración del dispositivo', activity.current.deviceMinutes, activity.previous.deviceMinutes, 'min'],
      ['Energía manual estimada', activity.current.manualKcal, activity.previous.manualKcal, 'kcal'],
      ['Energía reportada por dispositivo', activity.current.deviceKcal, activity.previous.deviceKcal, 'kcal'],
    ];
    activityMetrics.replaceChildren(...activityRows.map(([label, amount, prior, unit], index) => metric(label, amount == null ? 'Sin registros' : `${format.format(amount)} ${unit}`, index === 0
      ? `${activity.current.stepDays} de ${days} días con lectura; anterior: ${activity.previous.stepDays} de ${days} días. Promedio solo sobre días con datos.`
       : `Periodo anterior: ${prior == null ? 'sin registros' : `${format.format(prior)} ${unit}`}`)));
    const consistency = document.querySelector('#progressTrainingConsistency');
    if (consistency) {
      consistency.replaceChildren(metric(
        'Frecuencia media de entrenamiento',
        `${format.format(activity.current.trainingSessions / (days / 7))} sesiones/semana`,
        `${activity.current.trainingSessions} sesiones registradas en ${days} días; manuales: ${activity.current.manualSessions}, dispositivo: ${activity.current.deviceSessions}. El promedio no implica que haya entrenado cada semana.`,
      ));
    }
    activityChart.replaceChildren();
    const chartLegend = document.createElement('p');
    chartLegend.className = 'progress-chart-legend';
    chartLegend.textContent = 'Barras comparadas dentro de cada indicador; sin extrapolar días sin datos.';
    activityChart.append(chartLegend);
    for (const [label, amount, prior, unit] of activityRows) {
      if (amount == null && prior == null) continue;
      const max = Math.max(Number(amount) || 0, Number(prior) || 0, 1);
      for (const [periodLabel, value, previousPeriod] of [['Actual', amount, false], ['Anterior', prior, true]]) {
        if (value == null) continue;
        const row = document.createElement('div');
        row.className = 'progress-chart-row';
        const caption = document.createElement('div');
        caption.className = 'progress-chart-row-label';
        caption.textContent = `${label} · ${periodLabel}: ${format.format(value)} ${unit}`;
        const track = document.createElement('div');
        track.className = 'progress-chart-track';
        track.setAttribute('aria-hidden', 'true');
        const bar = document.createElement('span');
        bar.className = `progress-chart-bar${previousPeriod ? ' is-previous' : ''}`;
        bar.style.setProperty('--bar-width', `${Number(value) / max * 100}%`);
        track.append(bar);
        row.append(caption, track);
        activityChart.append(row);
      }
    }
    const sources = nutrition.quality.macroSources;
    const otherSources = Math.max(0, sources.items - sources.usda - sources.openfoodfacts - sources.declared - sources.web - sources.websearch - sources.opencode);
    quality.replaceChildren(
      metric('Días con comidas registradas', `${current.loggedDays} / ${days}`, `Con macros completos registrados: ${current.completeDays} · incompletos: ${current.incompleteDays}. No confirma que se hayan registrado todas las comidas del día.`),
      metric('Días sin comida completada', String(Math.max(0, days - current.loggedDays)), 'No equivalen a consumo cero; los registros pendientes se muestran por separado.'),
      metric('Alimentos por origen de macros', `${sources.items} alimentos`, `USDA ${sources.usda} · Open Food Facts ${sources.openfoodfacts} · usuario ${sources.declared} · websearch no verificado ${sources.websearch} · webfetch heredado ${sources.web} · OpenCode ${sources.opencode} · otros/sin origen ${otherSources}. Marcados estimados: ${sources.estimated} (pueden solaparse con el origen).`),
      metric('Mediciones de peso', String(body.current.measurements), `Periodo anterior: ${body.previous.measurements}`),
      metric('Registros de plicómetro', String(plicometric.current), `Periodo anterior: ${plicometric.previous}`),
      metric('Días con pasos', `${activity.current.stepDays} / ${days}`, `Periodo anterior: ${activity.previous.stepDays} días`),
      metric('Registros pendientes', String(nutrition.quality.currentPending), 'Comidas que aún no están completadas; se excluyen de promedios de consumo.'),
      metric('Sesiones registradas', String(activity.current.trainingSessions), `Manual: ${activity.current.manualSessions} · dispositivo: ${activity.current.deviceSessions}`),
    );
    const notes = [];
    if (current.kcal != null && previous.kcal != null && nutritionComparable) {
      const delta = current.kcal - previous.kcal;
      const pct = previous.kcal ? Math.round(delta / previous.kcal * 100) : null;
      const direction = delta > 0 ? 'subió' : delta < 0 ? 'bajó' : 'se mantuvo';
      notes.push(`Ingesta promedio ${direction} ${format.format(Math.abs(delta))} kcal/día${pct == null ? '' : ` (${pct > 0 ? '+' : ''}${pct}%)`}`);
      for (const [label, key] of nutritionComparable ? [['proteína', 'protein'], ['carbohidratos', 'carbs'], ['grasas', 'fat']] : []) {
        if (current[key] != null && previous[key] != null) {
          const change = current[key] - previous[key];
          notes.push(change === 0 ? `${label} se mantuvo` : `${label} ${change > 0 ? '+' : ''}${format.format(change)} g/día`);
        }
      }
    } else notes.push(`Ingesta registrada: ${current.kcal == null ? 'sin promedio actual' : `${format.format(current.kcal)} kcal/día en ${current.completeDays}/${days} días`} frente a ${previous.kcal == null ? 'sin promedio anterior' : `${format.format(previous.kcal)} kcal/día en ${previous.completeDays}/${days} días`}; ${nutritionComparable ? 'comparación disponible' : 'cobertura insuficiente o desigual, sin conclusión de tendencia'}`);
    if (currentWeightDelta != null) notes.push(`peso actual ${signedKg(currentWeightDelta)}`);
    else notes.push('faltan pesajes en fechas distintas para calcular la tendencia actual');
    if (previousWeightDelta != null) notes.push(`peso en periodo anterior ${signedKg(previousWeightDelta)}`);
    if (activity.current.avgSteps != null && activity.previous.avgSteps != null) {
      const stepDelta = activity.current.avgSteps - activity.previous.avgSteps;
      notes.push(stepDelta === 0 ? 'pasos promedio se mantuvieron' : `pasos promedio ${stepDelta > 0 ? '+' : ''}${format.format(stepDelta)}/día`);
    } else notes.push('pasos insuficientes para comparar');
    if (activity.current.trainingSessions != null && activity.previous.trainingSessions != null) notes.push(activity.current.trainingSessions === activity.previous.trainingSessions ? `sesiones se mantuvieron en ${activity.current.trainingSessions}` : `sesiones ${activity.current.trainingSessions} actuales frente a ${activity.previous.trainingSessions} anteriores`);
    notes.push(`${current.completeDays}/${days} días con macros completos registrados (${current.incompleteDays} incompletos, ${nutrition.quality.currentPending} registros pendientes y ${Math.max(0, days - current.loggedDays)} días sin comidas completadas; no confirma registro total del día)`);
    summary.textContent = `${notes.join('. ')}. Son asociaciones descriptivas, no evidencia de causalidad ni predicción de composición corporal.`;
    if (current.kcal != null && previous.kcal != null) {
      const max = Math.max(current.kcal, previous.kcal, 1);
      for (const [label, amount] of [['Periodo actual', current.kcal], ['Periodo anterior', previous.kcal]]) {
        const row = document.createElement('div');
        row.className = 'progress-chart-row';
        const caption = document.createElement('div');
        caption.className = 'progress-chart-row-label';
        caption.textContent = `${label}: ${format.format(amount)} kcal/día`;
        const track = document.createElement('div');
        track.className = 'progress-chart-track';
        track.setAttribute('aria-hidden', 'true');
        const bar = document.createElement('span');
        bar.className = `progress-chart-bar${label === 'Periodo anterior' ? ' is-previous' : ''}`;
        bar.style.setProperty('--bar-width', `${amount / max * 100}%`);
        track.append(bar);
        row.append(caption, track);
        summaryChart.append(row);
      }
    }
  } catch {
    if (loadId !== progressLoadId) return;
    metrics.textContent = 'No se pudieron cargar los datos nutricionales.';
    summary.textContent = 'No se pudo calcular el resumen del periodo.';
    if (weeklyText && days === 7) weeklyText.textContent = 'No se pudo cargar el cierre semanal.';
    correlation.textContent = activityMetrics.textContent = quality.textContent = 'No se pudieron cargar estos datos.';
    nutritionChart.replaceChildren();
    summaryChart.replaceChildren();
    activityChart.replaceChildren();
    notifyApp('No se pudo cargar el resumen nutricional.', 'error');
  } finally {
    if (loadId === progressLoadId) {
      nutritionPanel.setAttribute('aria-busy', 'false');
      summaryPanel.setAttribute('aria-busy', 'false');
    }
  }
}

document.querySelector('#rangeSelect')?.addEventListener('change', loadProgressNutrition);
dashboardTabs.forEach((button) => button.addEventListener('click', () => {
  if (button.dataset.dashboardTab === 'progress') loadProgressNutrition();
}));
const dayInput = document.querySelector('#daySelect');
let calendarDayReady = Promise.resolve();
if (dayInput) {
  const params = new URLSearchParams(window.location.search || '');
  const validDate = (value) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  };
  const todayInTimezone = (timezone) => new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date()).reduce((parts, { type, value }) => (parts[type] = value, parts), {});
  const requestedDate = validDate(params.get('date') || '') ? params.get('date') : '';
  dayInput.value = requestedDate;
  let initialDate = requestedDate;
  let displayedDate = requestedDate;
  if (!requestedDate) calendarDayReady = fetch('/api/onboarding/preferences', { credentials: 'same-origin' }).then(async (response) => {
    if (!response.ok) throw new Error();
    const { preferences } = await response.json();
    const now = todayInTimezone(preferences?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone);
    const today = `${now.year}-${now.month}-${now.day}`;
    return today;
  }).catch(localDate).then((today) => {
    initialDate = today;
    if (!displayedDate) dayInput.value = displayedDate = today;
  });
  const changeDay = (date) => {
    displayedDate = dayInput.value = date;
    if (!foodSessionReady && !foodPending && !foodSessionPreparing) {
      foodEntryDate = '';
      foodTargetEntryId = null;
    }
    currentFoodEntries = null;
    for (const id of ['mealCount', 'dailyStepsCount', 'dailyStepsEnergy', 'foodEntriesList', 'trainingEntriesList']) {
      const element = document.querySelector(`#${id}`);
      if (element) element.textContent = '—';
    }
    void loadFoodEntries(date);
    void loadTrainingEntries(date);
    void loadDailySteps(date);
    if (document.querySelector('[data-dashboard-tab="progress"]')?.getAttribute('aria-current') === 'page') loadProgressNutrition();
  };
  const hasDailySession = () => trainingSessionUiInitialized || trainingPending || garminInclusionPending || chefSessionActive;
  const navigateDate = (offset = 0) => {
    if (offset) {
      if (!validDate(dayInput.value)) return;
      const date = new Date(`${dayInput.value}T12:00:00`);
      date.setDate(date.getDate() + offset);
      dayInput.value = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    }
    if (!validDate(dayInput.value)) { dayInput.value = displayedDate; return; }
    if (dayInput.value === displayedDate) return;
    const url = new URL(window.location.href);
    url.searchParams.set('date', dayInput.value);
    if (hasDailySession()) { window.location.assign(url.href); return; }
    window.history.pushState(null, '', url);
    changeDay(dayInput.value);
  };
  window.addEventListener('popstate', () => {
    const date = new URL(window.location.href).searchParams.get('date') || initialDate;
    if (date === displayedDate) return;
    if (!validDate(date) || hasDailySession()) { window.location.reload(); return; }
    changeDay(date);
  });
  dayInput.addEventListener('change', () => navigateDate());
  document.querySelector('#previousDayButton')?.addEventListener('click', () => navigateDate(-1));
  document.querySelector('#nextDayButton')?.addEventListener('click', () => navigateDate(1));
}

let currentFoodEntries = null;
let trainingManualNetCaloriesKcal = null;
let trainingManualSupplementCaloriesKcal = null;
let trainingGarminReportedCaloriesKcal = null;
let trainingStepEnergyKcal = null;
let trainingGarminActiveCaloriesKcal = null;
let trainingGarminActiveUnavailable = false;
let trainingStepEnergyUnavailable = false;
let trainingAdjustmentCaloriesKcal = null;
let trainingGarminEnabled = false;
let trainingDaySelected = null;
let trainingDayStatus = 'loading';
let trainingEntriesLoadId = 0;
let unresolvedTrainingDuplicates = 0;
let uncalculableManualTrainingRecords = 0;
let uncalculableDeviceTrainingRecords = 0;
let validManualTrainingRecords = 0;
let validDeviceTrainingRecords = 0;
let restingCaloriesKcal = null;
let restingCaloriesSource = null;

function renderTrainingEnergySummary(consumedCaloriesKcal) {
  const values = document.querySelector('#trainingEnergySummaryValues');
  if (!values) return;
  const totalExpense = restingCaloriesKcal == null || trainingAdjustmentCaloriesKcal == null ? null : restingCaloriesKcal + trainingAdjustmentCaloriesKcal;
  const balance = consumedCaloriesKcal == null || totalExpense == null ? null : consumedCaloriesKcal - totalExpense;
  const balanceLabel = balance == null ? 'Balance parcial' : balance < 0 ? 'Déficit parcial estimado' : balance > 0 ? 'Superávit parcial estimado' : 'Equilibrio parcial';
  const rows = [
    { label: 'Consumo registrado', amount: consumedCaloriesKcal },
    { term: 'tmb', amount: restingCaloriesKcal, source: restingCaloriesSource },
    ...(trainingGarminActiveCaloriesKcal == null ? [{ label: `Ejercicio manual neto estimado (${validManualTrainingRecords} sesiones)`, amount: trainingManualNetCaloriesKcal }] : []),
    ...(trainingStepEnergyKcal != null ? [{ label: 'Pasos: gasto estimado', amount: trainingStepEnergyKcal }] : []),
    ...(trainingStepEnergyUnavailable ? [{ label: 'Gasto de pasos: no disponible por falta de peso o estatura', amount: null }] : []),
    ...(trainingGarminActiveCaloriesKcal != null ? [{ label: 'Garmin: activeKilocalories (pasos y actividad)', amount: trainingGarminActiveCaloriesKcal }] : []),
    ...(trainingGarminActiveUnavailable ? [{ label: 'Falta sincronizar activeKilocalories Garmin para completar el gasto diario', amount: null }] : []),
    ...(trainingGarminActiveCaloriesKcal != null && trainingManualSupplementCaloriesKcal > 0 ? [{ label: 'Sesiones manuales confirmadas fuera de Garmin', amount: trainingManualSupplementCaloriesKcal }] : []),
    ...(trainingGarminActiveCaloriesKcal == null && trainingGarminEnabled ? [{ label: `Garmin por sesión (fallback, ${validDeviceTrainingRecords} sesiones)`, amount: trainingGarminReportedCaloriesKcal }] : []),
    { label: 'Ajuste de actividad aplicado al balance', amount: trainingAdjustmentCaloriesKcal },
    { label: 'Gasto parcial total', amount: totalExpense },
    { label: balanceLabel, amount: balance, isBalance: true },
  ];
  const format = new Intl.NumberFormat('es-MX', { maximumFractionDigits: 1 });
  values.replaceChildren(...rows.map((rowData) => {
    const item = document.createElement('div');
    item.className = 'training-energy-metric';
    const label = document.createElement('span');
    if (rowData.term === 'tmb') {
      label.append(createTermHelp('TMB', tmbExplanation));
      appendPlainText(label, ` (reposo${rowData.source === 'mifflin' ? ' · ' : rowData.source === 'bia' ? ' · BIA' : ''}`);
      if (rowData.source === 'mifflin') label.append(createTermHelp('Mifflin', mifflinExplanation));
      appendPlainText(label, ')');
    } else label.textContent = rowData.label;
    const value = document.createElement('strong');
    const amount = rowData.amount;
    value.textContent = amount == null ? '—' : `${format.format(rowData.isBalance && (balance < 0) ? Math.abs(amount) : amount)} kcal`;
    item.append(label, value);
    if (rowData.isBalance) item.dataset.kind = 'balance';
    return item;
  }));
  const warning = document.querySelector('#trainingEnergySummaryWarning');
  const notices = [
    unresolvedTrainingDuplicates ? `${unresolvedTrainingDuplicates} sesiones Garmin/manual ambiguas no se contabilizaron; revisa los registros` : '',
    uncalculableManualTrainingRecords ? `${uncalculableManualTrainingRecords} sesiones manuales fuera de rango o sin kcal calculables` : '',
    uncalculableDeviceTrainingRecords ? `${uncalculableDeviceTrainingRecords} sesiones del dispositivo con kcal no válidas` : '',
  ].filter(Boolean);
  warning.textContent = notices.join(' · ');
  warning.hidden = notices.length === 0;
}

function renderMacroCards(records) {
  const cards = document.querySelector('#macroCards');
  if (!cards) return;
  if (!records || trainingDayStatus === 'loading') {
    cards.textContent = 'Resumen diario no disponible todavía.';
    document.querySelector('#trainingEnergySummaryValues').textContent = '—';
    document.querySelector('#trainingEnergySummaryWarning').hidden = true;
    return;
  }
  const items = records.filter((record) => record.state === 'completado').flatMap((record) => record.items || []);
  const energyUnavailable = items.some((item) => item.basis !== 'per_portion' || item.energyKcal == null || !Number.isFinite(Number(item.energyKcal)));
  const consumedCaloriesKcal = items.length ? energyUnavailable ? null : items.reduce((sum, item) => sum + Number(item.energyKcal), 0) : 0;
  const metrics = [
    ['Proteína', 'proteinG', 'g', 'protein'],
    ['Carbohidratos', 'carbohydrateG', 'g', 'carbs'],
    ['Grasas', 'fatG', 'g', 'fat'],
    ['Calorías', 'energyKcal', 'kcal', 'kcal'],
  ];
  const format = new Intl.NumberFormat('es-MX', { maximumFractionDigits: 1 });
  cards.replaceChildren(...metrics.map(([label, key, unit, style]) => {
    const card = document.createElement('article');
    card.className = `panel macro-card macro-${style}`;
    const title = document.createElement('h3');
    title.className = 'macro-label';
    title.textContent = label;
    const reading = document.createElement('p');
    reading.className = 'macro-reading';
    const value = document.createElement('strong');
    value.className = 'macro-value';
    const unavailable = items.some((item) => item.basis !== 'per_portion' || item[key] == null || !Number.isFinite(Number(item[key])));
    const consumedValue = items.length ? unavailable ? null : items.reduce((sum, item) => sum + Number(item[key]), 0) : 0;
    value.textContent = consumedValue == null ? '—' : format.format(consumedValue);
    const measure = document.createElement('span');
    measure.className = 'macro-unit';
    measure.textContent = unit;
    const detail = document.createElement('span');
    detail.className = 'macro-detail';
    detail.textContent = items.some((item) => item.macroStatus === 'estimado') ? 'Incluye estimaciones' : 'Consumo registrado';
    const planMacroKey = { proteinG: 'proteinas_g', carbohydrateG: 'carbohidratos_g', fatG: 'grasas_g', energyKcal: 'calorias_kcal' }[key];
    const baseTarget = trainingPlanTargets?.[planMacroKey];
    const exerciseAware = trainingDaySelected === true && (key === 'energyKcal' || key === 'carbohydrateG');
    const exerciseExtra = key === 'carbohydrateG' && trainingAdjustmentCaloriesKcal != null ? trainingAdjustmentCaloriesKcal / 4 : trainingAdjustmentCaloriesKcal;
    const targetValue = baseTarget == null || exerciseAware && exerciseExtra == null ? null : Number(baseTarget) + (exerciseAware ? exerciseExtra : 0);
    const planTarget = document.createElement('p');
    planTarget.className = 'macro-target';
    if (baseTarget == null) {
      planTarget.textContent = 'Meta diaria del plan: —';
    } else if (trainingDayStatus === 'loading') {
      planTarget.dataset.status = 'incomplete';
      planTarget.textContent = 'Cargando entrenamientos y calculando meta…';
    } else if (trainingDayStatus === 'error') {
      planTarget.dataset.status = 'incomplete';
      planTarget.textContent = 'Meta ajustada no disponible: no se pudieron cargar los entrenamientos.';
    } else if (trainingDaySelected === null) {
      planTarget.dataset.status = 'incomplete';
      planTarget.textContent = 'Meta del plan no disponible: no se pudo determinar la actividad del día.';
    } else if (exerciseAware && exerciseExtra == null) {
      planTarget.dataset.status = 'incomplete';
      planTarget.textContent = `Meta base ${format.format(Number(baseTarget))} ${unit} · ajuste por ejercicio no disponible`;
    } else if (consumedValue == null) {
      planTarget.dataset.status = 'incomplete';
      planTarget.textContent = `${exerciseAware ? 'Meta ajustada' : 'Meta del plan'} ${format.format(targetValue)} ${unit} · No se puede comparar: faltan macros completos`;
    } else {
      const difference = Math.round((Number(targetValue) - consumedValue) * 10) / 10;
      planTarget.dataset.status = difference > 0 ? 'under' : difference < 0 ? 'over' : 'met';
      const comparison = difference > 0 ? `Restan ${format.format(difference)} ${unit}`
        : difference < 0 ? `Excedido ${format.format(Math.abs(difference))} ${unit}` : 'Meta alcanzada';
      const targetLabel = exerciseAware
        ? `Meta ajustada ${format.format(targetValue)} ${unit} (base ${format.format(Number(baseTarget))} ${unit} + ${format.format(trainingAdjustmentCaloriesKcal)} kcal${key === 'carbohydrateG' ? ' / 4' : ''})`
        : `Meta ${format.format(targetValue)} ${unit}`;
      const incompleteActivity = trainingStepEnergyUnavailable ? ' · ajuste parcial: faltan kcal estimadas de pasos'
        : trainingGarminActiveUnavailable ? ' · ajuste parcial: falta activeKilocalories Garmin' : '';
      planTarget.textContent = `${targetLabel} · ${comparison}${incompleteActivity}`;
    }
    reading.append(value, measure);
    card.append(title, reading, detail, planTarget);
    if (key === 'energyKcal' && ['proteinas_g', 'carbohidratos_g', 'grasas_g', 'calorias_kcal'].every((macro) => trainingPlanTargets?.[macro] != null && Number.isFinite(Number(trainingPlanTargets[macro])))) {
      const macroEnergy = 4 * Number(trainingPlanTargets.proteinas_g) + 4 * Number(trainingPlanTargets.carbohidratos_g) + 9 * Number(trainingPlanTargets.grasas_g);
      const difference = Math.round((macroEnergy - Number(trainingPlanTargets.calorias_kcal)) * 10) / 10;
      const check = document.createElement('p');
      check.className = 'macro-target';
      check.textContent = `Comprobación 4/4/9 de macros base: ${format.format(macroEnergy)} kcal · diferencia frente a calorías base: ${difference > 0 ? '+' : ''}${format.format(difference)} kcal`;
      card.append(check);
    }
    return card;
  }));
  renderTrainingEnergySummary(consumedCaloriesKcal);
}

const repeatDialog = document.querySelector('#repeatFoodDialog');
const foodMacroKeys = ['energyKcal', 'proteinG', 'carbohydrateG', 'fatG'];
function foodMacroSummary(values) {
  if (values.some((value) => !Number.isFinite(value))) return 'Total no disponible: falta una cantidad o referencia nutricional.';
  const [energy, protein, carbs, fat] = values.map((value) => new Intl.NumberFormat('es-MX', { maximumFractionDigits: 2 }).format(value));
  return `${energy} kcal · Proteína ${protein} g · Carbohidratos ${carbs} g · Grasa ${fat} g`;
}
const labelForm = document.querySelector('#foodLabelForm');
function resetFoodLabel() {
  if (!labelForm) return;
  labelForm.reset();
  const reference = document.querySelector('#labelOcrText');
  reference.textContent = '';
  reference.hidden = true;
  document.querySelector('#foodLabelPanel').open = false;
  labelServing();
}
function labelServing() {
  const fields = labelForm.elements;
  const perPortion = ['portion', 'package'].includes(fields.basis.value);
  fields.unit.options[1].disabled = !perPortion;
  if (!perPortion) fields.unit.value = 'g';
  const counted = perPortion && fields.unit.value === 'units';
  document.querySelector('#labelBaseWeight').textContent = fields.basis.value === 'package' ? 'Gramos por envase' : 'Gramos por porción';
  fields.portion.required = perPortion && !counted;
  fields.portion.disabled = !fields.portion.required;
  fields.portion.parentElement.hidden = fields.portion.disabled;
  const base = counted ? 1 : perPortion ? fields.portion.valueAsNumber : fields.basis.value === '100' ? 100 : NaN;
  const amount = fields.grams.valueAsNumber;
  const values = foodMacroKeys.map((key) => {
    const declared = fields[key].valueAsNumber;
    return base > 0 && amount > 0 && declared >= 0 ? Number((declared * amount / base).toFixed(2)) : NaN;
  });
  labelForm.querySelector('output').textContent = foodMacroSummary(values);
  return values;
}
labelForm?.addEventListener('input', labelServing);
labelForm?.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!foodSessionReady || foodPending || foodPhotoPending) { notifyApp('Espera a que el compositor esté disponible.', 'info'); return; }
  const name = labelForm.elements.food.value.trim();
  const values = labelServing();
  if (!name || name.includes('|') || !values.every(Number.isFinite)) { notifyApp('Revisa el nombre, la porción y los valores de la etiqueta.', 'error'); return; }
  const [energy, protein, carbs, fat] = values;
  const fields = labelForm.elements;
  const unit = fields.basis.value === 'package' ? 'envase' : 'porción';
  const counted = fields.unit.value === 'units';
  const basis = fields.basis.value === '100' ? '100 g' : counted ? unit : `${unit} de ${fields.portion.valueAsNumber} g`;
  const consumedUnit = counted ? (unit === 'envase' ? 'envase(s)' : 'porción(es)') : 'g';
  const line = `${name} | etiqueta por ${basis}; cantidad consumida: ${fields.grams.valueAsNumber} ${consumedUnit} | total consumido: ${energy} kcal; ${protein} g proteínas; ${carbs} g carbohidratos; ${fat} g grasas`;
  const description = document.querySelector('#foodDescription');
  const text = [description.value.trim(), line].filter(Boolean).join('\n');
  if (text.length > description.maxLength) { notifyApp('La etiqueta supera el largo disponible del mensaje.', 'error'); return; }
  description.value = text;
  resetFoodLabel();
  description.focus();
  updateFoodButtonLabel();
});

let historySearchId = 0;
const foodHistoryForm = document.querySelector('#foodHistoryForm');
foodHistoryForm?.addEventListener('input', () => {
  historySearchId++;
  document.querySelector('#foodHistoryResults').replaceChildren();
});
foodHistoryForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const searchId = ++historySearchId;
  const query = event.currentTarget.elements.query.value.trim();
  const list = document.querySelector('#foodHistoryResults');
  list.textContent = 'Buscando comidas…';
  try {
    const response = await fetch(`/api/food-entries?buscar=${encodeURIComponent(query)}`, { credentials: 'same-origin' });
    if (!response.ok) throw new Error();
    const { meals } = await response.json();
    if (searchId !== historySearchId) return;
    list.textContent = meals.length ? 'Coincidencias más recientes (hasta 20):' : 'No se encontraron comidas.';
    for (const meal of meals) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'button-muted';
      button.textContent = `${meal.fecha} · ${meal.ingredients} · Repetir`;
      list.append(button);
      button.addEventListener('click', async () => {
        button.disabled = true;
        try {
          const day = await fetch(`/api/food-entries?fecha=${encodeURIComponent(meal.fecha)}`, { credentials: 'same-origin' });
          if (!day.ok) throw new Error();
          const record = (await day.json()).records.find((item) => String(item.id) === meal.id && item.state === 'completado');
          if (!record?.items.length) throw new Error();
          if (foodDialog.open && searchId === historySearchId && !repeatDialog.open) openRepeatFood(record);
        } catch {
          if (foodDialog.open && searchId === historySearchId) notifyApp('No se pudo abrir esa comida. Actualiza la búsqueda.', 'error');
        }
        finally { button.disabled = false; }
      });
    }
  } catch { if (searchId === historySearchId) list.textContent = 'No se pudo buscar en el historial.'; }
});
const repeatForm = document.querySelector('#repeatFoodForm');
let repeatSource;
let repeatRequestId;
let repeatSaving = false;
function renderRepeatTotals() {
  const inputs = document.querySelectorAll('#repeatFoodItems input');
  const totals = foodMacroKeys.map((key) => repeatSource.items.reduce((sum, item, index) => {
    const input = inputs[index];
    const base = item.basis === 'per_100g' ? 100 : Number(item.quantityGrams);
    const factor = input.disabled ? 1 : base > 0 && input.validity.valid ? input.valueAsNumber / base : NaN;
    return sum + (item[key] == null ? NaN : Number((item[key] * factor).toFixed(2)));
  }, 0));
  document.querySelector('#repeatFoodTotals').textContent = `Total de la copia: ${foodMacroSummary(totals)}`;
}
document.querySelector('#repeatFoodItems')?.addEventListener('input', renderRepeatTotals);
function openRepeatFood(record) {
  repeatSource = record;
  repeatRequestId = createFoodRequestId();
  document.querySelector('#repeatFoodDate').value = dayInput.value;
  const list = document.querySelector('#repeatFoodItems');
  list.replaceChildren();
  for (const item of record.items) {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'number';
    input.min = input.step = '0.001';
    input.max = '9999999.999';
    input.required = true;
    input.value = item.quantityGrams ?? '';
    input.disabled = item.quantityGrams == null && item.basis === 'per_portion';
    label.textContent = input.disabled ? `${item.name}: misma porción (${item.quantity || item.sourceText})` : `${item.name} · gramos consumidos`;
    if (input.disabled) input.hidden = true;
    input.dataset.id = String(item.itemId);
    label.append(input);
    list.append(label);
  }
  renderRepeatTotals();
  repeatDialog.showModal();
}
document.querySelector('#cancelRepeatFood')?.addEventListener('click', () => { if (!repeatSaving) repeatDialog.close(); });
repeatDialog?.addEventListener('cancel', (event) => { if (repeatSaving) event.preventDefault(); });
repeatForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (repeatSaving) return;
  const submit = repeatForm.querySelector('button[type=submit]');
  const date = document.querySelector('#repeatFoodDate').value;
  const portions = Array.from(document.querySelectorAll('#repeatFoodItems input'), (input) => ({
    id: input.dataset.id, grams: input.disabled ? null : input.valueAsNumber,
  }));
  repeatSaving = submit.disabled = true;
  try {
    const response = await fetch('/api/food-entries', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: repeatRequestId, fecha: date, descripcion: 'Repetir comida',
        repeat: { id: String(repeatSource.id), sourceDate: repeatSource.fecha, portions } }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo guardar la copia.');
    repeatDialog.close();
    notifyApp(result.message, 'success');
    if (dayInput.value === result.fecha) await loadFoodEntries(result.fecha);
  } catch (error) { notifyApp(error.message || 'No se pudo confirmar la copia.', 'error'); }
  finally { repeatSaving = submit.disabled = false; }
});

function renderFoodEntries(records) {
  const list = document.querySelector('#foodEntriesList');
  if (!list) return;
  currentFoodEntries = records;
  renderMacroCards(records);
  list.replaceChildren();
  document.querySelector('#mealCount').textContent = String(records.length);
  if (!records.length) {
    const empty = document.createElement('div');
    empty.className = 'empty';
    empty.textContent = 'No hay comidas guardadas para este día.';
    list.append(empty);
    return;
  }
  records.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  for (const [index, record] of records.entries()) {
    const card = document.createElement('article');
    card.className = 'meal';
    const header = document.createElement('div');
    header.className = 'meal-head';
    const title = document.createElement('h3');
    title.textContent = `Comida ${index + 1}`;
    const time = document.createElement('time');
    time.className = 'meal-time';
    time.dateTime = record.createdAt;
    time.textContent = `Registrado a las ${new Intl.DateTimeFormat('es-MX', { hour: '2-digit', minute: '2-digit' }).format(new Date(record.createdAt))}`;
    const headActions = document.createElement('div');
    headActions.className = 'meal-head-actions';
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'meal-delete-button';
    remove.textContent = '−';
      remove.title = 'Eliminar comida y macros';
      remove.setAttribute('aria-label', 'Eliminar esta comida y todos sus alimentos y macros');
      remove.addEventListener('click', async () => {
        remove.disabled = true;
        try {
          if (!await confirmRecordDelete('¿Eliminar esta comida y todos sus alimentos y macros?')) { remove.disabled = false; return; }
          const response = await fetch(`/api/food-entries/${encodeURIComponent(record.id)}`, { method: 'DELETE', credentials: 'same-origin' });
        if (!response.ok) throw new Error((await response.json()).error || 'No se pudo eliminar la comida.');
        notifyApp('Comida, alimentos y macros eliminados.', 'success');
        if (dayInput.value === record.fecha) await loadFoodEntries(record.fecha);
      } catch (error) {
        notifyApp(error.message || 'No se pudo eliminar la comida.', 'error');
        remove.disabled = false;
      }
    });
    headActions.append(time, remove);
    if (record.state === 'completado') {
      const correct = document.createElement('button');
      correct.type = 'button';
      correct.className = 'button-muted';
      correct.textContent = 'Corregir';
      correct.addEventListener('click', () => openFoodComposer(correct, record));
      headActions.append(correct);
      if (record.items?.length) {
        const repeat = document.createElement('button');
        repeat.type = 'button';
        repeat.className = 'button-muted';
        repeat.textContent = 'Repetir comida';
        repeat.addEventListener('click', () => openRepeatFood(record));
        headActions.append(repeat);
      }
    }
    header.append(title, headActions);
    card.append(header);
    for (const item of record.items || []) {
      const food = document.createElement('div');
      food.className = 'meal-food';
      const name = document.createElement('h4');
      name.textContent = `${item.name}${item.quantity ? ` · ${item.quantity}` : ''}${item.basis === 'per_100g' ? ' · por 100 g' : ''}`;
      const macros = document.createElement('p');
      macros.className = 'meal-macros';
      macros.textContent = `Macros${item.macroStatus === 'estimado' ? ' estimados' : ''}: ${item.energyKcal} kcal · proteína ${item.proteinG} g · carbohidratos ${item.carbohydrateG} g · grasa ${item.fatG} g`;
      food.append(name, macros);
      if (['usda_fdc', 'openfoodfacts', 'webfetch', 'websearch'].includes(item.macroSource) && item.sourceName) {
        const source = document.createElement('details');
        source.className = 'meal-source';
        const summary = document.createElement('summary');
        const label = item.macroSource === 'websearch' ? 'Resultado websearch (no verificado)'
          : item.macroSource === 'openfoodfacts' ? 'Open Food Facts'
            : item.macroSource === 'usda_fdc' ? 'USDA FoodData Central' : 'Procedencia heredada (webfetch)';
        summary.textContent = `${label}: ${item.sourceName}`;
        source.append(summary);
        if (item.sourceQuote) {
          const quote = document.createElement('p');
          quote.textContent = item.sourceQuote;
          source.append(quote);
        }
        try {
          const url = new URL(item.sourceUrl);
          if (url.protocol === 'https:' && !url.username && !url.password) {
            const link = document.createElement('a');
            link.href = url.href;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            link.textContent = 'Abrir fuente';
            source.append(link);
          }
        } catch {}
        food.append(source);
      }
      card.append(food);
    }
    if (record.items?.length) {
      const total = document.createElement('div');
      total.className = 'meal-total';
      const title = document.createElement('h4');
      title.textContent = 'Total de esta comida';
      const macros = document.createElement('p');
      if (record.items.some((item) => item.basis !== 'per_portion')) {
        macros.textContent = 'No disponible: falta el gramaje consumido de algún alimento.';
      } else {
        const sum = (key) => {
          const values = record.items.map((item) => item[key] == null ? NaN : Number(item[key]));
          return values.every(Number.isFinite) ? new Intl.NumberFormat('es-MX', { maximumFractionDigits: 1 }).format(values.reduce((total, value) => total + value, 0)) : '—';
        };
        macros.textContent = `${sum('energyKcal')} kcal · proteína ${sum('proteinG')} g · carbohidratos ${sum('carbohydrateG')} g · grasa ${sum('fatG')} g`;
      }
      total.append(title, macros);
      card.append(total);
    }
    if (record.clarifications?.length) {
      const clarification = document.createElement('p');
      clarification.className = 'meal-clarification';
      clarification.textContent = `Aclaración guardada: ${record.clarifications.join(' · ')}`;
      card.append(clarification);
    }
    if (!record.items?.length || record.description?.includes('[Hora indicada del día siguiente;')) {
      const description = document.createElement('p');
      description.textContent = record.description;
      card.append(description);
    }
    list.append(card);
  }
}

let foodEntriesLoadId = 0;
async function loadFoodEntries(date = document.querySelector('#daySelect')?.value || localDate()) {
  const list = document.querySelector('#foodEntriesList');
  if (!list) return;
  const loadId = ++foodEntriesLoadId;
  list.setAttribute('aria-busy', 'true');
  try {
    const response = await fetch(`/api/food-entries?fecha=${encodeURIComponent(date)}`, { credentials: 'same-origin' });
    if (!response.ok) throw new Error();
    const { records } = await response.json();
    if (loadId !== foodEntriesLoadId) return;
    if (!Array.isArray(records)) throw new Error();
    renderFoodEntries(records);
  } catch {
    if (loadId !== foodEntriesLoadId) return;
    list.textContent = 'No se pudieron cargar los alimentos guardados.';
    notifyApp('No se pudieron cargar los alimentos guardados.', 'error');
  } finally {
    if (loadId === foodEntriesLoadId) list.setAttribute('aria-busy', 'false');
  }
}

if (document.querySelector('#foodEntriesList')) calendarDayReady.then(() => loadFoodEntries());

let dailyStepsLoadId = 0;
let dailyStepsController;
async function loadDailySteps(date = dayInput?.value || localDate()) {
  const count = document.querySelector('#dailyStepsCount');
  const energy = document.querySelector('#dailyStepsEnergy');
  if (!count) return;
  const loadId = ++dailyStepsLoadId;
  dailyStepsController?.abort();
  const controller = new AbortController();
  dailyStepsController = controller;
  const dateLabel = document.querySelector('#dailyStepsDate');
  if (dateLabel) {
    dateLabel.dateTime = date;
    dateLabel.textContent = new Intl.DateTimeFormat('es-MX', { timeZone: 'UTC', day: 'numeric', month: 'short' }).format(new Date(`${date}T12:00:00Z`));
  }
  count.setAttribute('aria-busy', 'true');
  try {
    const response = await fetch(`/api/daily-steps?fecha=${encodeURIComponent(date)}`, { credentials: 'same-origin', signal: controller.signal });
    if (!response.ok) throw new Error();
    const result = await response.json();
    if (loadId !== dailyStepsLoadId) return;
    count.textContent = result.stepsCount == null ? '—' : new Intl.NumberFormat('es-MX').format(result.stepsCount);
    if (energy) energy.textContent = result.caloriesKcal == null
      ? result.stepsCount == null ? '' : result.source === 'garmin' ? '· activeKilocalories Garmin no disponibles' : '· kcal no disponibles (falta peso reciente o estatura)'
      : result.energyMethod === 'garmin_active' ? `· ${new Intl.NumberFormat('es-MX').format(result.caloriesKcal)} kcal activas Garmin`
        : `· ~${new Intl.NumberFormat('es-MX').format(result.caloriesKcal)} kcal estimadas`;
  } catch {
    if (loadId !== dailyStepsLoadId) return;
    count.textContent = '—';
    if (energy) energy.textContent = '';
    notifyApp('No se pudieron cargar los pasos del día.', 'error');
  } finally {
    if (loadId === dailyStepsLoadId) {
      count.removeAttribute('aria-busy');
      dailyStepsController = null;
    }
  }
}

if (document.querySelector('#dailyStepsCount')) calendarDayReady.then(() => loadDailySteps());

async function loadTrainingEntries(date = dayInput?.value || localDate()) {
  const list = document.querySelector('#trainingEntriesList');
  if (!list) return;
  const loadId = ++trainingEntriesLoadId;
  trainingDayStatus = 'loading';
  renderMacroCards(currentFoodEntries);
  list.setAttribute('aria-busy', 'true');
  try {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const response = await fetch(`/api/training-entries?fecha=${encodeURIComponent(date)}`, {
      credentials: 'same-origin', headers: { 'X-Client-Timezone': timezone },
    });
    if (!response.ok) throw new Error();
    const { records, exercise, garminEnabled, activePlan } = await response.json();
    if (loadId !== trainingEntriesLoadId) return;
    if (!Array.isArray(records) || !exercise || typeof exercise !== 'object') throw new Error();
    if (['manualNetKcal', 'manualSupplementKcal', 'deviceReportedKcal'].some((key) => !Number.isFinite(exercise[key]) || exercise[key] < 0)
      || exercise.adjustmentKcal != null && (!Number.isFinite(exercise.adjustmentKcal) || exercise.adjustmentKcal < 0)
      || exercise.adjustmentKcal == null && exercise.stepEnergyUnavailable !== true && exercise.garminActiveUnavailable !== true
      || ['stepEnergyKcal', 'garminActiveKcal'].some((key) => exercise[key] != null && (!Number.isFinite(exercise[key]) || exercise[key] < 0))
      || ['manualSessionCount', 'deviceSessionCount', 'uncalculableManualCount', 'uncalculableDeviceCount', 'unresolvedPossibleDuplicates'].some((key) => !Number.isSafeInteger(exercise[key]) || exercise[key] < 0)) throw new Error();
    trainingDayStatus = 'ready';
    selectedActiveTrainingPlan = activePlan || null;
    setTrainingPlanTargets(selectedActiveTrainingPlan?.macros || null);
    trainingGarminEnabled = garminEnabled === true;
    trainingDaySelected = exercise.hasActivityData === true || records.length > 0;
    trainingManualNetCaloriesKcal = Number(exercise?.manualNetKcal);
    trainingManualSupplementCaloriesKcal = Number(exercise?.manualSupplementKcal) || 0;
    trainingGarminReportedCaloriesKcal = Number(exercise?.deviceReportedKcal);
    trainingStepEnergyKcal = exercise.stepEnergyKcal == null ? null : Number(exercise.stepEnergyKcal);
    trainingGarminActiveCaloriesKcal = exercise.garminActiveKcal == null ? null : Number(exercise.garminActiveKcal);
    trainingGarminActiveUnavailable = exercise.garminActiveUnavailable === true;
    trainingStepEnergyUnavailable = exercise.stepEnergyUnavailable === true;
    trainingAdjustmentCaloriesKcal = exercise.adjustmentKcal == null ? null : Number(exercise.adjustmentKcal);
    unresolvedTrainingDuplicates = Number(exercise?.unresolvedPossibleDuplicates) || 0;
    uncalculableManualTrainingRecords = Number(exercise?.uncalculableManualCount) || 0;
    uncalculableDeviceTrainingRecords = Number(exercise?.uncalculableDeviceCount) || 0;
    validManualTrainingRecords = Number(exercise?.manualSessionCount) || 0;
    validDeviceTrainingRecords = Number(exercise?.deviceSessionCount) || 0;
    renderMacroCards(currentFoodEntries);
    list.replaceChildren();
    if (selectedActiveTrainingPlan) {
      const activeCard = document.createElement('article');
      activeCard.className = 'meal training-active-plan';
      const activeTitle = document.createElement('h3');
      activeTitle.textContent = 'Plan vigente en esta fecha';
      const activeGoals = document.createElement('p');
      activeGoals.textContent = selectedActiveTrainingPlan.goals;
      const planContent = document.createElement('details');
      const planSummary = document.createElement('summary');
      planSummary.textContent = 'Ver plan';
      const planText = document.createElement('div');
      appendTextWithTermHelp(planText, selectedActiveTrainingPlan.plan);
      planContent.append(planSummary, planText);
      activeCard.append(activeTitle, activeGoals, planContent);
      list.append(activeCard);
    }
    if (!records.length) {
      const empty = document.createElement('div');
      empty.className = 'empty';
      empty.textContent = 'No hay entrenamientos registrados para esta fecha.';
      list.append(empty);
      return true;
    }
    for (const record of records) {
      const card = document.createElement('article');
      card.className = 'meal';
      const header = document.createElement('div');
      header.className = 'meal-head';
      const title = document.createElement('h3');
      title.textContent = record.activity;
      const time = document.createElement('time');
      time.className = 'meal-time';
      time.dateTime = record.createdAt;
      time.textContent = `Registrado a las ${new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(record.createdAt))}`;
      const headActions = document.createElement('div');
      headActions.className = 'meal-head-actions';
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'meal-delete-button';
      remove.textContent = '−';
      remove.title = 'Eliminar entrenamiento';
       remove.setAttribute('aria-label', 'Eliminar este entrenamiento guardado');
      remove.addEventListener('click', async () => {
        remove.disabled = true;
        try {
           if (!await confirmRecordDelete('¿Eliminar este entrenamiento guardado?')) { remove.disabled = false; return; }
          const response = await fetch(`/api/training-entries/${encodeURIComponent(record.id)}`, { method: 'DELETE', credentials: 'same-origin' });
          if (!response.ok) throw new Error((await response.json()).error || 'No se pudo eliminar el entrenamiento.');
          notifyApp('Entrenamiento eliminado.', 'success');
           const date = dayInput?.value || localDate();
            await loadTrainingEntries(date);
        } catch (error) {
          notifyApp(error.message || 'No se pudo eliminar el entrenamiento.', 'error');
          remove.disabled = false;
        }
      });
        headActions.append(time, remove);
      header.append(title, headActions);
      const details = document.createElement('div');
      details.className = 'meal-food';
      const description = document.createElement('h4');
      description.textContent = record.description;
      const metrics = document.createElement('p');
      metrics.className = 'meal-macros';
      metrics.textContent = record.energyType === 'reportada_dispositivo'
        ? `${record.durationMinutes} min${record.distanceMeters != null && Number.isFinite(Number(record.distanceMeters)) ? ` · ${(Number(record.distanceMeters) / 1000).toFixed(2)} km` : ''} · ${record.origin === 'garmin' ? 'Garmin Connect' : record.origin}`
        : `${record.durationMinutes} min · ${record.weightKg} kg · ${record.met} MET`;
      const planLink = document.createElement('p');
      planLink.className = 'training-plan-link';
      planLink.textContent = record.plan ? `Plan relacionado: ${record.plan.goals} · ${record.plan.startDate}${record.plan.endDate ? ` a ${record.plan.endDate}` : ' en adelante'}` : 'Sin vínculo histórico con un plan.';
      details.append(description, metrics, planLink);
      const total = document.createElement('div');
      total.className = 'meal-total';
      const label = document.createElement('h4');
      label.textContent = record.energyType === 'reportada_dispositivo' ? `Calorías reportadas por ${record.origin === 'garmin' ? 'Garmin' : record.origin}` : 'Gasto bruto estimado (MET)';
      const energy = document.createElement('p');
      energy.textContent = `${new Intl.NumberFormat('es-MX', { maximumFractionDigits: 1 }).format(record.caloriesKcal)} kcal`;
      total.append(label, energy);
      card.append(header, details, total);
      list.append(card);
    }
    return true;
  } catch {
    if (loadId !== trainingEntriesLoadId) return;
    trainingDayStatus = 'error';
    selectedActiveTrainingPlan = null;
    setTrainingPlanTargets(null);
    trainingDaySelected = null;
    trainingGarminEnabled = false;
    trainingManualNetCaloriesKcal = null;
    trainingManualSupplementCaloriesKcal = null;
    trainingGarminReportedCaloriesKcal = null;
    trainingStepEnergyKcal = null;
    trainingGarminActiveCaloriesKcal = null;
    trainingGarminActiveUnavailable = false;
    trainingStepEnergyUnavailable = false;
    trainingAdjustmentCaloriesKcal = null;
    unresolvedTrainingDuplicates = 0;
    uncalculableManualTrainingRecords = 0;
    uncalculableDeviceTrainingRecords = 0;
    validManualTrainingRecords = 0;
    validDeviceTrainingRecords = 0;
    renderMacroCards(currentFoodEntries);
    list.textContent = 'No se pudieron cargar los entrenamientos guardados.';
    notifyApp('No se pudieron cargar los entrenamientos guardados.', 'error');
    return false;
  } finally {
    if (loadId === trainingEntriesLoadId) list.setAttribute('aria-busy', 'false');
  }
}

if (document.querySelector('#trainingEntriesList')) calendarDayReady.then(() => loadTrainingEntries());

async function loadAccountProfile() {
  const form = document.querySelector('#accountProfileForm');
  if (!form) return null;
  try {
    const response = await fetch('/api/dashboard/profile', { credentials: 'same-origin' });
    if (!response.ok) throw new Error();
    const { profile } = await response.json();
    if (profile.accountName) document.querySelector('#activeUserAccountName').textContent = profile.accountName;
    document.querySelector('#accountSexSelect').value = profile.sex || '';
    document.querySelector('#accountHeightCm').value = profile.heightCm ?? '';
    restingCaloriesKcal = profile.restingMetabolismKcal == null ? null : Number(profile.restingMetabolismKcal);
    restingCaloriesSource = profile.restingMetabolismSource;
    renderAccountTmbSummary(profile);
    renderMacroCards(currentFoodEntries);
    return profile;
  } catch {
    document.querySelector('#accountProfileFeedback').textContent = 'No se pudo cargar el perfil de cuenta.';
    restingCaloriesKcal = null;
    restingCaloriesSource = null;
    renderMacroCards(currentFoodEntries);
    notifyApp('No se pudo cargar el perfil de cuenta.', 'error');
    return null;
  }
}

if (document.querySelector('#accountProfileForm')) loadAccountProfile();

document.querySelector('#moreAccountProfileButton')?.addEventListener('click', () => {
  document.querySelector('#accountProfileDialog').showModal();
  void loadAccountProfile();
});
document.querySelector('#closeAccountProfileDialog')?.addEventListener('click', () => {
  document.querySelector('#accountProfileDialog').close();
});
document.querySelector('#accountProfileDialog')?.addEventListener('close', () => {
  const trigger = document.querySelector('#moreAccountProfileButton');
  if (trigger?.isConnected && !trigger.disabled && !trigger.hidden && trigger.getClientRects().length) trigger.focus();
});

document.querySelector('#accountProfileForm')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const save = document.querySelector('#saveAccountProfileButton');
  const feedback = document.querySelector('#accountProfileFeedback');
  save.disabled = true;
  feedback.textContent = 'Guardando perfil de cuenta…';
  try {
    const response = await fetch('/api/dashboard/profile', {
      method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sex: form.querySelector('#accountSexSelect').value, heightCm: form.querySelector('#accountHeightCm').value }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'No se pudo guardar el perfil.');
    const refreshedProfile = await loadAccountProfile();
    if (!refreshedProfile) {
      feedback.textContent = 'Perfil actualizado, pero no se pudo refrescar la vista.';
      return;
    }
    feedback.textContent = result.tmbStatus === 'created' ? 'Perfil actualizado; se registró una estimación del metabolismo basal.'
      : result.tmbStatus === 'existing' ? 'Perfil actualizado; se conservó el metabolismo basal existente.'
        : result.tmbStatus === 'missing_data' ? 'Perfil actualizado; falta peso biométrico o estatura para estimar el metabolismo basal.'
          : result.tmbStatus === 'age_out_of_range' ? 'Perfil actualizado; la edad está fuera del rango admitido para estimar el metabolismo basal.'
            : result.tmbStatus === 'unsupported_sex' ? 'Perfil actualizado; el sexo registrado no es compatible con la estimación del metabolismo basal.'
              : 'Perfil actualizado.';
    notifyApp(feedback.textContent, 'success');
  } catch (error) {
    feedback.textContent = error.message || 'No se pudo guardar el perfil.';
    notifyApp(feedback.textContent, 'error');
  } finally {
    save.disabled = false;
  }
});

if (document.querySelector('[data-dashboard-tab="progress"]')?.getAttribute('aria-current') === 'page') loadProgressNutrition();
