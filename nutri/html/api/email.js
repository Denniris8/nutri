function accountActionUrl(token, action, env = process.env) {
  let base;
  try { base = new URL(env.APP_BASE_URL); } catch { throw Object.assign(new Error('email_url_not_configured'), { code: 'EMAIL_NOT_CONFIGURED' }); }
  if (base.username || base.password || base.search || base.hash || (base.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(base.hostname))) {
    throw Object.assign(new Error('email_url_invalid'), { code: 'EMAIL_NOT_CONFIGURED' });
  }
  return new URL(`/login.html?${action}=${encodeURIComponent(token)}`, base).href;
}

function emailJsErrorCode(status, message) {
  if (/private key|access.?token/i.test(message)) return 'EMAILJS_PRIVATE_KEY_REJECTED';
  if (/service.?id/i.test(message)) return 'EMAILJS_SERVICE_ID_REJECTED';
  if (/template.?id/i.test(message)) return 'EMAILJS_TEMPLATE_ID_REJECTED';
  if (/public key|user.?id/i.test(message)) return 'EMAILJS_PUBLIC_KEY_REJECTED';
  if (/recipient|to.?email|email address/i.test(message)) return 'EMAILJS_RECIPIENT_REJECTED';
  return Number.isInteger(status) ? `EMAILJS_HTTP_${status}` : 'EMAILJS_REJECTED';
}

async function sendAccountEmail(email, token, purpose, env = process.env, fetchImpl = fetch) {
  if (purpose !== 'verificacion' && purpose !== 'recuperacion') {
    throw Object.assign(new Error('email_invalid_purpose'), { code: 'EMAIL_INVALID_PURPOSE' });
  }
  if (typeof token !== 'string' || !token.trim()) {
    throw Object.assign(new Error('email_invalid_token'), { code: 'EMAIL_INVALID_TOKEN' });
  }
  if (typeof email !== 'string' || !email.trim()) {
    throw Object.assign(new Error('email_invalid_recipient'), { code: 'EMAIL_INVALID_RECIPIENT' });
  }
  if (![env.EMAILJS_SERVICE_ID, env.EMAILJS_TEMPLATE_ID, env.EMAILJS_PUBLIC_KEY, env.EMAILJS_PRIVATE_KEY].every(Boolean)) {
    throw Object.assign(new Error('email_not_configured'), { code: 'EMAIL_NOT_CONFIGURED' });
  }
  const isRecovery = purpose === 'recuperacion';
  const url = accountActionUrl(token, isRecovery ? 'reset' : 'verify', env);
  let response;
  try {
    response = await fetchImpl('https://api.emailjs.com/api/v1.0/email/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: AbortSignal.timeout(10000),
      body: JSON.stringify({
        service_id: env.EMAILJS_SERVICE_ID,
        template_id: env.EMAILJS_TEMPLATE_ID,
        user_id: env.EMAILJS_PUBLIC_KEY,
        accessToken: env.EMAILJS_PRIVATE_KEY,
        template_params: {
          to_email: email,
          verification_url: url,
          action_label: isRecovery ? 'Restablecer contraseña' : 'Verificar correo',
          action_message: isRecovery ? 'Usa este enlace para elegir una nueva contraseña. Vence en una hora.' : 'Verifica tu correo para activar tu cuenta.',
        },
      }),
    });
  } catch {
    throw Object.assign(new Error('email_provider_unavailable'), { code: 'EMAILJS_UNAVAILABLE' });
  }
  if (!response.ok) {
    const providerMessage = await response.text().catch(() => '');
    throw Object.assign(new Error('email_provider_rejected'), {
      code: emailJsErrorCode(response.status, providerMessage),
      upstreamHttpStatus: Number.isInteger(response.status) ? response.status : undefined,
    });
  }
}

const sendVerificationEmail = (email, token, env, fetchImpl) => sendAccountEmail(email, token, 'verificacion', env, fetchImpl);
const sendPasswordRecoveryEmail = (email, token, env, fetchImpl) => sendAccountEmail(email, token, 'recuperacion', env, fetchImpl);

module.exports = { sendAccountEmail, sendPasswordRecoveryEmail, sendVerificationEmail };
