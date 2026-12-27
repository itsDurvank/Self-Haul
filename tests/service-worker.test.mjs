import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

test('the service worker prefers fresh navigation and keeps API and auth requests out of its cache', async () => {
  const source = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');
  const origin = 'https://self-haul.test';
  const handlers = {};
  const saved = new Map([[origin + '/', new Response('old app page')]]);
  let offline = false;

  vm.runInNewContext(source, {
    self: { location: new URL('/sw.js', origin), addEventListener: (name, callback) => { handlers[name] = callback; } },
    caches: {
      open: async () => ({
        match: async ({ url }) => saved.get(url)?.clone(),
        put: async ({ url }, response) => saved.set(url, response),
      }),
    },
    fetch: async () => {
      if (offline) throw new Error('Network unavailable');
      const response = new Response('new app page');
      Object.defineProperty(response, 'type', { value: 'basic' });
      return response;
    },
    URL,
    Response,
  });

  const get = (route, mode = 'navigate') => {
    let result;
    handlers.fetch({
      request: { method: 'GET', mode, url: origin + route, headers: new Headers() },
      respondWith: (value) => { result = value; },
    });
    return result;
  };

  assert.equal(await (await get('/')).text(), 'new app page');
  assert.equal(get('/api/sessions'), undefined);
  assert.equal(get('/auth/callback?code=example'), undefined);
  assert.equal(get('/?signed-in=1'), undefined);
  offline = true;
  assert.equal(await (await get('/')).text(), 'new app page');
  assert.equal((await get('/_next/static/uncached.js', 'cors')).status, 503);
});

test('the development worker clears app caches and lets fresh bundles load', async () => {
  const source = await readFile(new URL('../public/sw.js', import.meta.url), 'utf8');
  const handlers = {};
  const stored = new Set(['self-haul-v2', 'self-haul-v3', 'unrelated-cache']);
  let claimed = false;
  vm.runInNewContext(source, {
    self: {
      location: new URL('https://self-haul.test/sw.js?dev=1'),
      addEventListener: (name, callback) => { handlers[name] = callback; },
      clients: { claim: async () => { claimed = true; } },
    },
    caches: { keys: async () => [...stored], delete: async (name) => stored.delete(name) },
    URL,
  });

  let activation;
  handlers.activate({ waitUntil: (work) => { activation = work; } });
  await activation;
  assert.deepEqual([...stored], ['unrelated-cache']);
  assert.equal(claimed, true);

  handlers.fetch({
    request: new Request('https://self-haul.test/_next/static/chunks/app.js'),
    respondWith: () => assert.fail('The development worker should not handle asset requests'),
  });
});
