const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');

test('offline asset cache never substitutes a different content version', async () => {
  const listeners = {};
  const stored = new Map();
  let online = true;
  const origin = 'https://nutri.example';
  const context = vm.createContext({
    self: { location: { origin }, addEventListener: (name, handler) => { listeners[name] = handler; } },
    URL, Request, Response,
    caches: { open: async () => ({
      put: async (key, value) => {
        if (key.url.endsWith('quota')) throw new Error('quota');
        stored.set(key.url, value);
      },
      match: async (key) => stored.get(key.url),
    }) },
    fetch: async (request) => {
      if (!online) throw new Error('offline');
      return new Response(new URL(request.url).searchParams.get('v'));
    },
  });
  vm.runInContext(readFileSync(require.resolve('./service-worker.js'), 'utf8'), context);
  const get = (version) => {
    let result;
    listeners.fetch({ request: new Request(`${origin}/onboarding-flow.js?v=${version}`),
      respondWith: (promise) => { result = promise; } });
    return result;
  };
  await get('first');
  await get('second');
  assert.equal(await (await get('quota')).text(), 'quota');
  online = false;
  assert.equal(await (await get('first')).text(), 'first');
  assert.equal(await (await get('second')).text(), 'second');
  assert.equal((await get('missing')).type, 'error');
});

test('service worker ignores API, POST, and cross-origin requests', () => {
  const listeners = {};
  let fetchCalls = 0;
  let cacheCalls = 0;
  let respondWithCalls = 0;
  const origin = 'https://nutri.example';
  const context = vm.createContext({
    self: { location: { origin }, addEventListener: (name, handler) => { listeners[name] = handler; } },
    URL, Request, Response,
    caches: { open: async () => { cacheCalls += 1; return {}; } },
    fetch: async () => { fetchCalls += 1; return new Response('unexpected'); },
  });
  vm.runInContext(readFileSync(require.resolve('./service-worker.js'), 'utf8'), context);
  for (const request of [
    new Request(`${origin}/onboarding-flow.js`, { method: 'POST' }),
    new Request(`${origin}/api/food-entries`),
    new Request('https://other.example/onboarding-flow.js'),
    new Request(`${origin}/login.html?reset=secret-token`),
  ]) {
    listeners.fetch({ request, respondWith: () => { respondWithCalls += 1; } });
  }
  assert.equal(respondWithCalls, 0);
  assert.equal(fetchCalls, 0);
  assert.equal(cacheCalls, 0);
});
