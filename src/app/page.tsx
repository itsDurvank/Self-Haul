'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { useSelfHaul } from '@/hooks/useSelfHaul';
import { Landing } from '@/components/Landing';
import { LoginScreen } from '@/components/LoginScreen';
import { DumpScreen } from '@/components/DumpScreen';
import { ReadyGate } from '@/components/ReadyGate';
import { Portal } from '@/components/Portal';
import { AnswerScreen } from '@/components/AnswerScreen';
import { Reflection } from '@/components/Reflection';
import { SoundToggle } from '@/components/SoundToggle';
import { SessionHistory } from '@/components/SessionHistory';
import { GUIDE_HANDOFFS } from '@/lib/analysis/guide-handoffs';

export default function Home() {
  const {
    state,
    isHydrated,
    setStage,
    refreshAuth,
    saveError,
    retrySave,
    onSessionDeleted,
    signOut,
    addQuestion,
    removeQuestion,
    startPortal,
    retryScenario,
    answerCurrentQuestion,
    skipCurrentQuestion,
    burnAll,
    startNewRitual,
    toggleSound,
    currentQuestion,
    requestAIInsight,
  } = useSelfHaul();
  const [history, setHistory] = useState<{ userId: string; save: Promise<boolean> } | null>(null);
  const [historyVersion, setHistoryVersion] = useState(0);
  const [dismissedHandoffId, setDismissedHandoffId] = useState<string>();
  const reflectionQuestions = state.questions.filter((question) => !question.handoff);
  const latestHandoff = state.questions.filter((question) => question.handoff).at(-1);
  const showingHistory = history && state.user?.id === history.userId;
  const closeHistory = useCallback(() => setHistory(null), []);

  useEffect(() => {
    if (!state.user) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get('signed-in') !== '1') return;
    url.searchParams.delete('signed-in');
    window.history.replaceState(null, '', url);
  }, [state.user]);

  function openHistory() {
    if (!state.user) return;
    setHistory({ userId: state.user.id, save: retrySave().then(() => true, () => false) });
  }

  const handleLandingEnter = () => {
    if (state.user) {
      setStage('dump');
    } else {
      setStage('login');
    }
  };

  const renderStage = () => {
    switch (state.stage) {
      case 'landing':
        return <Landing onEnter={handleLandingEnter} />;

      case 'login':
        return (
          <LoginScreen
            onLoginSuccess={() => void refreshAuth()}
            onGoBack={() => setStage('landing')}
          />
        );

      case 'dump':
        return (
          <DumpScreen
            questionCount={reflectionQuestions.length}
            onAddQuestion={addQuestion}
            onProceedToReady={() => setStage('ready')}
            onGoHome={() => setStage('landing')}
            userEmail={state.user?.email}
            userName={state.user?.moniker || state.user?.fullName}
            onSignOut={signOut}
            onOpenHistory={openHistory}
          />
        );

      case 'ready':
        return (
          <ReadyGate
            questions={reflectionQuestions}
            onStartPortal={startPortal}
            onBackToDump={() => setStage('dump')}
            onRemoveQuestion={removeQuestion}
          />
        );

      case 'portal':
        return <Portal questions={reflectionQuestions} soundOn={state.soundOn} onComplete={() => setStage('answer')} />;

      case 'answer':
        return (
          <AnswerScreen
            key={currentQuestion?.id}
            currentQuestion={currentQuestion}
            currentIndex={state.currentIndex}
            totalQuestions={state.queue.length}
            onAnswerSubmit={answerCurrentQuestion}
            onSkipQuestion={skipCurrentQuestion}
            onRetryScenario={retryScenario}
          />
        );

      case 'reflection':
        return state.user && (
          <Reflection
            key={state.sessionId + ':' + historyVersion}
            questions={reflectionQuestions}
            userId={state.user.id}
            onOpenHistory={openHistory}
            onBurnAll={burnAll}
            onRestart={startNewRitual}
            onRequestAIInsight={requestAIInsight}
          />
        );

      default:
        return <Landing onEnter={handleLandingEnter} />;
    }
  };

  return (
    <main className="relative min-h-[100dvh] w-full bg-[#030306] overflow-hidden">
      <div hidden={Boolean(showingHistory)} inert={Boolean(showingHistory)}>
        <SoundToggle soundOn={state.soundOn} onToggle={toggleSound} />
        {isHydrated ? renderStage() : <p className="p-6 text-sm text-zinc-300" role="status">Loading your ritual…</p>}
        {latestHandoff?.handoff && latestHandoff.id !== dismissedHandoffId &&
          !(state.stage === 'answer' && currentQuestion?.id === latestHandoff.id) && (
          <div className="fixed top-16 left-1/2 z-[60] flex w-[min(90vw,30rem)] -translate-x-1/2 items-start gap-4 rounded-xl border border-white/20 bg-zinc-950 p-4 text-sm text-zinc-100 shadow-lg">
            <p role="alert">{latestHandoff.handoff === 'unrelated'
              ? 'Self-Haul is here to help you explore thoughts and feelings. What’s been on your mind?'
              : GUIDE_HANDOFFS[latestHandoff.handoff]}</p>
            <button type="button" className="shrink-0 underline" onClick={() => setDismissedHandoffId(latestHandoff.id)}>
              Dismiss
            </button>
          </div>
        )}
      </div>
      {saveError && !showingHistory && (
        <div className="fixed bottom-4 left-1/2 z-[60] w-max max-w-[90vw] -translate-x-1/2 rounded-xl border border-red-400/40 bg-zinc-950 p-3 text-sm" role="alert">
          {saveError}{' '}
          <button type="button" className="underline" onClick={() => void retrySave().catch(() => undefined)}>Retry save</button>
        </div>
      )}
      {showingHistory && (
        <SessionHistory
          userId={history.userId}
          save={history.save}
          onClose={closeHistory}
          onDeleted={(id, questionIds) => {
            onSessionDeleted(id, questionIds);
            setHistoryVersion((version) => version + 1);
          }}
        />
      )}
    </main>
  );
}
