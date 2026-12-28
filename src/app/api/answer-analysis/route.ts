import { NextResponse } from 'next/server';
import { apiError, authorize, checkAiQuota, isUuid, readBody, unavailable } from '@/lib/api';
import { directSafetyHandoff } from '@/lib/analysis/guide-handoffs';
import { formatAreaSnapshotSummary, type HistoricalRecord } from '@/lib/analysis/history';
import { findAnalysis, findQuestion } from '@/lib/analysis/session';
import { EMBEDDING_MODEL, extractAnswerAnalysis, generateTextEmbedding } from '@/lib/gemini/client';
import { computeDeltas } from '@/lib/analysis/math';

export async function POST(req: Request) {
  try {
    const body = await readBody(req);
    const questionId = body?.questionId;
    if (!isUuid(questionId)) return apiError('A valid question is required.', 400);
    const auth = await authorize(body?.userId);
    if (auth.error) return auth.error;
    const { supabase, userId } = auth;

    const [question, analysis, answerResult] = await Promise.all([
      findQuestion(supabase, userId, questionId),
      findAnalysis(supabase, userId, questionId),
      supabase.from('answers').select('raw_text, answer_analysis').eq('user_id', userId)
        .eq('question_id', questionId).maybeSingle(),
    ]);
    if (answerResult.error) return unavailable('load answer');
    const answer = answerResult.data;
    if (!question || !answer) return apiError('The saved answer is required.', 404);
    if (answer.raw_text === '[Skipped]' || answer.answer_analysis ||
        directSafetyHandoff(question.raw_text) || directSafetyHandoff(answer.raw_text)) {
      return NextResponse.json({ success: true });
    }
    if (!analysis) return apiError('The question is still being analyzed.', 409);

    const quotaError = await checkAiQuota(supabase);
    if (quotaError) return quotaError;
    const result = await extractAnswerAnalysis(analysis.analysis_json, question.rephrased_text ?? question.raw_text, answer.raw_text);
    const deltas = computeDeltas(analysis.analysis_json, result);
    const { data: saved, error } = await supabase.from('answers').update({ answer_analysis: result, deltas })
      .eq('user_id', userId).eq('question_id', questionId).eq('raw_text', answer.raw_text)
      .is('answer_analysis', null).select('id').maybeSingle();
    if (error) return unavailable('save answer analysis');
    if (saved) {
      const concern = analysis.analysis_json.stated_concern ?? question.raw_text;
      const text = [concern, analysis.analysis_json.core_concern, 'Answer advice: ' + result.answer_summary]
        .filter(Boolean).join(' ');
      const vector = await generateTextEmbedding(text);
      if (vector) {
        const { error: embedError } = await supabase.from('question_analysis')
          .update({ embedding: vector, embedding_model: EMBEDDING_MODEL }).eq('id', analysis.id).eq('user_id', userId);
        if (embedError) console.warn('Self-Haul answer embedding update failed');
      }

      const domain = analysis.analysis_json.life_domain ?? 'other';
      const { data: domainAnalyses } = await supabase
        .from('question_analysis')
        .select('question_id, analysis_json')
        .eq('user_id', userId)
        .filter('analysis_json->>life_domain', 'eq', domain);
      const domainIds = [...new Set((domainAnalyses ?? []).map((row) => row.question_id as string))];
      let snapshotSummary = formatAreaSnapshotSummary(domain, [{
        questionId,
        rawText: question.raw_text,
        analysis: analysis.analysis_json,
        answerText: answer.raw_text,
        answerAnalysis: result,
        deltas,
      }]);
      if (domainIds.length) {
        const [{ data: domainQuestions }, { data: domainAnswers }] = await Promise.all([
          supabase.from('questions').select('id, session_id, raw_text, created_at').eq('user_id', userId).in('id', domainIds),
          supabase.from('answers').select('question_id, raw_text, answer_analysis, deltas').eq('user_id', userId).in('question_id', domainIds),
        ]);
        const aByQ = new Map((domainAnalyses ?? []).map((r) => [r.question_id as string, r.analysis_json]));
        const ansByQ = new Map((domainAnswers ?? []).map((r) => [r.question_id as string, r]));
        const domainRecords: HistoricalRecord[] = (domainQuestions ?? []).map((q) => {
          const ans = ansByQ.get(q.id as string);
          return {
            questionId: q.id as string,
            sessionId: (q as { session_id?: string | null }).session_id ?? null,
            rawText: q.raw_text as string,
            createdAt: (q as { created_at?: string | null }).created_at ?? null,
            analysis: aByQ.get(q.id as string) ?? null,
            answerText: ans?.raw_text ?? null,
            answerAnalysis: ans?.answer_analysis ?? null,
            deltas: ans?.deltas ?? null,
          };
        });
        snapshotSummary = formatAreaSnapshotSummary(domain, domainRecords);
      }
      const { error: memoryError } = await supabase.rpc('save_ritual_memory', {
        p_question_ids: [questionId],
        p_life_domain: domain,
        p_summary: snapshotSummary,
      });
      if (memoryError) console.warn('Self-Haul area snapshot update failed');
    }

    return NextResponse.json({ success: true });
  } catch {
    return unavailable('analyze answer');
  }
}
