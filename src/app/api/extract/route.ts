import { NextResponse } from 'next/server';
import { apiError, authorize, checkAiQuota, isUuid, readBody, unavailable } from '@/lib/api';
import { directSafetyHandoff } from '@/lib/analysis/guide-handoffs';
import { findAnalysis, findQuestion, prepareQuestionAnalysis } from '@/lib/analysis/session';
import { EMBEDDING_MODEL } from '@/lib/gemini/client';

export async function POST(req: Request) {
  try {
    const body = await readBody(req);
    const questionId = body?.questionId;
    if (!isUuid(questionId)) return apiError('A valid question is required.', 400);
    const auth = await authorize(body?.userId);
    if (auth.error) return auth.error;

    const question = await findQuestion(auth.supabase, auth.userId, questionId);
    if (!question) return apiError('Question not found.', 404);
    if (directSafetyHandoff(question.raw_text)) return NextResponse.json({ success: true });
    const existing = await findAnalysis(auth.supabase, auth.userId, questionId);
    if (existing?.embedding_model === EMBEDDING_MODEL) {
      return NextResponse.json({ success: true });
    }
    if (!question.rephrased_text) return apiError('The entry is still being prepared.', 409);

    const quotaError = await checkAiQuota(auth.supabase);
    if (quotaError) return quotaError;
    await prepareQuestionAnalysis(auth.supabase, auth.userId, question, existing);
    return NextResponse.json({ success: true });
  } catch {
    return unavailable('analyze question');
  }
}
