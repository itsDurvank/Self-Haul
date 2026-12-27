import { NextResponse } from 'next/server';
import { apiError, authorize, checkAiQuota, isUuid, readBody, unavailable } from '@/lib/api';
import { directSafetyHandoff, isGuideHandoff } from '@/lib/analysis/guide-handoffs';
import { findQuestion } from '@/lib/analysis/session';
import { classifyReflectionTurn, isInvalidDoubtOrNonInquiry, rephraseDoubtToThirdPerson } from '@/lib/gemini/client';

export const maxDuration = 60;

export async function POST(req: Request) {
  try {
    const body = await readBody(req);
    const questionId = body?.questionId;
    if (!isUuid(questionId)) return apiError('A valid question is required.', 400);
    const auth = await authorize(body?.userId);
    if (auth.error) return auth.error;

    const question = await findQuestion(auth.supabase, auth.userId, questionId);
    if (!question) return apiError('Question not found.', 404);
    const handoff = directSafetyHandoff(question.raw_text);
    if (handoff) return NextResponse.json({ handoff });
    if (question.rephrased_text) return NextResponse.json({ rephrasedText: question.rephrased_text });

    // Reuse a previously rephrased identical doubt for this user so re-testing is instant.
    const { data: pastMatch } = await auth.supabase
      .from('questions')
      .select('rephrased_text')
      .eq('user_id', auth.userId)
      .eq('raw_text', question.raw_text)
      .not('rephrased_text', 'is', null)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();

    let rephrasedText = pastMatch?.rephrased_text ?? question.raw_text;
    if (!pastMatch?.rephrased_text && !isInvalidDoubtOrNonInquiry(question.raw_text)) {
      const quotaError = await checkAiQuota(auth.supabase);
      if (quotaError) return quotaError;
      const [{ scope }, generated] = await Promise.all([
        classifyReflectionTurn([{ role: 'user', content: question.raw_text }], false),
        rephraseDoubtToThirdPerson(question.raw_text),
      ]);
      if (isGuideHandoff(scope)) return NextResponse.json({ handoff: scope });
      rephrasedText = generated;
    }

    const { data, error } = await auth.supabase.from('questions').update({ rephrased_text: rephrasedText })
      .eq('user_id', auth.userId).eq('id', question.id).is('rephrased_text', null)
      .select('rephrased_text').maybeSingle();
    if (error) return unavailable('save rephrased question');
    if (data) return NextResponse.json({ rephrasedText: data.rephrased_text });

    const saved = await findQuestion(auth.supabase, auth.userId, question.id);
    if (saved?.rephrased_text) return NextResponse.json({ rephrasedText: saved.rephrased_text });
    return apiError('Question not found.', 404);
  } catch (err) {
    console.warn('Self-Haul rephrase failed:', err instanceof Error ? err.message : 'unknown-error');
    return unavailable('rephrase question');
  }
}
