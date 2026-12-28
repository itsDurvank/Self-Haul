'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppStage, AppState, Question, UserSession } from '@/types/selfhaul';
import { shuffle } from '@/lib/shuffle';
import { soundEngine } from '@/lib/audio';
import { MAX_ENTRY_LENGTH } from '@/lib/entry-limits';
import { createClient } from '@/lib/supabase/client';
import { getUserProfileFromSupabase } from '@/lib/supabase/db';
import { directSafetyHandoff, isGuideHandoff, type GuideHandoff } from '@/lib/analysis/guide-handoffs';

const LEGACY_DRAFT_KEY = 'self_haul_ritual_draft_v1';
const DRAFT_PREFIX = 'self_haul_ritual_draft_v2:';
const EMPTY_STATE: AppState = {
  stage: 'landing', questions: [], removedQuestions: [], queue: [], currentIndex: 0, soundOn: true, user: null,
};

function createRitual(user: UserSession | null, soundOn: boolean): AppState {
  return {
    ...EMPTY_STATE, user, soundOn,
    stage: user ? 'dump' : 'landing',
    sessionId: user ? crypto.randomUUID() : undefined,
  };
}

function restoreRitual(user: UserSession, soundOn: boolean): AppState {
  const fresh = createRitual(user, soundOn);
  try {
    const legacy = JSON.parse(localStorage.getItem(LEGACY_DRAFT_KEY) ?? 'null');
    if (legacy?.user?.id === user.id && Array.isArray(legacy.questions)) {
      const { stage, sessionId, questions, queue, currentIndex } = legacy;
      if (!localStorage.getItem(DRAFT_PREFIX + user.id)) {
        localStorage.setItem(DRAFT_PREFIX + user.id, JSON.stringify({ stage, sessionId, questions, queue, currentIndex }));
      }
      localStorage.removeItem(LEGACY_DRAFT_KEY);
    }

    const saved = JSON.parse(localStorage.getItem(DRAFT_PREFIX + user.id) ?? 'null') as Partial<AppState> | null;
    if (!saved || !Array.isArray(saved.questions) || !Array.isArray(saved.queue)) return fresh;
    const savedStage = saved.stage;
    const resumableStage = savedStage === 'answer' || savedStage === 'reflection' || savedStage === 'ready'
      ? savedStage : savedStage === 'portal' ? 'ready' : 'dump';
    return {
      ...fresh,
      sessionId: saved.sessionId || fresh.sessionId,
      questions: saved.questions.map((question) => ({
        ...question, handoff: question.handoff ?? directSafetyHandoff(question.text),
      })),
      removedQuestions: saved.removedQuestions ?? [],
      queue: saved.queue,
      currentIndex: saved.currentIndex ?? 0,
      stage: resumableStage,
    };
  } catch {
    return fresh;
  }
}

interface Job {
  signature: string;
  promise: Promise<void>;
}

class RequestError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
  }
}

async function post(path: string, body: object) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let result: any = {};
  if (text) {
    try {
      result = JSON.parse(text);
    } catch {
      throw new RequestError(
        response.status === 504
          ? 'This took too long to respond. Please try again.'
          : 'Service is temporarily unavailable. Please try again.',
        response.status,
      );
    }
  }
  if (!response.ok) {
    throw new RequestError(result.error || 'Something went wrong. Please try again.', response.status, result.code);
  }
  return result;
}

function prioritizeReady(queue: string[], questions: Question[], index: number) {
  const ready = new Set(questions.filter((question) => question.rephrasedText).map((question) => question.id));
  return [...queue.slice(0, index), ...queue.slice(index).filter((id) => ready.has(id)),
    ...queue.slice(index).filter((id) => !ready.has(id))];
}

export function useSelfHaul() {
  const [state, setState] = useState<AppState>(EMPTY_STATE);
  const [isHydrated, setIsHydrated] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const activeAccount = useRef<string | null>(null);
  const authRequest = useRef(0);
  const ritualGeneration = useRef(0);
  const saves = useRef(new Map<string, Job>());
  const rephrases = useRef(new Map<string, Promise<GuideHandoff | undefined>>());
  const analyses = useRef(new Map<string, Promise<void>>());
  const analysisQueue = useRef(Promise.resolve());
  const rephraseQueue = useRef(Promise.resolve());
  const rephraseActive = useRef(0);
  const rephraseWaiters = useRef<Array<() => void>>([]);
  const assignedNames = useRef(new Map<string, string>());
  const assignedJobs = useRef(new Map<string, string>());

  const invalidateAuthRequest = useCallback(() => { authRequest.current++; }, []);

  const refreshAuth = useCallback(async () => {
    const request = ++authRequest.current;
    const client = createClient();
    const { data: { user } } = await client.auth.getUser().catch(() => ({ data: { user: null } }));
    if (request !== authRequest.current) return;
    if (!user) {
      activeAccount.current = null;
      setState((previous) => previous.user ? createRitual(null, previous.soundOn) : previous);
      setIsHydrated(true);
      return;
    }

    if (activeAccount.current !== user.id) {
      const profile = {
        id: user.id,
        email: user.email ?? '',
        fullName: user.user_metadata?.full_name || user.email?.split('@')[0] || 'Seeker',
        moniker: user.user_metadata?.moniker || user.email?.split('@')[0] || 'Seeker',
      };
      const draft = restoreRitual(profile, true);
      activeAccount.current = user.id;
      setSaveError(null);
      setState((previous) => ({ ...draft, soundOn: previous.soundOn }));
    }
    setIsHydrated(true);

    const profile = await getUserProfileFromSupabase(user.id);
    if (profile && activeAccount.current === user.id) {
      setState((previous) => previous.user?.id === user.id
        ? { ...previous, user: { ...previous.user, ...profile } }
        : previous);
    }
  }, []);

  useEffect(() => {
    const client = createClient();
    let verificationTimer: number | undefined;
    const verify = () => {
      window.clearTimeout(verificationTimer);
      verificationTimer = window.setTimeout(() => void refreshAuth(), 0);
    };
    const { data: { subscription } } = client.auth.onAuthStateChange((event, session) => {
      if (event === 'INITIAL_SESSION') {
        verify();
      } else if (event === 'SIGNED_OUT') {
        window.clearTimeout(verificationTimer);
        invalidateAuthRequest();
        activeAccount.current = null;
        saves.current.clear();
        rephrases.current.clear();
        analyses.current.clear();
        setSaveError(null);
        setState((previous) => createRitual(null, previous.soundOn));
        setIsHydrated(true);
      } else if (event === 'SIGNED_IN' || event === 'USER_UPDATED') {
        if (session?.user.id !== activeAccount.current) {
          invalidateAuthRequest();
          activeAccount.current = null;
          saves.current.clear();
          rephrases.current.clear();
          analyses.current.clear();
          setIsHydrated(false);
        }
        verify();
      }
    });
    return () => {
      window.clearTimeout(verificationTimer);
      invalidateAuthRequest();
      subscription.unsubscribe();
    };
  }, [invalidateAuthRequest, refreshAuth]);

  useEffect(() => {
    soundEngine.setMuted(!state.soundOn);
  }, [state.soundOn]);

  useEffect(() => {
    if (!state.user || state.user.id !== activeAccount.current) return;
    const { stage, sessionId, questions, removedQuestions, queue, currentIndex } = state;
    try {
      if (!questions.length && !removedQuestions.length) {
        localStorage.removeItem(DRAFT_PREFIX + state.user.id);
        return;
      }
      localStorage.setItem(DRAFT_PREFIX + state.user.id,
        JSON.stringify({ stage, sessionId, questions, removedQuestions, queue, currentIndex }));
    } catch {
      // Server autosave remains available if browser storage is disabled.
    }
  }, [state]);

  const saveRitual = useCallback((snapshot: AppState) => {
    const userId = snapshot.user?.id;
    const sessionId = snapshot.sessionId;
    const questions = [...snapshot.questions, ...snapshot.removedQuestions]
      .map(({ id, text, answer, skipped }) => ({ id, text, answer, skipped }));
    if (!userId || !sessionId || !questions.length) return Promise.resolve();
    const signature = JSON.stringify(questions);
    const key = userId + ':' + sessionId;
    const existing = saves.current.get(key);
    if (existing?.signature === signature) return existing.promise;

    const promise = (existing?.promise.catch(() => undefined) ?? Promise.resolve()).then(async () => {
      if (activeAccount.current !== userId) throw new Error('Your active account changed.');
      await post('/api/sessions', { userId, sessionId, questions });
    });
    const job = { signature, promise };
    saves.current.set(key, job);
    void promise.catch(() => {
      if (saves.current.get(key) === job) saves.current.delete(key);
    });
    return promise;
  }, []);

  const rephrase = useCallback((userId: string, question: Question) => {
    const key = userId + ':' + question.id;
    const existing = rephrases.current.get(key);
    if (existing) return existing;
    const namePool = [
      'Aarav', 'Anaya', 'Arjun', 'Ben', 'Clara', 'Daniel', 'Dev', 'Diya', 'Hannah', 'Isha',
      'Jaden', 'Kabir', 'Kiran', 'Leah', 'Liam', 'Meera', 'Mina', 'Nikhil', 'Nora', 'Omar',
      'Owen', 'Priya', 'Rohan', 'Sara', 'Sora', 'Tara', 'Toby', 'Vikram', 'Yusuf', 'Zara',
    ];
    const jobAngles = [
      'skilled trade or craft', 'healthcare or clinic work', 'hospitality or culinary work',
      'retail or shop management', 'logistics or transport', 'education or tutoring',
      'creative studio or architecture', 'law or public service', 'agriculture or field work',
      'manufacturing or engineering shop',
    ];
    if (!assignedNames.current.has(key)) {
      const used = new Set(assignedNames.current.values());
      const free = namePool.filter((n) => !used.has(n));
      const pool = free.length ? free : namePool;
      assignedNames.current.set(key, pool[Math.floor(Math.random() * pool.length)]);
    }
    if (!assignedJobs.current.has(key)) {
      const used = new Set(assignedJobs.current.values());
      const free = jobAngles.filter((j) => !used.has(j));
      const pool = free.length ? free : jobAngles;
      assignedJobs.current.set(key, pool[Math.floor(Math.random() * pool.length)]);
    }
    const characterName = assignedNames.current.get(key);
    const jobHint = assignedJobs.current.get(key);

    const maxConcurrentRephrases = 2;
    const job = (async () => {
      if (rephraseActive.current >= maxConcurrentRephrases) {
        await new Promise<void>((resolve) => { rephraseWaiters.current.push(resolve); });
      }
      rephraseActive.current++;
      try {
        if (activeAccount.current !== userId) return;
        let result;
        try {
          result = await post('/api/rephrase', { userId, questionId: question.id, characterName, jobHint });
        } catch (firstErr) {
          if (activeAccount.current !== userId) return;
          if (firstErr instanceof RequestError && (firstErr.status === 401 || firstErr.status === 403 || firstErr.status === 404)) {
            throw firstErr;
          }
          await new Promise((resolve) => setTimeout(resolve, 1500));
          if (activeAccount.current !== userId) return;
          result = await post('/api/rephrase', { userId, questionId: question.id, characterName, jobHint });
        }
        const handoff = isGuideHandoff(result.handoff) ? result.handoff : undefined;
        if (!handoff && (typeof result.rephrasedText !== 'string' || !result.rephrasedText.trim())) {
          throw new Error('The scenario could not be loaded.');
        }
        setState((previous) => {
          if (previous.user?.id !== userId) return previous;
          const update = (item: Question) => item.id === question.id
            ? { ...item, handoff, rephrasedText: handoff ? undefined : result.rephrasedText, rephraseFailed: false } : item;
          const questions = previous.questions.map(update);
          return {
            ...previous, questions, removedQuestions: previous.removedQuestions.map(update),
            queue: prioritizeReady(previous.queue, questions, previous.currentIndex + 1),
          };
        });
        return handoff;
      } finally {
        rephraseActive.current--;
        const next = rephraseWaiters.current.shift();
        if (next) next();
      }
    })();
    rephraseQueue.current = Promise.resolve();
    rephrases.current.set(key, job);
    void job.catch(() => {
      if (rephrases.current.get(key) !== job) return;
      rephrases.current.delete(key);
      setState((previous) => {
        if (previous.user?.id !== userId) return previous;
        const markFailed = (item: Question) =>
          item.id === question.id && !item.rephrasedText && !item.handoff ? { ...item, rephraseFailed: true } : item;
        return {
          ...previous,
          questions: previous.questions.map(markFailed),
          removedQuestions: previous.removedQuestions.map(markFailed),
        };
      });
    });
    return job;
  }, []);

  const retryScenario = useCallback((questionId: string) => {
    setState((previous) => ({
      ...previous,
      questions: previous.questions.map((question) =>
        question.id === questionId ? { ...question, rephraseFailed: false } : question),
    }));
  }, []);

  const analyze = useCallback((userId: string, question: Question, withAnswer = false) => {
    const key = userId + ':' + question.id + (withAnswer ? ':answer' : '');
    const existing = analyses.current.get(key);
    if (existing) return existing;
    const predecessor = analyses.current.get(userId + ':' + question.id);
    const job = analysisQueue.current.then(async () => {
      if (activeAccount.current !== userId) return;
      if (withAnswer && predecessor) {
        await predecessor;
      } else {
        await post('/api/extract', { userId, questionId: question.id });
      }
      if (withAnswer) await post('/api/answer-analysis', { userId, questionId: question.id });
    });
    analysisQueue.current = job.catch(() => undefined);
    analyses.current.set(key, job);
    void job.catch(() => { analyses.current.delete(key); });
    return job;
  }, []);

  const prepare = useCallback(async (userId: string, question: Question) => {
    if (question.handoff || question.rephraseFailed) return false;
    if (await rephrase(userId, question)) return false;
    await analyze(userId, question);
    if (question.answer) await analyze(userId, question, true);
    return true;
  }, [analyze, rephrase]);

  const reset = useCallback(() => {
    ritualGeneration.current++;
    const sessionId = crypto.randomUUID();
    saves.current.clear();
    rephrases.current.clear();
    analyses.current.clear();
    setState((previous) => ({
      ...EMPTY_STATE,
      user: previous.user,
      soundOn: previous.soundOn,
      sessionId: previous.user ? sessionId : undefined,
      stage: previous.user ? 'dump' : 'landing',
    }));
    setSaveError(null);
  }, []);

  const retrySave = useCallback(async () => {
    const userId = state.user?.id;
    if (!userId) return;
    const generation = ritualGeneration.current;
    try {
      await saveRitual(state);
      if (activeAccount.current !== userId || ritualGeneration.current !== generation) return;
      setSaveError(null);
      for (const question of [...state.questions, ...state.removedQuestions]) {
        void prepare(userId, question).catch(() => undefined);
      }
    } catch (error) {
      if (activeAccount.current !== userId || ritualGeneration.current !== generation) return;
      if (error instanceof RequestError && error.status === 410) {
        reset();
        return;
      }
      setSaveError(error instanceof RequestError && error.code === 'sessions_schema_missing'
        ? error.message
        : 'This ritual could not be saved. Retry to keep it in Sessions.');
      throw error;
    }
  }, [prepare, reset, saveRitual, state]);

  useEffect(() => {
    const userId = state.user?.id;
    if (!userId || (!state.questions.length && !state.removedQuestions.length)) return;
    function retryOnline() {
      void Promise.resolve().then(retrySave).catch(() => undefined);
    }
    retryOnline();
    window.addEventListener('online', retryOnline);
    return () => window.removeEventListener('online', retryOnline);
  }, [retrySave, state]);

  useEffect(() => {
    if (!state.questions.length || state.stage === 'reflection' || state.stage === 'landing') return;
    function warnBeforeLeaving(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = '';
    }
    window.addEventListener('beforeunload', warnBeforeLeaving);
    return () => window.removeEventListener('beforeunload', warnBeforeLeaving);
  }, [state.questions.length, state.stage]);

  const toggleSound = useCallback(() => setState((previous) => ({ ...previous, soundOn: !previous.soundOn })), []);
  const setStage = useCallback((stage: AppStage) => setState((previous) => ({ ...previous, stage })), []);

  const addQuestion = useCallback((text: string) => {
    const trimmed = text.trim();
    if (!trimmed || trimmed.length > MAX_ENTRY_LENGTH) return;
    const question = { id: crypto.randomUUID(), text: trimmed, createdAt: Date.now(), handoff: directSafetyHandoff(trimmed) };
    setState((previous) => {
      if (!previous.user || previous.questions.length + previous.removedQuestions.length >= 200) return previous;
      return { ...previous, questions: [...previous.questions, question] };
    });
  }, []);

  const removeQuestion = useCallback((id: string) => {
    setState((previous) => {
      const removed = previous.questions.find((question) => question.id === id);
      if (!removed) return previous;
      return {
        ...previous,
        questions: previous.questions.filter((question) => question.id !== id),
        removedQuestions: [...previous.removedQuestions, removed],
      };
    });
  }, []);

  const startPortal = useCallback(() => {
    setState((previous) => {
      const shuffled = shuffle(previous.questions.filter((question) => !question.handoff).map((question) => question.id));
      if (!shuffled.length) return { ...previous, stage: 'dump' };
      return { ...previous, stage: 'portal', currentIndex: 0, queue: prioritizeReady(shuffled, previous.questions, 0) };
    });
  }, []);

  const recordAnswer = useCallback((answer?: string) => {
    const answeredAt = Date.now();
    setState((previous) => {
      const id = previous.queue[previous.currentIndex];
      if (!id) return previous;
      const questions = previous.questions.map((question) => question.id === id && !question.handoff
        ? { ...question, answer, answeredAt: answer ? answeredAt : undefined, skipped: answer === undefined }
        : question);
      const currentIndex = previous.currentIndex + 1;
      return {
        ...previous, questions, currentIndex,
        queue: prioritizeReady(previous.queue, questions, currentIndex),
        stage: currentIndex < previous.queue.length ? 'answer' :
          questions.some((question) => !question.handoff) ? 'reflection' : 'dump',
      };
    });
  }, []);

  const requestAIInsight = useCallback(async (): Promise<string> => {
    const userId = state.user?.id;
    if (!userId) throw new Error('Sign in to generate an insight.');
    await retrySave();
    const readyIds = await Promise.all(state.questions.map(async (question) => {
      return await prepare(userId, question) ? question.id : undefined;
    }));
    const questionIds = readyIds.filter(Boolean);
    if (!questionIds.length) return 'Add a thought or feeling you’d like to explore.';
    return (await post('/api/insight', { userId, questionIds })).insightText;
  }, [prepare, retrySave, state]);

  const startNewRitual = useCallback(async () => {
    await retrySave();
    reset();
  }, [reset, retrySave]);

  const burnAll = useCallback(async () => {
    const userId = state.user?.id;
    const generation = ritualGeneration.current;
    const isCurrent = () => activeAccount.current === userId && ritualGeneration.current === generation;
    try {
      await saveRitual(state);
    } catch (error) {
      if (!isCurrent()) return false;
      const alreadyDeleted = error instanceof RequestError && error.status === 410;
      if (!alreadyDeleted && !window.confirm('This ritual has unsaved changes. Clear this browser draft and start a new ritual anyway?')) {
        return false;
      }
    }
    if (!isCurrent()) return false;
    reset();
    return true;
  }, [reset, saveRitual, state]);

  const onSessionDeleted = useCallback((sessionId: string, ids: string[]) => {
    if (sessionId === state.sessionId ||
        [...state.questions, ...state.removedQuestions].some((question) => ids.includes(question.id))) {
      reset();
    }
  }, [reset, state]);

  const signOut = useCallback(async () => {
    await createClient().auth.signOut();
  }, []);

  return {
    state, isHydrated, saveError, retrySave, refreshAuth, onSessionDeleted,
    setStage, signOut, addQuestion, removeQuestion, startPortal, retryScenario,
    answerCurrentQuestion: recordAnswer, skipCurrentQuestion: () => recordAnswer(),
    burnAll, startNewRitual, toggleSound, requestAIInsight,
    currentQuestion: state.questions.find((question) => question.id === state.queue[state.currentIndex]) ?? null,
  };
}
