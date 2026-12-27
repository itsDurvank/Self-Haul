import { NextResponse } from 'next/server';
import { apiError, authorize, isEntryText, isUuid, MAX_SESSION_ENTRIES, readBody, unavailable } from '@/lib/api';

interface SavedQuestion {
  id: string;
  raw_text: string;
  rephrased_text: string | null;
  session_id: string | null;
  created_at: string;
  answers: { raw_text: string }[] | { raw_text: string } | null;
}

export async function GET(req: Request) {
  try {
    const auth = await authorize(req.headers.get('x-self-haul-account') ?? undefined);
    if (auth.error) return auth.error;

    const questions: SavedQuestion[] = [];
    const pageSize = 500;
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await auth.supabase
        .from('questions')
        .select('id, raw_text, rephrased_text, session_id, created_at, answers(raw_text)')
        .eq('user_id', auth.userId)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .range(offset, offset + pageSize - 1);
      if (error) return unavailable('load sessions');
      questions.push(...((data ?? []) as SavedQuestion[]));
      if (!data || data.length < pageSize) break;
    }

    const sessions = new Map<string, {
      sessionId: string;
      dateIso: string;
      entries: { id: string; question: string; rephrasedText: string | null; answer: string | null; skipped: boolean }[];
    }>();
    let legacySession = '';
    let lastLegacyTime = 0;

    for (const question of questions) {
      const timestamp = new Date(question.created_at).getTime();
      if (!question.session_id) {
        if (!legacySession || lastLegacyTime - timestamp > 45 * 60_000) legacySession = 'legacy-' + question.id;
        lastLegacyTime = timestamp;
      }

      const sessionId = question.session_id ?? legacySession;
      let session = sessions.get(sessionId);
      if (!session) {
        session = { sessionId, dateIso: question.created_at, entries: [] };
        sessions.set(sessionId, session);
      }

      const answer = Array.isArray(question.answers) ? question.answers[0]?.raw_text : question.answers?.raw_text;
      session.entries.push({
        id: question.id,
        question: question.raw_text,
        rephrasedText: question.rephrased_text,
        answer: answer && answer !== '[Skipped]' ? answer : null,
        skipped: answer === '[Skipped]',
      });
    }

    return NextResponse.json({ sessions: Array.from(sessions.values()) }, {
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch {
    return unavailable('load sessions');
  }
}

export async function POST(req: Request) {
  try {
    const body = await readBody(req, 12_000_000);
    const questions = body?.questions;
    if (!isUuid(body?.sessionId) || !Array.isArray(questions) || !questions.length || questions.length > MAX_SESSION_ENTRIES) {
      return apiError('A valid session and at least one question are required.', 400);
    }

    const entries = [];
    for (const entry of questions) {
      if (!entry || !isUuid(entry.id) || !isEntryText(entry.text) ||
          (entry.answer != null && !isEntryText(entry.answer))) {
        return apiError('A question or answer is invalid.', 400);
      }
      entries.push({ id: entry.id, text: entry.text, answer: entry.answer ?? null, skipped: entry.skipped === true });
    }

    const auth = await authorize(body?.userId);
    if (auth.error) return auth.error;
    const { error } = await auth.supabase.rpc('save_ritual', { p_session_id: body?.sessionId, p_entries: entries });
    if (error?.code === 'PT410') return apiError('This session was deleted.', 410);
    if (error?.code === 'PGRST202') {
      return NextResponse.json({
        code: 'sessions_schema_missing',
        error: 'Sessions needs a database update. Keep this tab open so you can retry after the update.',
      }, { status: 503 });
    }
    if (error) return unavailable('save session');
    return NextResponse.json({ success: true, sessionId: body?.sessionId });
  } catch {
    return unavailable('save session');
  }
}

export async function DELETE(req: Request) {
  try {
    const body = await readBody(req);
    const sessionId = body?.sessionId;
    const legacyIds = body?.questionIds;
    const isLegacy = typeof sessionId === 'string' && sessionId.startsWith('legacy-');
    if (!isUuid(sessionId) && !(isLegacy && Array.isArray(legacyIds) && legacyIds.length &&
      legacyIds.length <= 1000 && legacyIds.every(isUuid))) {
      return apiError('A valid session is required.', 400);
    }

    const auth = await authorize(body?.userId);
    if (auth.error) return auth.error;
    const { error } = await auth.supabase.rpc('delete_ritual', {
      p_session_id: isLegacy ? null : sessionId,
      p_legacy_ids: isLegacy ? legacyIds : [],
    });
    if (error) return unavailable('delete session');
    return NextResponse.json({ success: true });
  } catch {
    return unavailable('delete session');
  }
}
