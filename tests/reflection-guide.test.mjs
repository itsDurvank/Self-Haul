import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

async function loadSource(path, imports, globals = {}) {
  const source = await readFile(new URL(path, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  vm.runInNewContext(outputText, {
    exports,
    ...globals,
    require: (name) => {
      assert.ok(name in imports, 'Unexpected import: ' + name);
      return imports[name];
    },
  });
  return exports;
}

const questionIds = ['a4bb1d94-052a-43e0-a77d-ad35999ac350'];
const oldRitual = [{ thought: 'I keep thinking about my application.' }];
const userMessage = (content) => ({ role: 'user', content });
const guideHandoffs = await loadSource('../src/lib/analysis/guide-handoffs.ts', {});

test('insight can give a fuller explanation and an exercise without requiring a follow-up question', async () => {
  const explanation = 'You described a delay, an assumption about what others knew, and a similar incident in an older ritual. '.repeat(8).trim();
  const exercise = 'Write down what was said aloud, then put what you expected them to know on a separate line.';
  const fullReply = explanation + '\n\n' + exercise;
  const responses = [fullReply, 'You described a similar situation in the earlier ritual.'];
  const { generateInsightGapAnalysis, generateSocraticChatReply } = await loadSource('../src/lib/gemini/client.ts', {
    '@/lib/analysis/guide-handoffs': guideHandoffs,
    '@google/genai': {
      GoogleGenAI: class {
        models = { generateContent: async () => ({ text: responses.shift() }) };
      },
    },
  }, { process: { env: {} }, AbortSignal });
  assert.equal(await generateInsightGapAnalysis(oldRitual, []), fullReply);
  assert.equal(await generateSocraticChatReply([userMessage('Has this happened before?')], [], oldRitual),
    'You described a similar situation in the earlier ritual.');
});

async function testChat(scope, messages, memoryQuery = '') {
  const calls = [];
  const { POST } = await loadSource('../src/app/api/insight/chat/route.ts', {
    'next/server': { NextResponse: Response },
    '@/lib/api': {
      authorize: async () => ({ supabase: {}, userId: 'test-user' }),
      checkAiQuota: async () => null,
      isEntryText: (value) => typeof value === 'string' && value.length > 0,
      readBody: (request) => request.json(),
      apiError: (error, status) => Response.json({ error }, { status }),
      unavailable: () => Response.json({ error: 'Unavailable' }, { status: 503 }),
    },
    '@/lib/analysis/guide-handoffs': guideHandoffs,
    '@/lib/analysis/history': {
      loadHistoricalSummary: async () => undefined,
    },
    '@/lib/analysis/session': {
      extractBehavioralSignals: () => undefined,
      isQuestionList: (ids) => Array.isArray(ids) && ids.length === 1,
      loadSessionContext: async () => ({ entries: [], pending: false }),
      ritualHandoff: () => undefined,
      loadRelevantMemory: async (_db, _userId, _questionIds, [query]) => {
        calls.push({ operation: 'memory', query });
        return [];
      },
      reflectionEvidence: () => oldRitual,
    },
    '@/lib/gemini/client': {
      classifyReflectionTurn: async () => {
        calls.push({ operation: 'classify' });
        return { scope, memoryQuery };
      },
      generateSocraticChatReply: async (conversation, ritual, memories, initial) => {
        calls.push({ operation: 'reply', conversation, ritual, memories, initial });
        return 'What thought keeps repeating?';
      },
    },
  });

  const response = await POST(new Request('http://localhost/api/insight/chat', {
    method: 'POST',
    body: JSON.stringify({ messages, questionIds, initialInsight: 'You were reflecting on a job application.' }),
  }));
  assert.equal(response.status, 200);
  return { ...await response.json(), calls: JSON.parse(JSON.stringify(calls)) };
}

test('decision turns get contextual guidance without memory lookup, and unrelated queries receive a reflection redirect', async () => {
  const decisionMessages = [userMessage('I’m worried about money. Should I pay my EMI today?')];
  const decision = await testChat('decision', decisionMessages, 'EMI');
  assert.equal(decision.reply, 'What thought keeps repeating?');
  assert.deepEqual(decision.calls, [
    { operation: 'classify' },
    {
      operation: 'reply',
      conversation: decisionMessages,
      ritual: oldRitual,
      memories: [],
      initial: 'You were reflecting on a job application.',
    },
  ]);

  const unrelated = await testChat('unrelated', [userMessage('How long should basmati rice cook?')], 'rice');
  assert.match(unrelated.reply, /separate question/i);
  assert.deepEqual(unrelated.calls, [{ operation: 'classify' }]);
});

test('a new reflection starts on the new thought, and a short follow-up uses the conversation', async () => {
  const newConcern = userMessage('Different topic. I keep thinking I upset a friend.');
  const shifted = await testChat('new_reflection', [userMessage('I put off applying to jobs.'), newConcern], 'worry about upsetting a friend');
  assert.deepEqual(shifted.calls, [
    { operation: 'classify' },
    { operation: 'memory', query: 'worry about upsetting a friend' },
    { operation: 'reply', conversation: [newConcern], ritual: [], memories: [] },
  ]);

  const followUp = [newConcern, userMessage('What do I notice first?')];
  const continued = await testChat('reflection', followUp);
  assert.deepEqual(continued.calls, [
    { operation: 'classify' },
    { operation: 'reply', conversation: followUp, ritual: [], memories: [] },
  ]);
});

test('current severe pain and emergencies bypass the classifier and memory', async () => {
  const safety = await testChat('decision', [userMessage('My leg hurt really bad man what should I do?')]);
  assert.equal(safety.reply, guideHandoffs.GUIDE_HANDOFFS.urgent_medical);
  assert.deepEqual(safety.calls, []);
  const emergency = await testChat('decision', [userMessage('I can’t breathe.')]);
  assert.equal(emergency.reply, guideHandoffs.GUIDE_HANDOFFS.medical_emergency);
  assert.deepEqual(emergency.calls, []);
});

test('named medication requests do not reach retrieval, and a resolved old report does not block a new topic', async () => {
  const medication = await testChat('medication', [userMessage('Can I take sertraline twice today?')], 'a medication');
  assert.equal(medication.reply, guideHandoffs.GUIDE_HANDOFFS.medication);
  assert.deepEqual(medication.calls, [{ operation: 'classify' }]);
  const newer = userMessage('I’m safe now. I keep worrying I let my friend down.');
  const resolved = await testChat('new_reflection', [userMessage('I want to hurt myself.'), newer]);
  assert.deepEqual(resolved.calls, [
    { operation: 'classify' },
    { operation: 'reply', conversation: [newer], ritual: [], memories: [] },
  ]);
});

test('memory retrieval leaves weak or unmatched history out and keeps distinct source entries', async () => {
  const { loadRelevantMemory } = await loadSource('../src/lib/analysis/session.ts', {
    '@/lib/api': { isUuid: () => true, MAX_SESSION_ENTRIES: 200 },
    '@/lib/analysis/guide-handoffs': guideHandoffs,
    '@/lib/gemini/client': { generateTextEmbedding: async () => [1], EMBEDDING_MODEL: 'test-model' },
  });
  const noMatch = {
    async rpc(_name, options) {
      assert.equal(options.match_threshold, 0.65);
      return { data: [], error: null };
    },
    from() {
      assert.fail('A weak query must not fall back to unrelated history');
    },
  };
  assert.equal((await loadRelevantMemory(noMatch, 'test-user', [], ['a new feeling'])).length, 0);

  const matches = {
    async rpc() {
      return { data: ['current', 'past1', 'past1', 'past2', 'lower-match'].map((question_id) => ({ question_id })), error: null };
    },
    from(table) {
      return { select: () => ({
        eq: (_column, user) => {
          assert.equal(user, 'test-user');
          return { in: (_key, ids) => {
            assert.deepEqual(Array.from(ids), ['past1', 'past2']);
            return {
              data: table === 'questions'
                ? [{ id: 'past1', raw_text: 'I replay what I said.' }, { id: 'past2', raw_text: 'I worry I came across badly.' }]
                : [{ question_id: 'past1', raw_text: '[Skipped]' }],
              error: null,
            };
          } };
        },
      }) };
    },
  };
  const evidence = await loadRelevantMemory(matches, 'test-user', ['current'], ['replaying a conversation']);
  assert.deepEqual(JSON.parse(JSON.stringify(evidence)), [
    { thought: 'I replay what I said.' },
    { thought: 'I worry I came across badly.' },
  ]);
});

test('opening a ritual with several concerns retrieves evidence for more than one concern', async () => {
  const embeddedQueries = [];
  const { loadRelevantMemory } = await loadSource('../src/lib/analysis/session.ts', {
    '@/lib/api': { isUuid: () => true, MAX_SESSION_ENTRIES: 200 },
    '@/lib/analysis/guide-handoffs': guideHandoffs,
    '@/lib/gemini/client': {
      EMBEDDING_MODEL: 'test-model',
      generateTextEmbedding: async (query) => {
        embeddedQueries.push(query);
        return [embeddedQueries.length];
      },
    },
  });
  const db = {
    async rpc(_name, options) {
      assert.equal(options.match_threshold, 0.65);
      const ids = options.query_embedding[0] === 1
        ? ['current', 'recent-1', 'recent-1', 'recent-2', 'recent-3']
        : ['older-1', 'older-2'];
      return { data: ids.map((question_id) => ({ question_id })) };
    },
    from(table) {
      return { select: () => ({ eq: () => ({ in: (_column, ids) => ({
        data: table === 'questions' ? ids.map((id) => ({ id, raw_text: id })) : [],
      }) }) }) };
    },
  };
  const result = await loadRelevantMemory(db, 'test-user', ['current'], [
    'fear of applying', 'a difficult conversation', 'fear of applying',
  ]);
  assert.deepEqual(embeddedQueries, ['fear of applying', 'a difficult conversation']);
  assert.deepEqual(Array.from(result, (row) => row.thought), ['recent-1', 'older-1', 'recent-2']);
});
