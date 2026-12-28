import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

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

const guideHandoffs = await loadSource('../src/lib/analysis/guide-handoffs.ts', {});
const { validateQuestionAnalysis, validateAnswerAnalysis } = await loadSource('../src/lib/gemini/client.ts', {
  '@/lib/analysis/guide-handoffs': guideHandoffs,
  '@google/genai': { GoogleGenAI: class {} },
}, { process: { env: {} }, AbortSignal });

const { summarizeHistoricalTrends, formatAreaSnapshotSummary } = await loadSource('../src/lib/analysis/history.ts', {
  '@/lib/analysis/guide-handoffs': guideHandoffs,
});

const { computeBehavioralRelevance, extractBehavioralSignals } = await loadSource('../src/lib/analysis/session.ts', {
  '@/lib/api': { isUuid: () => true, MAX_SESSION_ENTRIES: 200 },
  '@/lib/analysis/guide-handoffs': guideHandoffs,
  '@/lib/gemini/client': { EMBEDDING_MODEL: 'gemini-embedding-001', generateTextEmbedding: async () => null },
});

test('Phase 4: extraction validators enforce null discipline, reject malformed payloads, and keep legacy compatibility', () => {
  // Completely malformed inputs
  assert.equal(validateQuestionAnalysis(null, 'raw'), null);
  assert.equal(validateQuestionAnalysis([], 'raw'), null);
  assert.equal(validateQuestionAnalysis({}, 'raw'), null);
  assert.equal(validateAnswerAnalysis(null), null);
  assert.equal(validateAnswerAnalysis({ agency_score: 5 }), null); // missing answer_summary

  // Out-of-range scores and unknown enums become null (never fabricated)
  const q = validateQuestionAnalysis({
    life_domain: 'invalid_domain',
    stated_concern: 'Putting off an application',
    primary_emotion: 'made_up_emotion',
    agency_score: 99,
    ownership_score: -5,
    overall_intensity: 1.7,
    locus_of_control: 'cosmic',
    coping_response: 'magic',
    cognitive_distortions: ['catastrophizing', '', 123],
    evidence_paraphrased: ['put off applying'],
    hopelessness_or_self_harm_language: 'yes',
  }, 'I put off applying', 'entry-1');

  assert.ok(q);
  assert.equal(q.life_domain, undefined);
  assert.equal(q.primary_emotion, undefined);
  assert.equal(q.agency_score, null);
  assert.equal(q.ownership_score, null);
  assert.equal(q.overall_intensity, undefined);
  assert.equal(q.locus_of_control, null);
  assert.equal(q.coping_response, null);
  assert.equal(q.hopelessness_or_self_harm_language, null);
  assert.deepEqual(Array.from(q.cognitive_distortions), ['catastrophizing']);
  assert.deepEqual(Array.from(q.evidence_paraphrased), ['put off applying']);
  assert.deepEqual(Array.from(q.evidence_explicit), ['put off applying']);

  // Legacy evidence_explicit still maps cleanly
  const legacyQ = validateQuestionAnalysis({
    stated_concern: 'Legacy doubt',
    agency_score: 4,
    evidence_explicit: ['legacy paraphrase'],
  }, 'Legacy doubt');
  assert.ok(legacyQ);
  assert.deepEqual(Array.from(legacyQ.evidence_paraphrased), ['legacy paraphrase']);

  // Answer validator rejects out-of-range ordinals/scores
  const a = validateAnswerAnalysis({
    answer_summary: 'Start small today.',
    agency_score: 12,
    locus_of_control: 5,
    action_orientation: 3,
    ownership_score: 7,
    emotional_intensity: 4,
    self_talk_valence: 1,
    resolution_status: 1,
    coping_orientation: 1,
    engaged_with_prompt: true,
    evidence_paraphrased: ['start small'],
  });
  assert.ok(a);
  assert.equal(a.agency_score, null);
  assert.equal(a.locus_of_control, null);
  assert.equal(a.action_orientation, null);
  assert.equal(a.ownership_score, 7);
  assert.deepEqual(Array.from(a.evidence_paraphrased), ['start small']);
});

test('Phase 2 hardening: sparse signals are damped and healthy behaviours rank well for healthy queries', () => {
  const sparseQuery = extractBehavioralSignals({ primary_emotion: 'fear' });
  const sparseScore = computeBehavioralRelevance(sparseQuery, { primary_emotion: 'fear' });
  assert.ok(sparseScore !== null && sparseScore < 0.25, `Sparse single-emotion score should be damped (<0.25), got ${sparseScore}`);

  const healthyQuery = extractBehavioralSignals({
    primary_emotion: 'fear',
    coping_response: 'problem-focused',
    action_orientation: 'action-taken',
    locus_of_control: 'internal',
  });
  const healthyCandScore = computeBehavioralRelevance(healthyQuery, {
    primary_emotion: 'sadness',
    coping_response: 'problem-focused',
    action_orientation: 'action-taken',
    locus_of_control: 'internal',
  });
  const avoidantCandScore = computeBehavioralRelevance(healthyQuery, {
    primary_emotion: 'fear',
    coping_response: 'avoidant',
    action_orientation: 'rumination-only',
    locus_of_control: 'external',
  });
  assert.ok(healthyCandScore > 0.7 && healthyCandScore > avoidantCandScore);
});

test('Phase 3: historical aggregation detects cross-domain patterns, improvement, regression, healthy thinking, and separates advice deltas', () => {
  // Empty history
  assert.equal(summarizeHistoricalTrends([]), undefined);

  // Recurring negative patterns across DIFFERENT life domains + fictional-advice gap kept separate
  const crossDomain = summarizeHistoricalTrends([
    {
      questionId: 'q1', sessionId: 's1', rawText: 'Delayed job app', createdAt: '2026-09-01T00:00:00Z',
      analysis: {
        life_domain: 'career', agency_score: 3, ownership_score: 3, overall_intensity: 0.8,
        coping_response: 'avoidant', action_orientation: 'rumination-only',
        cognitive_distortions: ['catastrophizing'], resolution_status: 'unresolved',
      },
      answerText: 'Send it anyway.',
      deltas: { agency_delta: 5, coping_delta: 2, ownership_delta: 4, locus_delta: null, action_delta: null, intensity_delta: null, self_talk_delta: null, resolution_delta: null, action_specificity: 2, engaged_with_prompt: true },
    },
    {
      questionId: 'q2', sessionId: 's2', rawText: 'Postponed doctor visit', createdAt: '2026-10-01T00:00:00Z',
      analysis: {
        life_domain: 'health', agency_score: 3, ownership_score: 3, overall_intensity: 0.7,
        coping_response: 'avoidant', action_orientation: 'rumination-only',
        cognitive_distortions: ['catastrophizing'], resolution_status: 'unresolved',
      },
      answerText: 'Book it today.',
      deltas: { agency_delta: 4, coping_delta: 2, ownership_delta: 3, locus_delta: null, action_delta: null, intensity_delta: null, self_talk_delta: null, resolution_delta: null, action_specificity: 2, engaged_with_prompt: true },
    },
  ]);
  assert.ok(crossDomain);
  assert.equal(crossDomain.acrossSessionTrends.direction, 'stable'); // NOT improving just because advice delta was +4.5!
  assert.equal(crossDomain.withinSessionAdviceGap.note, 'fictional_advice_perspective_only');
  assert.equal(crossDomain.withinSessionAdviceGap.avgAgencyDelta, 4.5);
  assert.equal(crossDomain.withinSessionAdviceGap.contradictionCount, 2);
  const avoidant = crossDomain.recurringPatterns.find((p) => p.signal === 'avoidant coping');
  assert.ok(avoidant && avoidant.crossDomain === true && avoidant.count === 2);

  // Genuine positive behavioural change across sessions
  const improving = summarizeHistoricalTrends([
    {
      questionId: 'p1', sessionId: 's1', rawText: 'Stalled on app', createdAt: '2026-09-01T00:00:00Z',
      analysis: { life_domain: 'career', agency_score: 2, ownership_score: 3, overall_intensity: 0.8 },
    },
    {
      questionId: 'p2', sessionId: 's2', rawText: 'Applied to 3 roles despite fear', createdAt: '2026-10-15T00:00:00Z',
      analysis: { life_domain: 'career', agency_score: 7, ownership_score: 8, overall_intensity: 0.4, coping_response: 'problem-focused', action_orientation: 'action-taken' },
    },
  ]);
  assert.equal(improving.acrossSessionTrends.direction, 'improving');
  assert.equal(improving.acrossSessionTrends.agencyChange.delta, 5);

  // Genuine regression across sessions
  const regressing = summarizeHistoricalTrends([
    {
      questionId: 'r1', sessionId: 's1', rawText: 'Sent resume', createdAt: '2026-09-01T00:00:00Z',
      analysis: { life_domain: 'career', agency_score: 8, ownership_score: 8 },
    },
    {
      questionId: 'r2', sessionId: 's2', rawText: 'Stopped applying', createdAt: '2026-10-15T00:00:00Z',
      analysis: { life_domain: 'career', agency_score: 3, ownership_score: 3 },
    },
  ]);
  assert.equal(regressing.acrossSessionTrends.direction, 'regressing');

  // Healthy thinking without forced negative interpretations
  const healthy = summarizeHistoricalTrends([
    {
      questionId: 'h1', sessionId: 's1', rawText: 'Planned weekend practice', createdAt: '2026-09-01T00:00:00Z',
      analysis: { life_domain: 'career', agency_score: 8, coping_response: 'problem-focused', action_orientation: 'action-taken' },
    },
    {
      questionId: 'h2', sessionId: 's2', rawText: 'Followed up with mentor', createdAt: '2026-09-10T00:00:00Z',
      analysis: { life_domain: 'career', agency_score: 9, coping_response: 'problem-focused', action_orientation: 'action-taken' },
    },
  ]);
  assert.equal(healthy.recurringPatterns[0].signal, 'problem-focused action');
  assert.equal(healthy.unresolvedCount, 0);

  // Area snapshot formatter summarizes multiple entries instead of overwriting with single latest entry
  const snapshotText = formatAreaSnapshotSummary('career', [
    { questionId: 'a1', sessionId: 's1', rawText: 'First entry', createdAt: '2026-09-01T00:00:00Z', analysis: { life_domain: 'career', agency_score: 3, coping_response: 'avoidant' } },
    { questionId: 'a2', sessionId: 's2', rawText: 'Second entry', createdAt: '2026-10-01T00:00:00Z', analysis: { life_domain: 'career', agency_score: 7, coping_response: 'problem-focused' } },
  ]);
  assert.ok(snapshotText.includes('2 entries across 2 sessions'));
  assert.ok(snapshotText.includes('Across-session doubt agency: 3 -> 7 (improving)'));
});
