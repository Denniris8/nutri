const assert = require('node:assert/strict');
const { test } = require('node:test');
const { sendAccountEmail, sendPasswordRecoveryEmail, sendVerificationEmail } = require('./email.js');

const env = {
  EMAILJS_SERVICE_ID: 'service_test',
  EMAILJS_TEMPLATE_ID: 'template_test',
  EMAILJS_PUBLIC_KEY: 'public_test',
  EMAILJS_PRIVATE_KEY: 'private_test',
  APP_BASE_URL: 'https://nutri.example.test',
};

test('verification email is sent through EmailJS with recipient and link template params', async () => {
  let request;
  await sendVerificationEmail('person@example.test', 'token_123', env, async (...args) => {
    request = args;
    return { ok: true };
  });
  assert.equal(request[0], 'https://api.emailjs.com/api/v1.0/email/send');
  const payload = JSON.parse(request[1].body);
  assert.equal(payload.service_id, env.EMAILJS_SERVICE_ID);
  assert.equal(payload.template_id, env.EMAILJS_TEMPLATE_ID);
  assert.equal(payload.user_id, env.EMAILJS_PUBLIC_KEY);
  assert.equal(payload.accessToken, env.EMAILJS_PRIVATE_KEY);
  assert.deepEqual(payload.template_params, {
    to_email: 'person@example.test',
    verification_url: 'https://nutri.example.test/login.html?verify=token_123',
    action_label: 'Verificar correo',
    action_message: 'Verifica tu correo para activar tu cuenta.',
  });
});

test('password recovery email reuses the configured template with recovery copy and reset link', async () => {
  let request;
  await sendPasswordRecoveryEmail('person@example.test', 'token_123', env, async (...args) => { request = args; return { ok: true }; });
  const payload = JSON.parse(request[1].body);
  assert.equal(payload.template_id, env.EMAILJS_TEMPLATE_ID);
  assert.deepEqual(payload.template_params, {
    to_email: 'person@example.test',
    verification_url: 'https://nutri.example.test/login.html?reset=token_123',
    action_label: 'Restablecer contraseña',
    action_message: 'Usa este enlace para elegir una nueva contraseña. Vence en una hora.',
  });
});

test('account emails reject insecure or credential-bearing base URLs before sending', async () => {
  for (const APP_BASE_URL of [
    'http://attacker.example',
    'https://user:secret@nutri.example',
    'https://nutri.example?redirect=external',
    'https://nutri.example#section',
  ]) {
    let fetchCalled = false;
    await assert.rejects(
      sendVerificationEmail('person@example.test', 'token_123', { ...env, APP_BASE_URL }, async () => {
        fetchCalled = true;
        return { ok: true };
      }),
      { code: 'EMAIL_NOT_CONFIGURED' },
    );
    assert.equal(fetchCalled, false);
  }
});

test('account emails reject unknown purposes before sending', async () => {
  let fetchCalled = false;
  await assert.rejects(
    sendAccountEmail('person@example.test', 'token_123', 'otro', env, async () => {
      fetchCalled = true;
      return { ok: true };
    }),
    { code: 'EMAIL_INVALID_PURPOSE' },
  );
  assert.equal(fetchCalled, false);
});

test('account emails reject empty tokens for both purposes before sending', async () => {
  for (const purpose of ['verificacion', 'recuperacion']) {
    let fetchCalled = false;
    await assert.rejects(
      sendAccountEmail('person@example.test', '  ', purpose, env, async () => {
        fetchCalled = true;
        return { ok: true };
      }),
      { code: 'EMAIL_INVALID_TOKEN' },
    );
    assert.equal(fetchCalled, false);
  }
});

test('account emails reject empty or non-text recipients before sending', async () => {
  for (const email of ['', '  ', null, 42]) {
    let fetchCalled = false;
    await assert.rejects(
      sendVerificationEmail(email, 'token_123', env, async () => {
        fetchCalled = true;
        return { ok: true };
      }),
      { code: 'EMAIL_INVALID_RECIPIENT' },
    );
    assert.equal(fetchCalled, false);
  }
});

test('account email requests use a 10-second timeout', async () => {
  const originalTimeout = AbortSignal.timeout;
  let timeoutMs;
  AbortSignal.timeout = (milliseconds) => {
    timeoutMs = milliseconds;
    return new AbortController().signal;
  };
  try {
    await sendVerificationEmail('person@example.test', 'token_123', env, async () => ({ ok: true }));
  } finally {
    AbortSignal.timeout = originalTimeout;
  }
  assert.equal(timeoutMs, 10000);
});

test('account email network failures use a sanitized error', async () => {
  const networkError = new Error('secret token and provider details');
  await assert.rejects(
    sendVerificationEmail('person@example.test', 'token_123', env, async () => {
      throw networkError;
    }),
    (error) => {
      assert.equal(error.code, 'EMAILJS_UNAVAILABLE');
      assert.equal(error.message, 'email_provider_unavailable');
      assert.equal(error.cause, undefined);
      assert.notEqual(error, networkError);
      return true;
    },
  );
});

test('EmailJS rejection returns a sanitized error code', async () => {
  await assert.rejects(
    sendVerificationEmail('person@example.test', 'token_123', env, async () => ({ ok: false, text: async () => '' })),
    { code: 'EMAILJS_REJECTED' },
  );
});

test('EmailJS service validation errors are classified without retaining provider text', async () => {
  await assert.rejects(
    sendVerificationEmail('person@example.test', 'token_123', env, async () => ({
      ok: false, status: 400, text: async () => 'The service ID is invalid',
    })),
    { code: 'EMAILJS_SERVICE_ID_REJECTED', upstreamHttpStatus: 400 },
  );
});
