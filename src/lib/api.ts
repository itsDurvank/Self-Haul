import { NextResponse } from 'next/server';
import { createServerSupabaseClient } from '@/lib/supabase/server';
import { MAX_ENTRY_LENGTH } from '@/lib/entry-limits';

export const MAX_SESSION_ENTRIES = 200;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
}

export function isEntryText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= MAX_ENTRY_LENGTH && value.trim().length > 0;
}

export function apiError(message: string, status: number) {
  return NextResponse.json({ error: message }, { status });
}

export function unavailable(operation: string) {
  console.error('Self-Haul request failed', { operation });
  return apiError('The service is temporarily unavailable. Please try again.', 503);
}

export async function readBody(request: Request, maxBytes = 64_000): Promise<Record<string, unknown> | null> {
  const reader = request.body?.getReader();
  if (!reader) return null;

  let bytes = 0;
  let body = '';
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        return null;
      }
      body += decoder.decode(value, { stream: true });
    }
    const parsed: unknown = JSON.parse(body + decoder.decode());
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
  return null;
}

export async function authorize(expectedUserId?: unknown) {
  const supabase = await createServerSupabaseClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { error: apiError('Sign in to continue.', 401) } as const;
  if (expectedUserId !== undefined && expectedUserId !== user.id) {
    return { error: apiError('Your active account changed. Please try again.', 403) } as const;
  }
  return { supabase, userId: user.id } as const;
}

export type ServerDatabase = Awaited<ReturnType<typeof createServerSupabaseClient>>;

export async function checkAiQuota(supabase: ServerDatabase) {
  const { data, error } = await supabase.rpc('consume_ai_quota');
  if (error) return unavailable('check AI quota');
  if (!data) return apiError('Too many AI requests. Try again in a minute.', 429);
  return null;
}
