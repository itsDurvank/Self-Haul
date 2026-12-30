'use client';

import React, { useState, useEffect, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Question } from '@/types/selfhaul';
import { soundEngine } from '@/lib/audio';
import { Sparkles, ArrowRight, SkipForward } from 'lucide-react';
import { LiquidGlass } from '@/components/ui/LiquidGlass';
import { GUIDE_HANDOFFS } from '@/lib/analysis/guide-handoffs';

interface AnswerScreenProps {
  currentQuestion: Question | null;
  currentIndex: number;
  totalQuestions: number;
  onAnswerSubmit: (answerText: string) => void;
  onSkipQuestion: () => void;
  onRetryScenario: (questionId: string) => void;
}

export const AnswerScreen: React.FC<AnswerScreenProps> = ({
  currentQuestion,
  currentIndex,
  totalQuestions,
  onAnswerSubmit,
  onSkipQuestion,
  onRetryScenario,
}) => {
  const [answer, setAnswer] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const composerRef = useRef<HTMLDivElement | null>(null);
  const scrollTimerRef = useRef<number | null>(null);
  const handoff = currentQuestion?.handoff;
  const scenario = handoff ? undefined : currentQuestion?.rephrasedText;

  useEffect(() => {
    soundEngine.playAstralChime();
  }, [currentQuestion?.id]);

  useEffect(() => {
    // Only auto-focus on pointer devices so mobile keyboards don't jump-scroll the scenario up on load.
    if (scenario && typeof window !== 'undefined' && window.matchMedia('(pointer: fine)').matches) {
      textareaRef.current?.focus();
    }
    return () => {
      if (scrollTimerRef.current) {
        window.clearTimeout(scrollTimerRef.current);
      }
    };
  }, [scenario]);

  const handleTextareaFocus = () => {
    if (typeof window === 'undefined' || window.matchMedia('(pointer: fine)').matches) return;
    if (scrollTimerRef.current) window.clearTimeout(scrollTimerRef.current);
    scrollTimerRef.current = window.setTimeout(() => {
      composerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }, 280);
  };

  const handleTextareaBlur = () => {
    if (typeof window === 'undefined' || window.matchMedia('(pointer: fine)').matches) return;
    if (scrollTimerRef.current) window.clearTimeout(scrollTimerRef.current);
    scrollTimerRef.current = window.setTimeout(() => {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }, 120);
  };

  const handleSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!scenario) return;

    soundEngine.playButtonClickSound();
    const trimmed = answer.trim();
    if (trimmed) onAnswerSubmit(trimmed);
    else onSkipQuestion();
  };

  const handleSkip = () => {
    soundEngine.playButtonClickSound();
    onSkipQuestion();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      handleSubmit(e);
    }
  };

  if (!currentQuestion) return null;

  return (
    <div className="relative min-h-[100dvh] w-full flex flex-col items-center justify-between p-4 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1rem,env(safe-area-inset-bottom))] sm:p-12 bg-[#030306] text-zinc-100 overflow-x-hidden overflow-y-auto select-none">
      {/* Background ambient lighting */}
      <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[700px] h-[700px] bg-zinc-800/10 rounded-full blur-[200px] pointer-events-none z-0" />

      {/* Top Bar Progress */}
      <div className="w-full max-w-2xl flex items-center justify-between gap-2 pr-12 sm:pr-14 z-10">
        <div className="flex items-center gap-1.5 sm:gap-2 text-[11px] sm:text-xs font-mono font-semibold tracking-wider sm:tracking-widest text-zinc-300 uppercase shrink-0">
          <Sparkles className="w-3.5 h-3.5 text-zinc-300 shrink-0" />
          <span>{handoff ? 'SELF-HAUL' : <><span className="sm:hidden">ADVICE</span><span className="hidden sm:inline">WHAT WOULD YOU TELL THEM?</span></>}</span>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
          <LiquidGlass
            aberrationIntensity={1.5}
            blurAmount={0.06}
            borderRadius={100}
            displacementScale={30}
            elasticity={0.2}
            padding="6px 10px"
            className="flex items-center gap-1 text-[11px] sm:text-xs font-mono font-semibold text-zinc-200 whitespace-nowrap"
          >
            <span>{currentIndex + 1} / {totalQuestions}</span>
          </LiquidGlass>

          {/* Top-Right HIGHER-SELF Projection Badge */}
          <LiquidGlass
            aberrationIntensity={1.8}
            blurAmount={0.06}
            borderRadius={100}
            displacementScale={30}
            elasticity={0.2}
            padding="6px 11px"
            style={{
              background: 'radial-gradient(circle at 50% 0%, rgba(0, 180, 255, 0.35) 0%, rgba(2, 45, 90, 0.85) 100%)',
              boxShadow: 'inset 0 1px 1px rgba(125, 211, 252, 0.5), 0 0 15px rgba(0, 180, 255, 0.3)',
            }}
            className="text-[10px] sm:text-xs font-mono font-semibold tracking-[0.1em] sm:tracking-[0.2em] text-cyan-100 border border-cyan-400/50 whitespace-nowrap"
          >
            <div className="flex items-center gap-2">
              <span className="w-2 h-2 rounded-full bg-cyan-400 animate-pulse shadow-[0_0_8px_#00f0ff] shrink-0" />
              <span>HIGHER-SELF</span>
            </div>
          </LiquidGlass>
        </div>
      </div>

      {/* Center Question & Textarea Area */}
      <div className="w-full max-w-4xl min-w-0 my-auto z-10 space-y-4 sm:space-y-6 flex flex-col items-center">
        {/* Animated AI Orb Video Container */}
        <div
          className="relative w-40 h-40 sm:w-56 sm:h-56 flex items-center justify-center pointer-events-none select-none my-1 sm:my-2 overflow-hidden shrink-0"
          style={{
            WebkitMaskImage: 'radial-gradient(circle at center, rgba(0,0,0,1) 50%, rgba(0,0,0,0.85) 70%, rgba(0,0,0,0) 86%)',
            maskImage: 'radial-gradient(circle at center, rgba(0,0,0,1) 50%, rgba(0,0,0,0.85) 70%, rgba(0,0,0,0) 86%)',
          }}
        >
          <video
            autoPlay
            loop
            muted
            playsInline
            preload="auto"
            className="w-full h-full object-cover opacity-95"
          >
            <source src="/media/video/ai-orb.mp4" type="video/mp4" />
          </video>
        </div>

        <AnimatePresence mode="wait">
          <motion.div
            key={currentQuestion.id + (handoff ?? (scenario ? '-scenario' : '-waiting'))}
            initial={{ opacity: 0, y: 15, filter: 'blur(10px)' }}
            animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
            exit={{ opacity: 0, y: -15, filter: 'blur(10px)' }}
            transition={{ duration: 0.6 }}
            className="w-full text-center space-y-4"
          >
            {handoff ? (
              <p className="px-4 text-lg leading-relaxed" role="alert">{GUIDE_HANDOFFS[handoff]}</p>
            ) : scenario ? (() => {
              const trimmed = scenario.trim();
              const match = trimmed.match(/^([\s\S]+[.!])\s+([^.!?]+\?)$/);
              const story = match ? match[1].trim() : trimmed;
              const closingQuestion = match ? match[2].trim() : '';
              const wordCount = trimmed.split(/\s+/).length;
              const storyClass = wordCount <= 35
                ? 'max-w-xl text-2xl sm:text-4xl leading-snug'
                : wordCount <= 65
                  ? 'max-w-2xl text-xl sm:text-3xl leading-relaxed'
                  : 'max-w-3xl text-lg sm:text-2xl leading-relaxed';
              return (
                <div className={`mx-auto flex w-full min-w-0 flex-col items-center space-y-3 sm:space-y-4 px-2 sm:px-6 ${storyClass}`}>
                  <h2 className="w-full font-serif font-light text-zinc-100 [text-wrap:balance] [overflow-wrap:anywhere] drop-shadow-[0_0_20px_rgba(255,255,255,0.2)]">
                    &ldquo;{story}&rdquo;
                  </h2>
                  {closingQuestion && (
                    <p className="w-full font-serif font-light italic text-base sm:text-xl text-zinc-100 [text-wrap:balance] [overflow-wrap:anywhere] drop-shadow-[0_0_20px_rgba(255,255,255,0.2)]">
                      {closingQuestion}
                    </p>
                  )}
                </div>
              );
            })() : currentQuestion.rephraseFailed ? (
              <div className="space-y-3 py-2 text-sm">
                <p role="alert" className="text-zinc-300">The scenario couldn’t load.</p>
                <button
                  type="button"
                  onClick={() => onRetryScenario(currentQuestion.id)}
                  className="rounded-full border border-white/20 px-4 py-2 text-zinc-100 hover:bg-white/10"
                >
                  Try again
                </button>
              </div>
            ) : (
              <p role="status" className="py-2 text-sm text-zinc-300">Preparing a scenario…</p>
            )}
          </motion.div>
        </AnimatePresence>

        {/* Calm Textarea inside LiquidGlass */}
        <div ref={composerRef} className="w-full max-w-2xl space-y-4 scroll-mb-2">
          {scenario && (
            <LiquidGlass
              aberrationIntensity={1.8}
              blurAmount={0.08}
              borderRadius={24}
              displacementScale={40}
              elasticity={0.2}
              padding="4px"
              glowOnHoverOnly={true}
              className="w-full border border-white/15 focus-within:border-white/40 transition-all duration-300 shadow-[0_4px_30px_rgba(0,0,0,0.6)]"
            >
              <textarea
                maxLength={10_000}
                ref={textareaRef}
                value={answer}
                onChange={(e) => setAnswer(e.target.value)}
                onKeyDown={handleKeyDown}
                onFocus={handleTextareaFocus}
                onBlur={handleTextareaBlur}
                rows={3}
                placeholder="Write what you’d tell them…"
                className="w-full p-4 sm:p-5 rounded-[20px] bg-transparent text-zinc-100 placeholder-zinc-400 font-sans text-base sm:text-lg focus:outline-none resize-none leading-relaxed"
              />
            </LiquidGlass>
          )}

          {/* Action Row */}
          <div className="flex items-center justify-between pt-1">
            <LiquidGlass
              aberrationIntensity={1.5}
              blurAmount={0.06}
              borderRadius={100}
              displacementScale={30}
              elasticity={0.25}
              padding="8px 16px"
              onClick={handleSkip}
              className="flex items-center gap-2 text-xs font-mono font-semibold text-zinc-300 hover:text-white cursor-pointer transition-all border border-white/15 hover:border-white/40"
            >
              <div className="flex items-center gap-2">
                <SkipForward className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                <span>Skip for now</span>
              </div>
            </LiquidGlass>

            {scenario && (
              <LiquidGlass
                aberrationIntensity={1.5}
                blurAmount={0.06}
                borderRadius={100}
                displacementScale={30}
                elasticity={0.25}
                padding="10px 24px"
                onClick={() => handleSubmit()}
                className="font-mono font-bold text-xs sm:text-sm tracking-[0.2em] uppercase text-white hover:text-white cursor-pointer transition-all duration-300 focus:outline-none shadow-2xl border border-white/30 hover:border-white/60"
              >
                <div className="flex items-center gap-2">
                  <span>{answer.trim() ? 'Record Answer' : 'Continue'}</span>
                  <ArrowRight className="w-4 h-4 text-white shrink-0" />
                </div>
              </LiquidGlass>
            )}
          </div>
        </div>
      </div>

      {/* Bottom Shortcut hint */}
      {scenario && (
        <div className="hidden sm:block text-xs text-zinc-400 font-mono font-medium tracking-wider z-10">
          Press [ Ctrl + Enter ] or tap Record Answer to save
        </div>
      )}
    </div>
  );
};
