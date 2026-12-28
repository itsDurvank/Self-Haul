import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

test('rephrasing retries a scene that changes the stakes and keeps raw text out of the scene writer', async () => {
  const source = await readFile(new URL('../src/lib/gemini/client.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });

  const raw = 'I was offered a team lead role with a 15% raise, but I want to move into data analytics.';
  const outline = {
    language: 'English',
    dilemma: 'Someone can earn more by staying in their line of work, but they want to do different work.',
    goal: 'Move into different work',
    whatHappened: 'Received an offer for higher pay in the current field',
    blocker: 'Higher pay keeps them in place',
    coping: '',
    fear: '',
  };
  const badStory = 'Nina has to keep her current job because she pays the rent for her parents.';
  const story = 'Nina sets her phone down after getting an offer for more pay at work. She glances at a listing in the field she wants to try.';
  const responses = [
    JSON.stringify({ ...outline, dilemma: 'Someone was offered a 15% raise.' }),
    JSON.stringify(outline),
    badStory,
    JSON.stringify({ issues: ['The scene adds rent and family obligations.'] }),
    JSON.stringify(outline),
    story,
    JSON.stringify({ issues: [] }),
  ];
  const calls = [];
  const exports = {};

  class GoogleGenAI {
    models = {
      generateContent: async (request) => {
        calls.push(JSON.parse(request.contents));
        return { text: responses.shift() };
      },
    };
  }

  vm.runInNewContext(outputText, {
    require: (name) => name === '@google/genai' ? { GoogleGenAI } : { GUIDE_HANDOFFS: {} },
    exports,
    process: { env: {} },
    AbortSignal,
    console: { warn() {} },
  });

  assert.deepEqual({ ...await exports.rephraseDoubtToThirdPerson(raw) }, { text: story, isFallback: false });
  assert.deepEqual(calls, [
    { doubt: raw },
    { doubt: raw }, outline, { original: raw, scene: badStory },
    { doubt: raw }, outline, { original: raw, scene: story },
  ]);
  responses.push(
    JSON.stringify(outline), badStory, JSON.stringify({ issues: ['Invented rent.'] }),
    JSON.stringify(outline), badStory, JSON.stringify({ issues: ['Invented rent.'] }),
  );
  assert.deepEqual({ ...await exports.rephraseDoubtToThirdPerson(raw) }, { text: outline.dilemma, isFallback: true });
  assert.equal(exports.isGibberishOrShortNoise('मैं अपनी पहली नौकरी के बारे में चिंतित हूँ।'), false);
  assert.equal(exports.isGibberishOrShortNoise('asdf'), true);
});
