import { isUuid, MAX_SESSION_ENTRIES, type ServerDatabase } from '@/lib/api';
import { directSafetyHandoff } from '@/lib/analysis/guide-handoffs';
import { EMBEDDING_MODEL, extractQuestionAnalysis, generateTextEmbedding } from '@/lib/gemini/client';
import type { AnswerDeltas, ExtractedAnswerAnalysis, ExtractedQuestionAnalysis, ReflectionEvidence } from '@/types/selfhaul';

export interface SessionExtraction extends ExtractedQuestionAnalysis {
  user_response_answer: string | null;
  answer_analysis: ExtractedAnswerAnalysis | null;
  deltas: AnswerDeltas | null;
}

interface StoredAnalysis {
  id: string;
  question_id: string;
  analysis_json: ExtractedQuestionAnalysis;
  embedding_model: string | null;
}

export interface StoredQuestion {
  id: string;
  raw_text: string;
  rephrased_text: string | null;
}

export async function findQuestion(db: ServerDatabase, userId: string, questionId: string) {
  const { data, error } = await db.from('questions').select('id, raw_text, rephrased_text')
    .eq('user_id', userId).eq('id', questionId).maybeSingle();
  if (error) throw new Error('Could not load question');
  return data as StoredQuestion | null;
}

export async function findAnalysis(db: ServerDatabase, userId: string, questionId: string) {
  const { data, error } = await db.from('question_analysis').select('id, question_id, analysis_json, embedding_model')
    .eq('user_id', userId).eq('question_id', questionId).order('created_at', { ascending: false })
    .order('id', { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error('Could not load analysis');
  return data as StoredAnalysis | null;
}

export async function prepareQuestionAnalysis(
  db: ServerDatabase, userId: string, question: StoredQuestion, existing: StoredAnalysis | null,
) {
  const analysis = existing?.analysis_json ?? await extractQuestionAnalysis(question.raw_text, question.id);
  if (existing?.embedding_model === EMBEDDING_MODEL) return analysis;

  const text = [analysis.stated_concern ?? question.raw_text, analysis.core_concern].filter(Boolean).join(' ');
  const embedding = await generateTextEmbedding(text);
  if (!existing || embedding) {
    const values = { analysis_json: analysis, embedding, embedding_model: embedding ? EMBEDDING_MODEL : null };
    const result = existing
      ? await db.from('question_analysis').update(values).eq('id', existing.id).is('embedding_model', null)
      : await db.from('question_analysis').upsert({
        id: question.id, user_id: userId, question_id: question.id, ...values,
      }, { onConflict: 'id', ignoreDuplicates: true });
    if (result.error) throw new Error('Could not save analysis');
  }
  return analysis;
}

export function ritualHandoff(entries: SessionExtraction[]) {
  const handoffs = entries.flatMap((entry) =>
    [entry.input?.raw_text, entry.user_response_answer].map((text) => text ? directSafetyHandoff(text) : undefined));
  return handoffs.find((handoff) => handoff === 'medical_emergency' || handoff === 'immediate_danger' ||
    handoff === 'safety_risk') ?? handoffs.find(Boolean);
}

export function isQuestionList(value: unknown): value is string[] {
  return Array.isArray(value) && value.length > 0 && value.length <= MAX_SESSION_ENTRIES &&
    value.every(isUuid);
}

interface QuestionWithAnswer extends StoredQuestion {
  answers: StoredAnswer | StoredAnswer[] | null;
}

interface StoredAnswer {
  raw_text: string;
  answer_analysis: ExtractedAnswerAnalysis | null;
  deltas: AnswerDeltas | null;
}

export async function loadSessionContext(db: ServerDatabase, userId: string, questionIds: string[]) {
  const [{ data: questions, error: questionsError }, { data: analyses, error: analysesError }] = await Promise.all([
    db.from('questions').select('id, raw_text, rephrased_text, answers(raw_text, answer_analysis, deltas)')
      .eq('user_id', userId).in('id', questionIds),
    db.from('question_analysis').select('question_id, analysis_json')
      .eq('user_id', userId).in('question_id', questionIds)
      .order('created_at', { ascending: false }).order('id', { ascending: false }),
  ]);
  if (questionsError || analysesError) throw new Error('Could not load session analysis');
  const byQuestion = new Map<string, ExtractedQuestionAnalysis>();
  for (const row of analyses ?? []) {
    if (!byQuestion.has(row.question_id)) byQuestion.set(row.question_id, row.analysis_json);
  }

  let pending = (questions?.length ?? 0) !== new Set(questionIds).size;
  const entries = ((questions ?? []) as QuestionWithAnswer[]).map((question): SessionExtraction => {
    const analysis = byQuestion.get(question.id);
    const answer = Array.isArray(question.answers) ? question.answers[0] : question.answers;
    const writtenAnswer = answer?.raw_text && answer.raw_text !== '[Skipped]' ? answer.raw_text : null;
    if (!analysis || (writtenAnswer && !answer?.answer_analysis)) pending = true;

    return {
      ...analysis,
      input: { raw_text: question.raw_text, entry_id: question.id, timestamp: analysis?.input?.timestamp ?? '' },
      user_response_answer: writtenAnswer,
      answer_analysis: answer?.answer_analysis ?? null,
      deltas: answer?.deltas ?? null,
    };
  });
  return { entries, pending };
}

function compactHints(entry: SessionExtraction): ReflectionEvidence['hints'] | undefined {
  const hints: NonNullable<ReflectionEvidence['hints']> = {};
  if (entry.primary_emotion) hints.primaryEmotion = entry.primary_emotion;
  if (typeof entry.emotion_intensity === 'number') hints.emotionIntensity = entry.emotion_intensity;
  if (entry.cognitive_distortions?.length) hints.cognitiveDistortions = entry.cognitive_distortions;
  if (entry.agency_score != null) hints.agencyScore = entry.agency_score;
  if (entry.locus_of_control) hints.locusOfControl = entry.locus_of_control;
  if (entry.action_orientation) hints.actionOrientation = entry.action_orientation;
  if (entry.ownership_score != null) hints.ownershipScore = entry.ownership_score;
  if (entry.self_talk_valence) hints.selfTalkValence = entry.self_talk_valence;
  if (entry.coping_response) hints.copingResponse = entry.coping_response;
  if (entry.evidence_explicit?.length) hints.doubtEvidence = entry.evidence_explicit;
  if (entry.answer_analysis?.answer_summary) hints.answerSummary = entry.answer_analysis.answer_summary;
  if (entry.answer_analysis?.evidence_explicit?.length) hints.answerEvidence = entry.answer_analysis.evidence_explicit;
  if (entry.deltas) {
    const deltas: Partial<AnswerDeltas> = {};
    for (const [key, value] of Object.entries(entry.deltas) as [keyof AnswerDeltas, AnswerDeltas[keyof AnswerDeltas]][]) {
      if (value != null) (deltas as Record<string, unknown>)[key] = value;
    }
    if (Object.keys(deltas).length) hints.deltas = deltas;
  }
  return Object.keys(hints).length ? hints : undefined;
}

export function reflectionEvidence(entries: SessionExtraction[]): ReflectionEvidence[] {
  return entries.flatMap((entry) => {
    const thought = entry.input?.raw_text;
    if (!thought) return [];
    const hints = compactHints(entry);
    const createdAt = entry.input?.timestamp || undefined;
    return [{
      thought,
      answer: entry.user_response_answer ?? undefined,
      ...(createdAt ? { createdAt } : {}),
      ...(hints ? { hints } : {}),
    }];
  });
}

export async function loadMemoryRevision(db: ServerDatabase, userId: string) {
  const { data, error } = await db.from('user_ai_state').select('deletion_revision').eq('user_id', userId).maybeSingle();
  if (error) throw new Error('Could not load reflection memory state');
  return data?.deletion_revision ?? 0;
}

export type MemoryRetrievalStatus =
  | 'matched'
  | 'empty'
  | 'embedding_failed'
  | 'db_failed'
  | 'timeout';

export interface MemoryRetrievalTelemetry {
  source: 'insight' | 'chat' | 'unknown';
  status: MemoryRetrievalStatus;
  durationMs: number;
  queryCount: number;
  candidateCount: number;
  embeddingFailures: number;
  dbFailures: number;
  selectedIds: string[];
  similarities: Record<string, number>;
  empty: boolean;
  timedOut: boolean;
}

export interface LoadMemoryOptions {
  source?: 'insight' | 'chat';
  timeoutMs?: number;
  onTelemetry?: (telemetry: MemoryRetrievalTelemetry) => void;
}

interface MatchRow {
  question_id: string;
  analysis_json?: ExtractedQuestionAnalysis | null;
  similarity?: number | null;
}

function logMemoryTelemetry(telemetry: MemoryRetrievalTelemetry) {
  globalThis.console?.info?.('[Self-Haul RAG]', JSON.stringify(telemetry));
}

export async function retrieveRelevantMemory(
  db: ServerDatabase,
  userId: string,
  currentIds: string[],
  queries: string[],
  options: LoadMemoryOptions = {},
): Promise<{ memories: ReflectionEvidence[]; telemetry: MemoryRetrievalTelemetry }> {
  const startedAt = Date.now();
  const source = options.source ?? 'unknown';
  const memoryLimit = 3;
  const perConcernLimit = 2;
  const current = new Set(currentIds);
  const distinctQueries = [...new Set(queries.map((query) => query.trim()).filter(Boolean))].slice(0, memoryLimit);

  let settled = false;
  let lastTelemetry: MemoryRetrievalTelemetry | undefined;

  const emit = (partial: Omit<MemoryRetrievalTelemetry, 'source' | 'durationMs' | 'queryCount'>) => {
    if (settled) return lastTelemetry!;
    settled = true;
    const telemetry: MemoryRetrievalTelemetry = {
      source,
      durationMs: Date.now() - startedAt,
      queryCount: distinctQueries.length,
      ...partial,
    };
    lastTelemetry = telemetry;
    if (options.onTelemetry) options.onTelemetry(telemetry);
    logMemoryTelemetry(telemetry);
    return telemetry;
  };

  if (!distinctQueries.length) {
    const telemetry = emit({
      status: 'empty',
      candidateCount: 0,
      embeddingFailures: 0,
      dbFailures: 0,
      selectedIds: [],
      similarities: {},
      empty: true,
      timedOut: false,
    });
    return { memories: [], telemetry };
  }

  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  const run = async (): Promise<{ memories: ReflectionEvidence[]; telemetry: MemoryRetrievalTelemetry }> => {
    const analysisById = new Map<string, ExtractedQuestionAnalysis>();
    const similarityById = new Map<string, number>();
    let candidateCount = 0;
    let embeddingFailures = 0;
    let dbFailures = 0;

    const matches = await Promise.all(distinctQueries.map(async (query) => {
      const embedding = await generateTextEmbedding(query);
      if (!embedding) {
        embeddingFailures++;
        return [];
      }
      if (settled) return [];
      const { data, error } = await db.rpc('match_question_analysis', {
        query_embedding: embedding, match_threshold: 0.65, match_count: 12,
      });
      if (error || !Array.isArray(data)) {
        dbFailures++;
        return [];
      }
      candidateCount += data.length;

      const seen = new Set<string>();
      const orderedIds: string[] = [];
      for (const row of data as MatchRow[]) {
        const id = row.question_id;
        if (!id || current.has(id)) continue;
        if (typeof row.similarity === 'number' && Number.isFinite(row.similarity)) {
          const prev = similarityById.get(id);
          if (prev === undefined || row.similarity > prev) similarityById.set(id, row.similarity);
        }
        if (row.analysis_json && !analysisById.has(id)) {
          analysisById.set(id, row.analysis_json);
        }
        if (!seen.has(id)) {
          seen.add(id);
          orderedIds.push(id);
        }
      }
      return orderedIds;
    }));

    if (settled) return { memories: [], telemetry: lastTelemetry! };

    const ranked = new Set<string>();
    for (let rank = 0; rank < perConcernLimit; rank++) {
      for (const group of matches) {
        if (rank < group.length) ranked.add(group[rank]);
      }
    }
    const ids = [...ranked].slice(0, memoryLimit);
    if (!ids.length) {
      const status: MemoryRetrievalStatus = dbFailures > 0
        ? 'db_failed'
        : embeddingFailures > 0
          ? 'embedding_failed'
          : 'empty';
      const telemetry = emit({
        status,
        candidateCount,
        embeddingFailures,
        dbFailures,
        selectedIds: [],
        similarities: {},
        empty: true,
        timedOut: false,
      });
      return { memories: [], telemetry };
    }

    const [{ data: questions, error: questionsError }, { data: answers, error: answersError }] = await Promise.all([
      db.from('questions').select('id, raw_text, created_at').eq('user_id', userId).in('id', ids),
      db.from('answers').select('question_id, raw_text, answer_analysis, deltas').eq('user_id', userId).in('question_id', ids),
    ]);
    if (settled) return { memories: [], telemetry: lastTelemetry! };
    if (questionsError || answersError) {
      dbFailures++;
      const telemetry = emit({
        status: 'db_failed',
        candidateCount,
        embeddingFailures,
        dbFailures,
        selectedIds: [],
        similarities: {},
        empty: true,
        timedOut: false,
      });
      return { memories: [], telemetry };
    }

    const questionsById = new Map((questions ?? []).map((question) => [
      question.id,
      { rawText: question.raw_text as string, createdAt: (question as { created_at?: string }).created_at },
    ]));
    const answersById = new Map((answers ?? []).map((answer) => [
      answer.question_id,
      answer as StoredAnswer & { question_id: string },
    ]));

    const selectedIds: string[] = [];
    const similarities: Record<string, number> = {};
    const memories = ids.flatMap((id): ReflectionEvidence[] => {
      const row = questionsById.get(id);
      if (!row?.rawText || directSafetyHandoff(row.rawText)) return [];
      const answerRow = answersById.get(id);
      const rawAnswer = answerRow?.raw_text;
      const safeAnswer = !rawAnswer || rawAnswer === '[Skipped]' || directSafetyHandoff(rawAnswer)
        ? undefined
        : rawAnswer;

      const analysis = analysisById.get(id);
      const hints = (analysis || (safeAnswer && (answerRow?.answer_analysis || answerRow?.deltas)))
        ? compactHints({
          ...(analysis ?? {}),
          input: { raw_text: row.rawText, entry_id: id, timestamp: row.createdAt ?? '' },
          user_response_answer: safeAnswer ?? null,
          answer_analysis: safeAnswer ? (answerRow?.answer_analysis ?? null) : null,
          deltas: safeAnswer ? (answerRow?.deltas ?? null) : null,
        })
        : undefined;

      selectedIds.push(id);
      const sim = similarityById.get(id);
      if (sim !== undefined) similarities[id] = Math.round(sim * 10000) / 10000;

      return [{
        thought: row.rawText,
        ...(safeAnswer ? { answer: safeAnswer } : {}),
        ...(row.createdAt ? { createdAt: row.createdAt } : {}),
        ...(hints ? { hints } : {}),
      }];
    });

    const telemetry = emit({
      status: memories.length > 0 ? 'matched' : 'empty',
      candidateCount,
      embeddingFailures,
      dbFailures,
      selectedIds,
      similarities,
      empty: memories.length === 0,
      timedOut: false,
    });
    return { memories, telemetry };
  };

  if (options.timeoutMs && options.timeoutMs > 0) {
    try {
      return await Promise.race([
        run(),
        new Promise<{ memories: ReflectionEvidence[]; telemetry: MemoryRetrievalTelemetry }>((resolve) => {
          timeoutHandle = setTimeout(() => {
            const telemetry = emit({
              status: 'timeout',
              candidateCount: 0,
              embeddingFailures: 0,
              dbFailures: 0,
              selectedIds: [],
              similarities: {},
              empty: true,
              timedOut: true,
            });
            resolve({ memories: [], telemetry });
          }, options.timeoutMs);
        }),
      ]);
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
    }
  }

  return run();
}

export async function loadRelevantMemory(
  db: ServerDatabase,
  userId: string,
  currentIds: string[],
  queries: string[],
  options: LoadMemoryOptions = {},
): Promise<ReflectionEvidence[]> {
  const { memories } = await retrieveRelevantMemory(db, userId, currentIds, queries, options);
  return memories;
}
