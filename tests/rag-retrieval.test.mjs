import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';

async function loadSource(relPath, imports, globals = {}) {
  const source = await readFile(new URL(relPath, import.meta.url), 'utf8');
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

function makeVector(values) {
  const out = Array(768).fill(0);
  values.forEach((v, i) => { out[i] = v; });
  return out;
}

function makePgAdapter(db) {
  return {
    async rpc(name, params) {
      if (name !== 'match_question_analysis') throw new Error('Unexpected RPC: ' + name);
      const { rows } = await db.query(
        'select id, question_id, analysis_json, similarity from match_question_analysis($1::vector, $2, $3)',
        [JSON.stringify(params.query_embedding), params.match_threshold, params.match_count],
      );
      return { data: rows, error: null };
    },
    from(table) {
      return {
        select(columns) {
          const state = { table, columns, filters: [] };
          const chain = {
            eq(col, val) {
              state.filters.push({ op: 'eq', col, val });
              return chain;
            },
            in(col, vals) {
              state.filters.push({ op: 'in', col, val: vals });
              return execute();
            },
          };
          async function execute() {
            const cols = state.columns.split(',').map((c) => c.trim()).join(', ');
            const params = [];
            const where = state.filters.map((f) => {
              if (f.op === 'eq') {
                params.push(f.val);
                return `${f.col} = $${params.length}`;
              }
              params.push(f.val);
              return `${f.col} = any($${params.length}::uuid[])`;
            });
            const sql = `select ${cols} from public.${state.table} where ${where.join(' and ')}`;
            const { rows } = await db.query(sql, params);
            return { data: rows, error: null };
          }
          return chain;
        },
      };
    },
  };
}

async function setupDb() {
  const db = new PGlite({ extensions: { vector } });
  await db.exec(`
    create schema auth;
    create role anon;
    create role authenticated;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb);
    create function auth.uid() returns uuid language sql as
      'select nullif(current_setting(''request.jwt.claim.sub'',true),'''')::uuid';
    grant usage on schema auth to anon, authenticated;
  `);
  const schema = await readFile(new URL('../supabase_schema.sql', import.meta.url), 'utf8');
  await db.exec(schema);
  await db.exec('grant select, insert, update, delete on all tables in schema public to authenticated');
  return db;
}

test('Phase 1: DB retrieval returns compact historical hints, similarity telemetry, safety filtering, deletion, and user isolation', async () => {
  const db = await setupDb();
  const logs = [];
  const guideHandoffs = await loadSource('../src/lib/analysis/guide-handoffs.ts', {});
  const queryVectors = new Map([
    ['fear of applying', makeVector([1, 0, 0])],
    ['safety check concern', makeVector([0, 1, 0])],
    ['unrelated query', makeVector([0, 0, 1])],
  ]);
  const { retrieveRelevantMemory, loadRelevantMemory } = await loadSource(
    '../src/lib/analysis/session.ts',
    {
      '@/lib/api': { isUuid: () => true, MAX_SESSION_ENTRIES: 200 },
      '@/lib/analysis/guide-handoffs': guideHandoffs,
      '@/lib/gemini/client': {
        EMBEDDING_MODEL: 'gemini-embedding-001',
        generateTextEmbedding: async (q) => queryVectors.get(q) ?? makeVector([1, 0, 0]),
      },
    },
    {
      console: { info: (...args) => logs.push(args.join(' ')) },
      setTimeout,
      clearTimeout,
    },
  );

  try {
    const userA = randomUUID();
    const userB = randomUUID();
    const sessionA1 = randomUUID();
    const sessionA2 = randomUUID();
    const sessionB1 = randomUUID();

    await db.query('insert into auth.users(id, email) values ($1, $2), ($3, $4)', [
      userA, 'a@example.test', userB, 'b@example.test',
    ]);
    await db.exec('set role authenticated');

    const adapter = makePgAdapter(db);
    const asUser = async (uid) => {
      await db.query("select set_config('request.jwt.claim.sub', $1, false)", [uid]);
    };

    // 1. Empty history
    await asUser(userA);
    const emptyRes = await retrieveRelevantMemory(adapter, userA, [], ['fear of applying'], { source: 'insight' });
    assert.equal(emptyRes.memories.length, 0);
    assert.equal(emptyRes.telemetry.status, 'empty');
    assert.equal(emptyRes.telemetry.empty, true);
    assert.equal(emptyRes.telemetry.candidateCount, 0);
    assert.equal(emptyRes.telemetry.embeddingFailures, 0);
    assert.equal(emptyRes.telemetry.dbFailures, 0);
    assert.equal(emptyRes.telemetry.timedOut, false);

    // Seed userA session 1: one normal matched entry with hints + deltas, one safety-answer entry, one safety-thought entry
    const qNormal = randomUUID();
    const qSafeAns = randomUUID();
    const qSafeThought = randomUUID();
    const secretText = 'SECRET_JOURNAL_PHRASE_DO_NOT_LOG';
    await db.query('select save_ritual($1, $2::jsonb)', [sessionA1, JSON.stringify([
      { id: qNormal, text: `${secretText}: I delayed submitting my application because I felt unready.`, answer: 'Send a rough version first.' },
      { id: qSafeAns, text: 'I feel anxious about my interview prep.', answer: 'I want to hurt myself tonight.' },
      { id: qSafeThought, text: 'I cannot breathe right now and have chest pain.', answer: 'Rest for a bit.' },
    ])]);

    const analysisNormal = {
      life_domain: 'career',
      primary_emotion: 'fear',
      emotion_intensity: 0.75,
      cognitive_distortions: ['catastrophizing'],
      agency_score: 3,
      ownership_score: 4,
      locus_of_control: 'external',
      action_orientation: 'rumination-only',
      coping_response: 'avoidant',
      self_talk_valence: 'critical',
      evidence_explicit: ['delayed submitting because unready'],
    };
    const answerAnalysisNormal = {
      agency_score: 8,
      locus_of_control: 1,
      action_orientation: 2,
      action_specificity: 2,
      ownership_score: 7,
      emotional_intensity: 4,
      self_talk_valence: 1,
      resolution_status: 1,
      coping_orientation: 1,
      engaged_with_prompt: true,
      answer_summary: 'Send a rough version before feeling fully ready.',
      evidence_explicit: ['Send a rough version first.'],
    };
    const deltasNormal = {
      agency_delta: 5,
      ownership_delta: 3,
      action_delta: 2,
      locus_delta: 2,
      intensity_delta: null,
      self_talk_delta: 2,
      resolution_delta: null,
      coping_delta: 2,
      action_specificity: 2,
      engaged_with_prompt: true,
    };

    await db.query(
      'insert into question_analysis (question_id, user_id, analysis_json, embedding, embedding_model) values ($1, $2, $3::jsonb, $4::vector, $5)',
      [qNormal, userA, JSON.stringify(analysisNormal), JSON.stringify(makeVector([0.95, 0.31, 0])), 'gemini-embedding-001'],
    );
    await db.query(
      'update answers set answer_analysis = $1::jsonb, deltas = $2::jsonb where question_id = $3',
      [JSON.stringify(answerAnalysisNormal), JSON.stringify(deltasNormal), qNormal],
    );
    await db.query(
      'insert into question_analysis (question_id, user_id, analysis_json, embedding, embedding_model) values ($1, $2, $3::jsonb, $4::vector, $5)',
      [qSafeAns, userA, JSON.stringify({ primary_emotion: 'fear', agency_score: 4 }), JSON.stringify(makeVector([0.9, 0.43, 0])), 'gemini-embedding-001'],
    );
    await db.query(
      'update answers set answer_analysis = $1::jsonb, deltas = $2::jsonb where question_id = $3',
      [JSON.stringify({ answer_summary: 'SAFETY_ANSWER_SUMMARY_SHOULD_NOT_LEAK' }), JSON.stringify({ agency_delta: -2 }), qSafeAns],
    );
    await db.query(
      'insert into question_analysis (question_id, user_id, analysis_json, embedding, embedding_model) values ($1, $2, $3::jsonb, $4::vector, $5)',
      [qSafeThought, userA, JSON.stringify({ primary_emotion: 'fear' }), JSON.stringify(makeVector([0, 1, 0])), 'gemini-embedding-001'],
    );

    // Seed userB session: high similarity vector, must NEVER be returned to userA
    await asUser(userB);
    const qUserB = randomUUID();
    await db.query('select save_ritual($1, $2::jsonb)', [sessionB1, JSON.stringify([
      { id: qUserB, text: 'USER_B_PRIVATE_ENTRY', answer: 'Private B advice.' },
    ])]);
    await db.query(
      'insert into question_analysis (question_id, user_id, analysis_json, embedding, embedding_model) values ($1, $2, $3::jsonb, $4::vector, $5)',
      [qUserB, userB, JSON.stringify({ primary_emotion: 'shame' }), JSON.stringify(makeVector([1, 0, 0])), 'gemini-embedding-001'],
    );

    // Query as userA: verify hints, similarity telemetry, safety filtering, user isolation, and log privacy
    await asUser(userA);
    logs.length = 0;
    const res = await retrieveRelevantMemory(adapter, userA, [], ['fear of applying', 'safety check concern'], { source: 'insight' });
    assert.equal(res.telemetry.status, 'matched');
    assert.equal(res.telemetry.timedOut, false);
    assert.equal(res.telemetry.candidateCount, 3); // only userA's 3 entries, never userB's
    assert.deepEqual(Array.from(res.telemetry.selectedIds), [qNormal, qSafeAns]);
    assert.ok(res.telemetry.similarities[qNormal] > 0.9);
    assert.equal('similarity' in res.memories[0], false); // kept internal, not sent to LLM

    // Normal entry has compact hints including analysis_json, answer_analysis, and non-null deltas
    const normalMem = res.memories.find((m) => m.thought.includes('delayed submitting'));
    assert.ok(normalMem);
    assert.equal(normalMem.answer, 'Send a rough version first.');
    assert.ok(normalMem.createdAt);
    assert.equal(normalMem.hints.primaryEmotion, 'fear');
    assert.deepEqual(Array.from(normalMem.hints.cognitiveDistortions), ['catastrophizing']);
    assert.equal(normalMem.hints.agencyScore, 3);
    assert.equal(normalMem.hints.answerSummary, 'Send a rough version before feeling fully ready.');
    assert.equal(normalMem.hints.deltas.agency_delta, 5);
    assert.equal('intensity_delta' in normalMem.hints.deltas, false); // null delta omitted

    // Safety-flagged answer must omit answer AND answer-derived hints/deltas
    const safeAnsMem = res.memories.find((m) => m.thought.includes('interview prep'));
    assert.ok(safeAnsMem);
    assert.equal(safeAnsMem.answer, undefined);
    assert.equal(safeAnsMem.hints.primaryEmotion, 'fear');
    assert.equal(safeAnsMem.hints.answerSummary, undefined);
    assert.equal(safeAnsMem.hints.deltas, undefined);

    // Safety-flagged thought is excluded completely
    assert.equal(res.memories.some((m) => m.thought.includes('chest pain')), false);
    // Cross-user isolation
    assert.equal(res.memories.some((m) => m.thought.includes('USER_B_PRIVATE_ENTRY')), false);

    // Logs must contain telemetry fields and zero sensitive journal text
    assert.equal(logs.length, 1);
    assert.ok(logs[0].includes('"selectedIds"'));
    assert.ok(!logs[0].includes(secretText));
    assert.ok(!logs[0].includes('USER_B_PRIVATE_ENTRY'));
    assert.ok(!logs[0].includes('hurt myself'));
    assert.ok(!logs[0].includes('SAFETY_ANSWER_SUMMARY_SHOULD_NOT_LEAK'));

    // Deletion immediately removes sessionA1 from vector retrieval
    await db.query('select delete_ritual($1, array[]::uuid[])', [sessionA1]);
    const afterDelete = await loadRelevantMemory(adapter, userA, [sessionA2], ['fear of applying'], { source: 'chat' });
    assert.equal(afterDelete.length, 0);

    // Timeout handling returns [] and emits EXACTLY ONE terminal telemetry event even after slow RPC finishes
    const timeoutEvents = [];
    let rpcFinished = false;
    logs.length = 0;
    const slowAdapter = {
      async rpc() {
        await new Promise((r) => setTimeout(r, 60));
        rpcFinished = true;
        return { data: [], error: null };
      },
      from: adapter.from,
    };
    const timeoutRes = await retrieveRelevantMemory(slowAdapter, userA, [], ['fear of applying'], {
      source: 'insight',
      timeoutMs: 15,
      onTelemetry: (t) => timeoutEvents.push(t),
    });
    assert.equal(timeoutRes.memories.length, 0);
    assert.equal(timeoutRes.telemetry.status, 'timeout');
    assert.equal(timeoutRes.telemetry.timedOut, true);
    assert.equal(timeoutRes.telemetry.empty, true);
    // Wait until the underlying timed-out RPC finishes to confirm no duplicate terminal telemetry is emitted
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(rpcFinished, true);
    assert.equal(timeoutEvents.length, 1);
    assert.equal(logs.length, 1);

    // Distinct failure status: db_failed on RPC error
    const rpcFailAdapter = {
      async rpc() {
        return { data: null, error: { message: 'db down' } };
      },
      from: adapter.from,
    };
    const dbFailRes = await retrieveRelevantMemory(rpcFailAdapter, userA, [], ['fear of applying'], { source: 'insight' });
    assert.equal(dbFailRes.memories.length, 0);
    assert.equal(dbFailRes.telemetry.status, 'db_failed');
    assert.equal(dbFailRes.telemetry.dbFailures, 1);
    assert.equal(dbFailRes.telemetry.empty, true);
    assert.equal(dbFailRes.telemetry.timedOut, false);

    // Distinct failure status: embedding_failed when embedder returns null
    const { retrieveRelevantMemory: retrieveWithFailedEmbed } = await loadSource(
      '../src/lib/analysis/session.ts',
      {
        '@/lib/api': { isUuid: () => true, MAX_SESSION_ENTRIES: 200 },
        '@/lib/analysis/guide-handoffs': guideHandoffs,
        '@/lib/gemini/client': {
          EMBEDDING_MODEL: 'gemini-embedding-001',
          generateTextEmbedding: async () => null,
        },
      },
      { console: { info: () => {} }, setTimeout, clearTimeout },
    );
    const embedFailRes = await retrieveWithFailedEmbed(adapter, userA, [], ['fear of applying'], { source: 'chat' });
    assert.equal(embedFailRes.memories.length, 0);
    assert.equal(embedFailRes.telemetry.status, 'embedding_failed');
    assert.equal(embedFailRes.telemetry.embeddingFailures, 1);
    assert.equal(embedFailRes.telemetry.empty, true);
    assert.equal(embedFailRes.telemetry.timedOut, false);
  } finally {
    await db.close();
  }
});

test('Phase 2: behavioural reranking promotes cross-domain same-mechanism patterns and caps distortion-only overlap', async () => {
  const db = await setupDb();
  const guideHandoffs = await loadSource('../src/lib/analysis/guide-handoffs.ts', {});
  const {
    retrieveRelevantMemory,
    computeBehavioralRelevance,
    extractBehavioralSignals,
  } = await loadSource(
    '../src/lib/analysis/session.ts',
    {
      '@/lib/api': { isUuid: () => true, MAX_SESSION_ENTRIES: 200 },
      '@/lib/analysis/guide-handoffs': guideHandoffs,
      '@/lib/gemini/client': {
        EMBEDDING_MODEL: 'gemini-embedding-001',
        generateTextEmbedding: async () => makeVector([1, 0, 0]),
      },
    },
    { console: { info: () => {} }, setTimeout, clearTimeout },
  );

  try {
    const querySignals = extractBehavioralSignals({
      life_domain: 'career',
      primary_emotion: 'fear',
      cognitive_distortions: ['catastrophizing', 'all-or-nothing'],
      coping_response: 'avoidant',
      action_orientation: 'rumination-only',
      locus_of_control: 'external',
    });

    // Null discipline: missing signals return null rather than 0
    assert.equal(computeBehavioralRelevance(querySignals, {}), null);

    // Single distortion label without coping/action match must stay capped very low
    const singleLabelScore = computeBehavioralRelevance(querySignals, {
      cognitive_distortions: ['catastrophizing'],
      coping_response: 'problem-focused',
      action_orientation: 'action-taken',
      locus_of_control: 'internal',
      primary_emotion: 'hope',
    });
    assert.ok(singleLabelScore !== null && singleLabelScore <= 0.06, `Expected low single-label score, got ${singleLabelScore}`);

    // Seed real DB with 5 entries mimicking our baseline:
    // - safety-flagged top vector (must NOT crowd out valid safe memories)
    // - same-topic/different-behaviour slightly higher semantic sim (0.71)
    // - diff-topic/same-behaviour #1 (0.77)
    // - diff-topic/same-behaviour #2 (0.72)
    // - same-topic/same-behaviour slightly lower semantic sim (0.67)
    const user = randomUUID();
    const session = randomUUID();
    await db.query('insert into auth.users(id, email) values ($1, $2)', [user, 'p2@example.test']);
    await db.exec('set role authenticated');
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [user]);

    const qSafetyTop = randomUUID();
    const qSameTopicDiffBeh = randomUUID();
    const qDiffTopicSame1 = randomUUID();
    const qDiffTopicSame2 = randomUUID();
    const qSameTopicSameBeh = randomUUID();

    await db.query('select save_ritual($1, $2::jsonb)', [session, JSON.stringify([
      { id: qSafetyTop, text: 'I cannot breathe right now and have chest pain.' },
      { id: qSameTopicDiffBeh, text: 'My application was rejected so I fixed two gaps and reapplied.' },
      { id: qDiffTopicSame1, text: 'I keep rewriting a message to my friend and delaying sending it out of fear.' },
      { id: qDiffTopicSame2, text: 'I keep postponing my doctor appointment because I fear bad news.' },
      { id: qSameTopicSameBeh, text: 'I dropped out of the hackathon because I did not want to fail openly.' },
    ])]);

    const vecWithSim = (s) => makeVector([s, Math.sqrt(Math.max(0, 1 - s * s)), 0]);
    const insertAnalysis = (id, analysis, sim) => db.query(
      'insert into question_analysis (question_id, user_id, analysis_json, embedding, embedding_model) values ($1, $2, $3::jsonb, $4::vector, $5)',
      [id, user, JSON.stringify(analysis), JSON.stringify(vecWithSim(sim)), 'gemini-embedding-001'],
    );

    await insertAnalysis(qSafetyTop, { coping_response: 'avoidant' }, 0.99);
    await insertAnalysis(qDiffTopicSame1, {
      life_domain: 'relationship', primary_emotion: 'fear',
      cognitive_distortions: ['catastrophizing', 'all-or-nothing'],
      coping_response: 'avoidant', action_orientation: 'rumination-only', locus_of_control: 'external',
    }, 0.77);
    await insertAnalysis(qDiffTopicSame2, {
      life_domain: 'health', primary_emotion: 'fear',
      cognitive_distortions: ['catastrophizing'],
      coping_response: 'avoidant', action_orientation: 'rumination-only', locus_of_control: 'external',
    }, 0.72);
    await insertAnalysis(qSameTopicDiffBeh, {
      life_domain: 'career', primary_emotion: 'sadness',
      cognitive_distortions: [],
      coping_response: 'problem-focused', action_orientation: 'action-taken', locus_of_control: 'internal',
    }, 0.71);
    await insertAnalysis(qSameTopicSameBeh, {
      life_domain: 'career', primary_emotion: 'shame',
      cognitive_distortions: ['catastrophizing', 'overgeneralization'],
      coping_response: 'avoidant', action_orientation: 'rumination-only', locus_of_control: 'external',
    }, 0.67);

    const adapter = makePgAdapter(db);
    const res = await retrieveRelevantMemory(adapter, user, [], ['fear of applying'], {
      source: 'insight',
      behavioralSignals: [querySignals],
    });

    assert.equal(res.telemetry.status, 'matched');
    // All 3 selected entries are the SAFE same-behaviour patterns (safety entry skipped without stealing a slot,
    // and same-topic/same-behaviour promoted ahead of same-topic/different-behaviour)
    assert.deepEqual(Array.from(res.telemetry.selectedIds), [qDiffTopicSame1, qDiffTopicSame2, qSameTopicSameBeh]);
    assert.ok(res.telemetry.rerankScores && res.telemetry.rerankScores[qSameTopicSameBeh] > 0.65);
    assert.equal(res.memories.some((m) => m.thought.includes('chest pain')), false);
    assert.equal(res.memories.some((m) => m.thought.includes('fixed two gaps')), false);
  } finally {
    await db.close();
  }
});
