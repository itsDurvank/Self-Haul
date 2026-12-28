import { NextResponse } from 'next/server';
import { apiError, authorize, checkAiQuota, readBody, unavailable } from '@/lib/api';
import { GUIDE_HANDOFFS } from '@/lib/analysis/guide-handoffs';
import { isQuestionList, loadMemoryRevision, loadRelevantMemory, loadSessionContext, ritualHandoff, reflectionEvidence } from '@/lib/analysis/session';
import { generateInsightGapAnalysis, isGibberishOrShortNoise } from '@/lib/gemini/client';

export const maxDuration = 60;

export async function POST(req: Request) {
  try {
    const body = await readBody(req);
    const questionIds = body?.questionIds;
    if (!isQuestionList(questionIds)) return apiError('A valid ritual is required.', 400);
    const auth = await authorize(body?.userId);
    if (auth.error) return auth.error;
    const { supabase, userId } = auth;

    const { entries, pending } = await loadSessionContext(supabase, userId, questionIds);
    const handoff = ritualHandoff(entries);
    if (handoff) return NextResponse.json({ insightText: GUIDE_HANDOFFS[handoff] });
    if (pending) return apiError('This ritual is still being analyzed. Try again shortly.', 409);

    const relevant = entries.filter((entry) => entry.input && !isGibberishOrShortNoise(entry.input.raw_text));
    if (!relevant.length) {
      return NextResponse.json({ insightText: 'There is not enough detail in this ritual to generate an insight.' });
    }

    const quotaError = await checkAiQuota(supabase);
    if (quotaError) return quotaError;
    const recentIds = [...questionIds].reverse();
    const concernsById = new Map(relevant.map((entry) =>
      [entry.input?.entry_id, entry.stated_concern?.trim() || entry.input?.raw_text || '']));
    const concerns = recentIds.map((id) => concernsById.get(id) ?? '');
    const [deletionRevision, memories] = await Promise.all([
      loadMemoryRevision(supabase, userId),
      Promise.race([
        loadRelevantMemory(supabase, userId, questionIds, concerns),
        new Promise<[]>((resolve) => setTimeout(() => resolve([]), 2_500)),
      ]),
    ]);
    const rawInsight = await generateInsightGapAnalysis(reflectionEvidence(relevant), memories);
    const hasWrittenAnswer = relevant.some((entry) => Boolean(entry.user_response_answer?.trim()));
    const insightText = hasWrittenAnswer
      ? rawInsight
      : `You didn't answer the scenario questions this time, so I don't have your own advice to compare against yet — here's what stood out in your doubt:\n\n${rawInsight}`;

    const { error } = await supabase.rpc('save_ritual_memory', {
      p_question_ids: questionIds, p_life_domain: null, p_summary: insightText, p_revision: deletionRevision,
    });
    if (error) console.warn('Self-Haul summary update failed');
    return NextResponse.json({ insightText });
  } catch (err) {
    console.warn('Self-Haul insight failed:', err instanceof Error ? err.message : 'unknown-error');
    return unavailable('generate insight');
  }
}
