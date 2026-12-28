import { NextResponse } from 'next/server';
import { apiError, authorize, checkAiQuota, isEntryText, readBody, unavailable } from '@/lib/api';
import { directSafetyHandoff, GUIDE_HANDOFFS, isGuideHandoff } from '@/lib/analysis/guide-handoffs';
import { loadHistoricalSummary } from '@/lib/analysis/history';
import {
  extractBehavioralSignals,
  isQuestionList,
  loadRelevantMemory,
  loadSessionContext,
  ritualHandoff,
  reflectionEvidence,
} from '@/lib/analysis/session';
import { classifyReflectionTurn, generateSocraticChatReply } from '@/lib/gemini/client';
import type { ReflectionMessage } from '@/types/selfhaul';

function isMessage(value: unknown): value is ReflectionMessage {
  if (!value || typeof value !== 'object' || !('role' in value) || !('content' in value)) return false;
  return (value.role === 'user' || value.role === 'assistant') && isEntryText(value.content);
}

export const maxDuration = 60;

export async function POST(req: Request) {
  try {
    const body = await readBody(req, 300_000);
    const messages = body?.messages;
    const questionIds = body?.questionIds;
    const initialInsight = body?.initialInsight;
    if (!isQuestionList(questionIds) || !Array.isArray(messages) || !messages.length ||
        messages.length > 20 || !messages.every(isMessage) || messages.at(-1)?.role !== 'user' ||
        (initialInsight != null && !isEntryText(initialInsight))) {
      return apiError('A valid ritual and chat message are required.', 400);
    }

    const auth = await authorize(body?.userId);
    if (auth.error) return auth.error;
    const { supabase, userId } = auth;
    const handoff = directSafetyHandoff(messages[messages.length - 1].content);
    if (handoff) return NextResponse.json({ reply: GUIDE_HANDOFFS[handoff] });

    const quotaError = await checkAiQuota(supabase);
    if (quotaError) return quotaError;

    const { scope, memoryQuery } = await classifyReflectionTurn(messages);
    if (isGuideHandoff(scope)) return NextResponse.json({ reply: GUIDE_HANDOFFS[scope] });
    if (scope === 'decision') {
      return NextResponse.json({
        reply: 'Try writing the choice in one sentence, then write the thought or feeling that keeps coming back. Seeing them separately may help you notice which part keeps pulling you into the same loop.',
      });
    }

    const context = scope === 'ritual' ? await loadSessionContext(supabase, userId, questionIds) : undefined;
    const ritualSafety = context && ritualHandoff(context.entries);
    if (ritualSafety) return NextResponse.json({ reply: GUIDE_HANDOFFS[ritualSafety] });
    if (context?.pending) return apiError('This ritual is still being analyzed. Try again shortly.', 409);
    const behavioralSignals = context?.entries.length
      ? [extractBehavioralSignals(context.entries[context.entries.length - 1])]
      : undefined;
    const [memories, historicalSummary] = await Promise.all([
      memoryQuery
        ? loadRelevantMemory(supabase, userId, questionIds, [memoryQuery], {
          source: 'chat',
          timeoutMs: 2_500,
          ...(behavioralSignals ? { behavioralSignals } : {}),
        })
        : Promise.resolve([]),
      scope === 'ritual' ? loadHistoricalSummary(supabase, userId, questionIds) : Promise.resolve(undefined),
    ]);
    const reply = await generateSocraticChatReply(
      scope === 'new_reflection' ? messages.slice(-1) : messages,
      context ? reflectionEvidence(context.entries) : [],
      memories,
      scope === 'ritual' && typeof initialInsight === 'string' ? initialInsight : undefined,
      historicalSummary,
    );
    return NextResponse.json({ reply });
  } catch (err) {
    console.warn('Self-Haul insight chat failed:', err instanceof Error ? err.message : 'unknown-error');
    return unavailable('generate insight reply');
  }
}
