import { directSafetyHandoff } from '@/lib/analysis/guide-handoffs';
import type { ServerDatabase } from '@/lib/api';
import type { AnswerDeltas, ExtractedAnswerAnalysis, ExtractedQuestionAnalysis, HistoricalSummary } from '@/types/selfhaul';

export interface HistoricalRecord {
  questionId: string;
  sessionId?: string | null;
  rawText: string;
  createdAt?: string | null;
  analysis?: ExtractedQuestionAnalysis | null;
  answerText?: string | null;
  answerAnalysis?: ExtractedAnswerAnalysis | null;
  deltas?: AnswerDeltas | null;
}

function round1(value: number) {
  return Math.round(value * 10) / 10;
}

function average(values: number[]): number | null {
  if (!values.length) return null;
  return round1(values.reduce((sum, v) => sum + v, 0) / values.length);
}

function safeRecord(record: HistoricalRecord): boolean {
  return Boolean(record.rawText) && !directSafetyHandoff(record.rawText);
}

function safeAnswer(record: HistoricalRecord): boolean {
  return Boolean(record.answerText) && record.answerText !== '[Skipped]' && !directSafetyHandoff(record.answerText!);
}

/**
 * Pure deterministic aggregation of surviving historical entries.
 * Separates across-session changes in the user's own doubts from within-session
 * fictional-character advice deltas so advice is never mistaken for real-world change.
 * Preserves null discipline and skips safety-flagged records.
 */
export function summarizeHistoricalTrends(records: HistoricalRecord[]): HistoricalSummary | undefined {
  const safe = records.filter(safeRecord);
  if (!safe.length) return undefined;

  const toDateKey = (value: string | Date | null | undefined) => {
    if (!value) return '';
    return value instanceof Date ? value.toISOString() : String(value);
  };
  const sorted = [...safe].sort((a, b) => toDateKey(a.createdAt).localeCompare(toDateKey(b.createdAt)));
  const sessionKeys = new Set(sorted.map((r) => r.sessionId || r.questionId));
  const domainCounts: Record<string, number> = {};
  const patternCounts = new Map<string, { count: number; domains: Set<string> }>();
  let unresolvedCount = 0;

  const bumpPattern = (signal: string, domain: string) => {
    const existing = patternCounts.get(signal) ?? { count: 0, domains: new Set<string>() };
    existing.count++;
    existing.domains.add(domain);
    patternCounts.set(signal, existing);
  };

  for (const r of sorted) {
    const a = r.analysis;
    if (!a) continue;
    const domain = a.life_domain ?? 'other';
    domainCounts[domain] = (domainCounts[domain] ?? 0) + 1;
    if (a.resolution_status === 'unresolved') unresolvedCount++;
    if (a.coping_response === 'avoidant') bumpPattern('avoidant coping', domain);
    if (a.action_orientation === 'rumination-only') bumpPattern('rumination-only', domain);
    if (a.locus_of_control === 'external') bumpPattern('external locus', domain);
    if (a.self_talk_valence === 'critical') bumpPattern('critical self-talk', domain);
    if (a.coping_response === 'problem-focused' && a.action_orientation === 'action-taken') {
      bumpPattern('problem-focused action', domain);
    }
    for (const dist of a.cognitive_distortions ?? []) {
      const normalized = dist.trim().toLowerCase();
      if (normalized) bumpPattern(normalized, domain);
    }
  }

  const recurringPatterns = [...patternCounts.entries()]
    .filter(([, meta]) => meta.count >= 2)
    .sort((a, b) => b[1].count - a[1].count || b[1].domains.size - a[1].domains.size)
    .slice(0, 5)
    .map(([signal, meta]) => ({
      signal,
      count: meta.count,
      domains: [...meta.domains].sort(),
      crossDomain: meta.domains.size > 1,
    }));

  // Across-session trends compare earlier vs. recent halves of the user's OWN doubt scores
  // only when at least 2 distinct sessions exist (never uses fictional-advice scores).
  let acrossSessionTrends: HistoricalSummary['acrossSessionTrends'];
  if (sessionKeys.size >= 2 && sorted.length >= 2) {
    const mid = Math.floor(sorted.length / 2);
    const earlier = sorted.slice(0, mid);
    const recent = sorted.slice(mid);

    const compare = (getter: (r: HistoricalRecord) => number | null | undefined) => {
      const eVals = earlier.map(getter).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
      const rVals = recent.map(getter).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
      if (!eVals.length || !rVals.length) return undefined;
      const earlierAvg = average(eVals)!;
      const recentAvg = average(rVals)!;
      return { earlierAvg, recentAvg, delta: round1(recentAvg - earlierAvg) };
    };

    const agencyChange = compare((r) => r.analysis?.agency_score);
    const ownershipChange = compare((r) => r.analysis?.ownership_score);
    const intensityChange = compare((r) =>
      typeof r.analysis?.overall_intensity === 'number' ? round1(r.analysis.overall_intensity * 10) : null);

    let direction: NonNullable<HistoricalSummary['acrossSessionTrends']>['direction'] = 'insufficient_data';
    const directionalDeltas = [agencyChange?.delta, ownershipChange?.delta].filter((v): v is number => typeof v === 'number');
    if (directionalDeltas.length) {
      const avgShift = directionalDeltas.reduce((s, v) => s + v, 0) / directionalDeltas.length;
      if (avgShift >= 1.5) direction = 'improving';
      else if (avgShift <= -1.5) direction = 'regressing';
      else direction = 'stable';
    }

    acrossSessionTrends = {
      ...(agencyChange ? { agencyChange } : {}),
      ...(ownershipChange ? { ownershipChange } : {}),
      ...(intensityChange ? { intensityChange } : {}),
      direction,
    };
  } else {
    acrossSessionTrends = { direction: 'insufficient_data' };
  }

  // Within-session question->fictional-advice gap (explicitly separated from real-world change).
  const answeredWithDeltas = sorted.filter((r) => safeAnswer(r) && r.deltas);
  const agencyDeltas = answeredWithDeltas
    .map((r) => r.deltas?.agency_delta)
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  const contradictionCount = answeredWithDeltas.filter((r) => {
    const aDelta = r.deltas?.agency_delta;
    const cDelta = r.deltas?.coping_delta;
    return (typeof aDelta === 'number' && Math.abs(aDelta) >= 3) || (typeof cDelta === 'number' && Math.abs(cDelta) >= 2);
  }).length;

  return {
    totalEntries: safe.length,
    distinctSessions: sessionKeys.size,
    ...(Object.keys(domainCounts).length ? { lifeDomains: domainCounts } : {}),
    ...(recurringPatterns.length ? { recurringPatterns } : {}),
    acrossSessionTrends,
    ...(answeredWithDeltas.length
      ? {
        withinSessionAdviceGap: {
          answeredEntries: answeredWithDeltas.length,
          avgAgencyDelta: average(agencyDeltas),
          contradictionCount,
          note: 'fictional_advice_perspective_only',
        },
      }
      : {}),
    unresolvedCount,
  };
}

/**
 * Compact domain summary string stored in user_area_snapshots (replaces single-entry overwrite).
 */
export function formatAreaSnapshotSummary(domain: string, records: HistoricalRecord[]): string {
  const summary = summarizeHistoricalTrends(records);
  if (!summary) return `${domain}: no surviving entries`;
  const parts: string[] = [`${domain} (${summary.totalEntries} entries across ${summary.distinctSessions} sessions)`];
  if (summary.recurringPatterns?.length) {
    parts.push('Patterns: ' + summary.recurringPatterns.map((p) => `${p.signal} (${p.count}x)`).join(', '));
  }
  const t = summary.acrossSessionTrends;
  if (t?.agencyChange) {
    parts.push(`Across-session doubt agency: ${t.agencyChange.earlierAvg} -> ${t.agencyChange.recentAvg} (${t.direction})`);
  }
  if (summary.withinSessionAdviceGap?.avgAgencyDelta != null) {
    parts.push(`Within-session fictional-advice avg agency gap: ${summary.withinSessionAdviceGap.avgAgencyDelta}`);
  }
  return parts.join('\n');
}

/**
 * Load compact longitudinal summary directly from surviving source tables
 * (respects RLS user isolation, deletion invalidation, and safety filtering).
 */
export async function loadHistoricalSummary(
  db: ServerDatabase,
  userId: string,
  excludeQuestionIds: string[] = [],
): Promise<HistoricalSummary | undefined> {
  const exclude = new Set(excludeQuestionIds);
  const { data: questions, error: qError } = await db
    .from('questions')
    .select('id, session_id, raw_text, created_at, answers(raw_text, answer_analysis, deltas)')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(40);
  if (qError || !Array.isArray(questions) || !questions.length) return undefined;

  const candidateIds = questions.map((q) => q.id as string).filter((id) => !exclude.has(id));
  if (!candidateIds.length) return undefined;

  const { data: analyses, error: aError } = await db
    .from('question_analysis')
    .select('question_id, analysis_json')
    .eq('user_id', userId)
    .in('question_id', candidateIds);
  if (aError) return undefined;

  const byQuestion = new Map<string, ExtractedQuestionAnalysis>();
  for (const row of analyses ?? []) {
    if (!byQuestion.has(row.question_id)) byQuestion.set(row.question_id, row.analysis_json);
  }

  const records: HistoricalRecord[] = [];
  for (const q of questions) {
    const id = q.id as string;
    if (exclude.has(id)) continue;
    const ans = Array.isArray(q.answers) ? q.answers[0] : q.answers;
    records.push({
      questionId: id,
      sessionId: (q as { session_id?: string | null }).session_id ?? null,
      rawText: q.raw_text as string,
      createdAt: (q as { created_at?: string | null }).created_at ?? null,
      analysis: byQuestion.get(id) ?? null,
      answerText: ans?.raw_text ?? null,
      answerAnalysis: ans?.answer_analysis ?? null,
      deltas: ans?.deltas ?? null,
    });
  }

  return summarizeHistoricalTrends(records);
}
