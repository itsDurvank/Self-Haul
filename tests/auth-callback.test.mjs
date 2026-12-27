import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

test('successful sign-in bypasses the cached home URL and carries session cookies', async () => {
  const source = await readFile(new URL('../src/app/auth/callback/route.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  const imports = {
    'next/server': {
      NextResponse: {
        redirect(url) {
          const headers = new Headers({ location: String(url) });
          return { headers, cookies: { set: (name, value) => headers.append('set-cookie', name + '=' + value) } };
        },
      },
    },
    'next/headers': { cookies: async () => ({ getAll: () => [], set() {} }) },
    '@supabase/ssr': {
      createServerClient(_url, _key, { cookies }) {
        return {
          auth: {
            async exchangeCodeForSession(code) {
              if (code !== 'test-success') return { error: 'test failure' };
              cookies.setAll([{ name: 'sb-test-session', value: 'test-token' }]);
              return { error: null };
            },
          },
        };
      },
    },
  };
  vm.runInNewContext(outputText, {
    exports, URL, process: { env: {} }, console: { error() {} },
    require: (name) => imports[name],
  });

  const callback = (query) => exports.GET(new Request('https://self-haul.test/auth/callback?' + query));
  const success = await callback('code=test-success');
  assert.equal(success.headers.get('location'), 'https://self-haul.test/?signed-in=1');
  assert.equal(success.headers.get('set-cookie'), 'sb-test-session=test-token');
  assert.equal(success.headers.get('cache-control'), 'private, no-store');

  const sameOrigin = await callback('code=test-success&next=%2F%3Ffrom%3Dtest');
  assert.equal(sameOrigin.headers.get('location'), 'https://self-haul.test/?from=test&signed-in=1');
  const otherOrigin = await callback('code=test-success&next=https%3A%2F%2Fexample.test');
  assert.equal(otherOrigin.headers.get('location'), 'https://self-haul.test/?signed-in=1');

  const failure = await callback('code=test-failure');
  assert.equal(failure.headers.get('location'), 'https://self-haul.test/');
  assert.equal(failure.headers.get('set-cookie'), null);
});
