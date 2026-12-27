import { NextResponse } from 'next/server';
import { apiError, authorize, isEntryText, isUuid, readBody, unavailable } from '@/lib/api';

export async function POST(req: Request) {
  try {
    const body = await readBody(req);
    if (!isEntryText(body?.rawText) || (body?.questionId !== undefined && !isUuid(body.questionId)) ||
        (body?.sessionId !== undefined && !isUuid(body.sessionId))) {
      return apiError('A valid question is required.', 400);
    }
    const auth = await authorize(body.userId);
    if (auth.error) return auth.error;

    const questionId = body.questionId ?? crypto.randomUUID();
    const { error } = await auth.supabase.rpc('save_ritual', {
      p_session_id: body.sessionId ?? crypto.randomUUID(),
      p_entries: [{ id: questionId, text: body.rawText }],
    });
    if (error?.code === 'PT410') return apiError('This session was deleted.', 410);
    if (error) return unavailable('save question');
    return NextResponse.json({ success: true, questionId });
  } catch {
    return unavailable('save question');
  }
}
