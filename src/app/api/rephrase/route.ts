import { NextResponse } from 'next/server';
import { apiError, authorize, checkAiQuota, isUuid, readBody, unavailable } from '@/lib/api';
import { directSafetyHandoff, isGuideHandoff } from '@/lib/analysis/guide-handoffs';
import { findQuestion } from '@/lib/analysis/session';
import { classifyReflectionTurn, FICTIONAL_CHARACTER_NAMES, isInvalidDoubtOrNonInquiry, rephraseDoubtToThirdPerson } from '@/lib/gemini/client';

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

    let rephrasedText = question.raw_text;
    let isFallback = false;
    if (!isInvalidDoubtOrNonInquiry(question.raw_text)) {
      const quotaError = await checkAiQuota(auth.supabase);
      if (quotaError) return quotaError;

      // Exclude character names and brief settings already used in this session.
      const { data: currentRow } = await auth.supabase
        .from('questions')
        .select('session_id')
        .eq('id', question.id)
        .eq('user_id', auth.userId)
        .maybeSingle();
      const sessionId = currentRow?.session_id as string | null | undefined;
      const sessionRows = sessionId
        ? (await auth.supabase
          .from('questions')
          .select('rephrased_text')
          .eq('user_id', auth.userId)
          .eq('session_id', sessionId)
          .not('rephrased_text', 'is', null)).data
        : [];
      const existingScenes = (sessionRows ?? [])
        .map((row) => (row as { rephrased_text?: string | null }).rephrased_text ?? '')
        .filter(Boolean);
      const excludedNames = FICTIONAL_CHARACTER_NAMES.filter((name) =>
        existingScenes.some((text) => new RegExp(`\\b${name}\\b`, 'i').test(text)),
      );
      const excludedSettings = existingScenes
        .map((text) => text.split(/[.!?]/)[0]?.trim())
        .filter((s): s is string => Boolean(s));

      const characterName = typeof body?.characterName === 'string' ? body.characterName.trim().slice(0, 32) : undefined;
      const jobHint = typeof body?.jobHint === 'string' ? body.jobHint.trim().slice(0, 64) : undefined;

      const [{ scope }, generated] = await Promise.all([
        classifyReflectionTurn([{ role: 'user', content: question.raw_text }], false),
        rephraseDoubtToThirdPerson(question.raw_text, { characterName, jobHint, excludedNames, excludedSettings }),
      ]);
      if (isGuideHandoff(scope)) return NextResponse.json({ handoff: scope });
      rephrasedText = generated.text;
      isFallback = generated.isFallback;
    }

    // Do not persist fallbacks so retries can generate a real reviewed scene later.
    if (isFallback) {
      return NextResponse.json({ rephrasedText, isFallback: true });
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
