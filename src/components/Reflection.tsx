
'use client';

import React, { useState } from 'react';
import Image from 'next/image';
import { motion, AnimatePresence } from 'motion/react';
import { Question } from '@/types/selfhaul';
import { soundEngine } from '@/lib/audio';
import { Flame, RotateCcw, Sparkles, ChevronDown, ChevronUp, Send, History } from 'lucide-react';
import { LiquidGlass } from '@/components/ui/LiquidGlass';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
}

interface ReflectionProps {
  questions: Question[];
  userId: string;
  onBurnAll: () => Promise<boolean>;
  onOpenHistory: () => void;
  onRestart: () => Promise<void>;
  onRequestAIInsight: () => Promise<string>;
}

export const Reflection: React.FC<ReflectionProps> = ({ questions, userId, onBurnAll, onRestart, onOpenHistory, onRequestAIInsight }) => {
  const [isBurning, setIsBurning] = useState(false);
  const [expandedMap, setExpandedMap] = useState<Record<string, boolean>>({});
  const [insightModalOpen, setInsightModalOpen] = useState(false);
  const [insightLoading, setInsightLoading] = useState(false);
  const [insightResult, setInsightResult] = useState<string | null>(null);
  const [insightError, setInsightError] = useState('');
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [chatError, setChatError] = useState('');
  const [isSendingChat, setIsSendingChat] = useState(false);
  const chatScrollRef = React.useRef<HTMLDivElement | null>(null);
  const [keyboardViewport, setKeyboardViewport] = useState<{ top: number; height: number } | null>(null);

  React.useEffect(() => {
    if (!insightModalOpen || typeof window === 'undefined') {
      setKeyboardViewport(null);
      return;
    }

    const vv = window.visualViewport;
    const isMobileWidth = () => window.innerWidth < 640;

    // Lock body scroll while the mobile modal is open so iOS doesn't drift the backdrop.
    const prevBodyOverflow = document.body.style.overflow;
    if (isMobileWidth()) {
      document.body.style.overflow = 'hidden';
    }

    const timers: number[] = [];
    const updateViewport = () => {
      if (!isMobileWidth() || !vv) {
        setKeyboardViewport(null);
        return;
      }
      const heightDiff = window.innerHeight - vv.height;
      if (heightDiff > 80) {
        setKeyboardViewport({
          top: Math.max(0, Math.round(vv.offsetTop)),
          height: Math.max(200, Math.round(vv.height)),
        });
      } else {
        setKeyboardViewport(null);
      }
    };

    const scheduleUpdate = () => {
      updateViewport();
      [60, 180, 320, 500].forEach((delay) => {
        timers.push(window.setTimeout(updateViewport, delay));
      });
    };

    updateViewport();
    vv?.addEventListener('resize', updateViewport);
    vv?.addEventListener('scroll', updateViewport);
    window.addEventListener('resize', updateViewport);
    window.addEventListener('focusin', scheduleUpdate);
    window.addEventListener('focusout', scheduleUpdate);

    return () => {
      timers.forEach((id) => window.clearTimeout(id));
      vv?.removeEventListener('resize', updateViewport);
      vv?.removeEventListener('scroll', updateViewport);
      window.removeEventListener('resize', updateViewport);
      window.removeEventListener('focusin', scheduleUpdate);
      window.removeEventListener('focusout', scheduleUpdate);
      document.body.style.overflow = prevBodyOverflow;
      setKeyboardViewport(null);
    };
  }, [insightModalOpen]);

  const scrollToBottom = () => {
    setTimeout(() => {
      if (chatScrollRef.current) {
        chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
      }
    }, 50);
  };

  React.useEffect(() => {
    if (keyboardViewport && chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    }
  }, [keyboardViewport]);

  const handleRequestInsight = async () => {
    soundEngine.playButtonClickSound();
    setInsightModalOpen(true);
    if (insightResult || insightLoading) return; // Already fetched for this session
    setInsightLoading(true);
    try {
      setInsightError('');
      setInsightResult(await onRequestAIInsight());
    } catch (error) {
      setInsightError(error instanceof Error ? error.message : 'Unable to generate AI Insight.');
    } finally {
      setInsightLoading(false);
    }
  };

  const handleSendChatMessage = async (presetText?: string) => {
    const textToSend = (presetText || chatInput).trim();
    if (!textToSend || isSendingChat) return;

    soundEngine.playEnterKeySound();
    setChatInput('');
    setChatError('');

    const userMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content: textToSend,
    };

    const newHistory = [...chatMessages, userMsg];
    setChatMessages(newHistory);
    setIsSendingChat(true);
    scrollToBottom();

    try {
      const questionIds = questions.map((q) => q.id).filter(Boolean);
      const res = await fetch('/api/insight/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          userId,
          messages: newHistory.slice(-20).map((m) => ({ role: m.role, content: m.content })),
          questionIds,
          initialInsight: insightResult,
        }),
      });

      const text = await res.text();
      let data: { error?: string; reply?: string } = {};
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          throw new Error(
            res.status === 504
              ? 'This took too long to respond. Please try again.'
              : 'Chat is temporarily unavailable. Please try again.',
          );
        }
      }
      if (!res.ok) throw new Error(data.error || 'Chat request failed.');

      if (data.reply) {
        const reply = data.reply;
        setChatMessages((prev) => [
          ...prev,
          {
            id: crypto.randomUUID(),
            role: 'assistant',
            content: reply,
          },
        ]);
        soundEngine.playAstralChime();
        scrollToBottom();
      }
    } catch (error) {
      setChatMessages((previous) => previous.filter((message) => message.id !== userMsg.id));
      setChatInput(textToSend);
      setChatError(error instanceof Error ? error.message : 'Chat request failed. Try again.');
    } finally {
      setIsSendingChat(false);
      scrollToBottom();
    }
  };

  const toggleExpand = (id: string) => {
    soundEngine.playButtonClickSound();
    setExpandedMap((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleBurn = () => {
    setIsBurning(true);
    soundEngine.playButtonClickSound();

    setTimeout(() => {
      void onBurnAll().then((didBurn) => {
        if (!didBurn) setIsBurning(false);
      }).catch(() => setIsBurning(false));
    }, 1800);
  };

  return (
    <div className="relative min-h-[100dvh] w-full flex flex-col items-center justify-between p-4 sm:p-10 bg-[#030306] text-zinc-100 overflow-x-hidden select-none">
      {/* Full Screen Background Image (result.png) */}
      <div className="absolute inset-0 z-0 overflow-hidden pointer-events-none">
        <Image
          src="/media/images/result.png"
          alt=""
          fill
          sizes="100vw"
          className="w-full h-full object-cover object-center filter contrast-110 brightness-[0.6] opacity-90"
        />
        <div className="absolute inset-0 bg-gradient-to-b from-[#030306]/60 via-transparent to-[#030306]/85" />
      </div>

      {/* Burn Animation Overlay */}
      <AnimatePresence>
        {isBurning && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 z-50 bg-black/90 backdrop-blur-3xl flex flex-col items-center justify-center p-6 text-center"
          >
            <motion.div
              animate={{ scale: [1, 1.5, 0], rotate: [0, 180, 360], opacity: [1, 0.8, 0] }}
              transition={{ duration: 1.6 }}
              className="w-40 h-40 rounded-full bg-gradient-to-t from-red-600 via-orange-500 to-amber-300 blur-md shadow-[0_0_80px_rgba(239,68,68,0.8)]"
            />
            <motion.h2
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: [0, 1, 0] }}
              transition={{ duration: 1.5 }}
              className="text-2xl font-serif tracking-[0.3em] uppercase text-amber-200 mt-6"
            >
              Ashes to the Void
            </motion.h2>
          </motion.div>
        )}
      </AnimatePresence>



      {/* Main Title & Subtitle */}
      <div className="w-full max-w-2xl flex flex-col items-center text-center z-10 pt-14 sm:pt-4 px-2 space-y-2 sm:space-y-3">
        <h1 className="text-lg sm:text-4xl md:text-5xl tracking-[0.06em] sm:tracking-[0.2em] font-serif font-light text-transparent bg-clip-text bg-gradient-to-b from-white via-zinc-100 to-zinc-300 uppercase drop-shadow-[0_4px_24px_rgba(0,0,0,0.9)] whitespace-nowrap">
          Reflection & Answers
        </h1>
        <p className="text-xs text-zinc-300 font-mono tracking-wider drop-shadow-md">
          Your thoughts have surfaced. Keep them, export them, or burn them away.
        </p>
      </div>

      {/* Q&A List Cards wrapped in Apple Vision LiquidGlass Sheets */}
      <div className="w-full max-w-2xl my-4 sm:my-5 space-y-4 z-10 max-h-[66dvh] sm:max-h-[70dvh] overflow-y-auto px-2 custom-scrollbar">
        {questions.map((q, idx) => {
          const isExpanded = !!expandedMap[q.id];

          return (
            <motion.div
              key={q.id}
              initial={{ opacity: 0, y: 15 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: idx * 0.08 }}
            >
              <LiquidGlass
                aberrationIntensity={1.5}
                blurAmount={0.04}
                borderRadius={20}
                displacementScale={30}
                elasticity={0.2}
                padding="20px 24px"
                saturation={120}
                glowOnHoverOnly={true}
                onClick={() => toggleExpand(q.id)}
                style={{
                  background: 'linear-gradient(135deg, rgba(255, 255, 255, 0.08) 0%, rgba(255, 255, 255, 0.02) 100%)',
                  boxShadow: 'inset 0 1px 1px 0 rgba(255, 255, 255, 0.4), 0 10px 30px rgba(0, 0, 0, 0.3)',
                }}
                className="w-full border border-white/25 hover:border-white/45 transition-all duration-300 cursor-pointer"
              >
                <div className="w-full flex flex-col space-y-3 text-left">
                  {/* Card Header: Question Number & Expand Toggle */}
                  <div className="flex items-center justify-between gap-4 pb-0.5 border-b border-white/10 pb-2">
                    <span className="text-xs font-mono font-semibold text-cyan-300 uppercase tracking-[0.2em]">
                      ENTRY {idx + 1}
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-mono text-zinc-400">
                        {isExpanded ? 'Collapse' : 'Tap to expand'}
                      </span>
                      {isExpanded ? (
                        <ChevronUp className="w-4 h-4 text-cyan-300" />
                      ) : (
                        <ChevronDown className="w-4 h-4 text-zinc-400" />
                      )}
                    </div>
                  </div>

                  {/* 1. Original Question */}
                  <div className="space-y-1">
                    <span className="text-[10px] font-mono text-zinc-400 uppercase tracking-widest font-semibold block">
                      ORIGINAL DOUBT
                    </span>
                    <div className={`text-sm sm:text-base font-sans text-zinc-200 font-normal leading-relaxed ${!isExpanded ? 'line-clamp-1' : ''}`}>
                      &ldquo;{q.text}&rdquo;
                    </div>
                  </div>

                  <AnimatePresence>
                    {isExpanded && (
                      <motion.div
                        initial={{ opacity: 0, height: 0 }}
                        animate={{ opacity: 1, height: 'auto' }}
                        exit={{ opacity: 0, height: 0 }}
                        transition={{ duration: 0.25 }}
                        className="space-y-3 pt-2 border-t border-white/10 overflow-hidden"
                      >
                        {/* 2. Rephrased Narration */}
                        {q.rephrasedText && (
                          <div className="space-y-1 bg-white/[0.03] p-3 rounded-xl border border-white/10">
                            <span className="text-[10px] font-mono text-cyan-300 uppercase tracking-widest font-semibold block">
                              THIRD-PERSON NARRATION
                            </span>
                            <p className="text-sm font-serif italic text-zinc-200 leading-relaxed">
                              {q.rephrasedText}
                            </p>
                          </div>
                        )}

                        {/* 3. Your Response / Answer */}
                        <div className="space-y-1 bg-white/[0.02] p-3 rounded-xl border border-white/5">
                          <span className="text-[10px] font-mono text-cyan-400 uppercase tracking-widest font-semibold block">
                            YOUR RESPONSE
                          </span>
                          {q.skipped ? (
                            <p className="text-sm font-sans italic text-zinc-400">[Skipped]</p>
                          ) : q.answer ? (
                            <p className="text-sm sm:text-base font-sans text-zinc-100 leading-relaxed whitespace-pre-wrap">
                              {q.answer}
                            </p>
                          ) : (
                            <p className="text-sm font-sans italic text-zinc-400">[No response provided]</p>
                          )}
                        </div>
                      </motion.div>
                    )}
                  </AnimatePresence>
                </div>
              </LiquidGlass>
            </motion.div>
          );
        })}
      </div>

      {/* Floating Apple UI Glass Dock Action Bar */}
      <div className="z-20 pb-[max(1rem,env(safe-area-inset-bottom))] pt-2 w-full flex justify-center px-3">
        <div className="grid grid-cols-2 sm:flex sm:flex-nowrap items-center gap-2 sm:gap-3 p-2.5 sm:p-2 rounded-3xl sm:rounded-full bg-black/45 backdrop-blur-3xl border border-white/20 shadow-[0_20px_50px_rgba(0,0,0,0.7),inset_0_1px_1px_rgba(255,255,255,0.3)] w-full max-w-sm sm:w-auto sm:max-w-none sm:px-3">
          {/* Mobile top row: New Ritual & Sessions */}
          <LiquidGlass
            aberrationIntensity={1.5}
            blurAmount={0.08}
            borderRadius={100}
            displacementScale={30}
            elasticity={0.25}
            padding="10px 16px"
            glowOnHoverOnly={true}
            onClick={() => {
              soundEngine.playButtonClickSound();
              void onRestart().catch(() => undefined);
            }}
            style={{
              background: 'radial-gradient(circle at 50% 0%, rgba(35, 40, 52, 0.75) 0%, rgba(12, 14, 20, 0.85) 100%)',
              boxShadow: 'inset 0 1px 1px rgba(255, 255, 255, 0.25), 0 4px 12px rgba(0, 0, 0, 0.4)',
            }}
            className="w-full sm:w-auto justify-center text-xs font-mono font-semibold text-zinc-200 hover:text-white cursor-pointer transition-all border border-white/20 hover:border-white/50 whitespace-nowrap shrink-0 shadow-md sm:order-3"
          >
            <div className="flex items-center justify-center gap-2.5">
              <RotateCcw className="w-3.5 h-3.5 text-white shrink-0" />
              <span className="whitespace-nowrap">New Ritual</span>
            </div>
          </LiquidGlass>

          <LiquidGlass
            aberrationIntensity={1.5}
            blurAmount={0.08}
            borderRadius={100}
            displacementScale={30}
            elasticity={0.25}
            padding="10px 16px"
            glowOnHoverOnly={true}
            onClick={onOpenHistory}
            style={{
              background: 'radial-gradient(circle at 50% 0%, rgba(35, 40, 52, 0.75) 0%, rgba(12, 14, 20, 0.85) 100%)',
              boxShadow: 'inset 0 1px 1px rgba(255, 255, 255, 0.25), 0 4px 12px rgba(0, 0, 0, 0.4)',
            }}
            className="w-full sm:w-auto justify-center text-xs font-mono font-semibold text-zinc-200 hover:text-white cursor-pointer transition-all border border-white/20 hover:border-white/50 whitespace-nowrap shrink-0 shadow-md sm:order-2"
          >
            <div className="flex items-center justify-center gap-2.5">
              <History className="w-3.5 h-3.5 text-white shrink-0" />
              <span className="whitespace-nowrap text-white">Sessions</span>
            </div>
          </LiquidGlass>

          {/* Mobile bottom row: AI Insight & Burn It All */}
          <LiquidGlass
            aberrationIntensity={1.8}
            blurAmount={0.08}
            borderRadius={100}
            displacementScale={30}
            elasticity={0.2}
            padding="10px 16px"
            glowOnHoverOnly={true}
            onClick={handleRequestInsight}
            style={{
              background: 'radial-gradient(circle at 50% 0%, rgba(0, 180, 255, 0.4) 0%, rgba(2, 45, 90, 0.85) 100%)',
              boxShadow: 'inset 0 1px 1px rgba(125, 211, 252, 0.5), 0 0 18px rgba(0, 180, 255, 0.4)',
            }}
            className="w-full sm:w-auto justify-center text-xs font-mono font-semibold tracking-[0.12em] text-cyan-100 border border-cyan-400/50 hover:border-cyan-300 cursor-pointer whitespace-nowrap shrink-0 shadow-md sm:order-1"
          >
            <div className="flex items-center justify-center gap-2.5">
              <Sparkles className="w-3.5 h-3.5 text-cyan-300 animate-pulse shrink-0" />
              <span className="whitespace-nowrap">AI Insight</span>
            </div>
          </LiquidGlass>

          <LiquidGlass
            aberrationIntensity={1.8}
            blurAmount={0.08}
            borderRadius={100}
            displacementScale={30}
            elasticity={0.2}
            padding="10px 16px"
            glowOnHoverOnly={true}
            onClick={handleBurn}
            style={{
              background: 'radial-gradient(circle at 50% 0%, rgba(160, 0, 0, 0.85) 0%, rgba(45, 0, 0, 0.92) 100%)',
              boxShadow: 'inset 0 1px 1px rgba(248, 113, 113, 0.4), 0 0 18px rgba(160, 0, 0, 0.65)',
            }}
            className="w-full sm:w-auto justify-center text-xs font-mono font-semibold tracking-[0.12em] sm:tracking-[0.2em] text-red-100 border border-red-600/80 hover:border-red-400 cursor-pointer whitespace-nowrap shrink-0 shadow-md sm:order-4"
          >
            <div className="flex items-center justify-center gap-2.5">
              <Flame className="w-3.5 h-3.5 text-red-400 shrink-0 animate-pulse" />
              <span className="whitespace-nowrap">Burn It All</span>
            </div>
          </LiquidGlass>
        </div>
      </div>



      {/* AI Insight On-Demand Modal Overlay & Socratic Dialogue */}
      <AnimatePresence>
        {insightModalOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            style={
              keyboardViewport
                ? { top: keyboardViewport.top, height: keyboardViewport.height, bottom: 'auto' }
                : undefined
            }
            className={`fixed inset-x-0 top-0 z-50 bg-black/85 backdrop-blur-2xl flex justify-center sm:inset-0 sm:items-center sm:p-6 ${
              keyboardViewport ? 'items-end p-2' : 'bottom-0 items-center p-3'
            }`}
            onClick={() => setInsightModalOpen(false)}
          >
            <motion.div
              initial={{ scale: 0.92, opacity: 0, y: 20 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.92, opacity: 0, y: 20 }}
              transition={{ duration: 0.3 }}
              className={`w-full max-w-2xl min-h-0 flex flex-col sm:max-h-[90dvh] sm:h-auto ${
                keyboardViewport ? 'h-full max-h-full' : 'max-h-[90dvh]'
              }`}
              onClick={(e) => e.stopPropagation()}
            >
              <LiquidGlass
                aberrationIntensity={1.8}
                blurAmount={0.1}
                borderRadius={keyboardViewport ? 22 : 28}
                displacementScale={35}
                elasticity={0.2}
                padding={keyboardViewport ? '12px 14px' : '24px 24px'}
                style={{
                  background: 'linear-gradient(135deg, rgba(255, 255, 255, 0.08) 0%, rgba(255, 255, 255, 0.02) 100%)',
                  boxShadow: 'inset 0 1px 1px 0 rgba(255, 255, 255, 0.3), 0 35px 90px rgba(0, 0, 0, 0.95)',
                }}
                className={`w-full min-h-0 border border-cyan-500/30 shadow-2xl relative flex flex-col sm:max-h-[90dvh] sm:flex-initial ${
                  keyboardViewport ? 'flex-1 max-h-full' : 'max-h-[90dvh]'
                }`}
              >
                <div className="flex flex-col w-full h-full min-h-0 space-y-3 sm:space-y-4 text-left overflow-hidden">
                  {/* Modal Header */}
                  <div className="flex items-center justify-between border-b border-white/15 pb-3 shrink-0">
                    <div className="flex items-center gap-2 text-xs tracking-[0.25em] uppercase text-zinc-200 font-mono bg-black/60 backdrop-blur-md px-3.5 py-1.5 rounded-full border border-white/10 shadow-lg">
                      <Sparkles className="w-3.5 h-3.5 text-cyan-300" />
                      <span>AI INSIGHT</span>
                    </div>
                    <button
                      onClick={() => setInsightModalOpen(false)}
                      className="text-xs font-mono text-zinc-400 hover:text-white transition-colors cursor-pointer px-3 py-1 rounded-full bg-white/5 hover:bg-white/10 border border-white/10"
                    >
                      Close ✕
                    </button>
                  </div>

                  {insightLoading ? (
                    <div className="py-16 flex flex-col items-center justify-center space-y-4">
                      <div className="w-9 h-9 rounded-full border-2 border-white/20 border-t-white animate-spin" />
                      <span className="text-xs font-mono text-zinc-100 tracking-wider animate-pulse">
                        Looking at the thoughts in your ritual…
                      </span>
                    </div>
                  ) : insightError ? (
                    <div className="py-12 text-center">
                      <p className="text-sm text-red-300" role="alert">{insightError}</p>
                      <button type="button" className="mt-4 underline" onClick={() => void handleRequestInsight()}>Retry</button>
                    </div>
                  ) : (
                    <>
                      {/* Scrollable reflection and chat */}
                      <div
                        ref={chatScrollRef}
                        className={`flex-1 min-h-0 overflow-y-auto overscroll-contain space-y-4 pr-1 pb-2 custom-scrollbar sm:max-h-[62dvh] ${
                          keyboardViewport ? '' : 'max-h-[58dvh]'
                        }`}
                      >
                        {/* Opening reflection */}
                        <div className="p-4 sm:p-5 rounded-2xl bg-black/45 border border-cyan-500/25 shadow-inner space-y-2">
                          <div className="flex items-center gap-2 text-[10px] font-mono tracking-widest text-cyan-300 uppercase font-semibold">
                            <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-pulse" />
                            <span>THOUGHTS FROM THIS RITUAL</span>
                          </div>
                          <div className="text-sm sm:text-base font-sans text-zinc-100 leading-relaxed whitespace-pre-wrap">
                            {insightResult}
                          </div>
                        </div>

                        {/* Message Stream */}
                        <div className="space-y-3 pt-1">
                          {chatMessages.map((msg) => (
                            <div
                              key={msg.id}
                              className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
                            >
                              <div className="text-[10px] font-mono text-zinc-400 mb-1 px-1">
                                {msg.role === 'user' ? 'YOU' : 'SELF-HAUL AI'}
                              </div>
                              <div
                                className={`p-3.5 sm:p-4 rounded-2xl max-w-[88%] text-sm font-sans leading-relaxed ${
                                  msg.role === 'user'
                                    ? 'bg-zinc-800/90 text-white border border-white/20 shadow-md'
                                    : 'bg-black/60 text-zinc-100 border-l-2 border-l-cyan-400 border border-white/10 shadow-lg whitespace-pre-wrap'
                                }`}
                              >
                                {msg.content}
                              </div>
                            </div>
                          ))}

                          {isSendingChat && (
                            <div className="flex flex-col items-start space-y-1">
                              <span className="text-[10px] font-mono text-zinc-400 px-1">SELF-HAUL AI</span>
                              <div className="p-3.5 rounded-2xl bg-black/60 border border-white/10 flex items-center gap-2">
                                <div className="w-4 h-4 rounded-full border-2 border-cyan-400/30 border-t-cyan-400 animate-spin" />
                                <span className="text-xs font-mono text-zinc-300 animate-pulse">
                                  Reflecting…
                                </span>
                              </div>
                            </div>
                          )}
                        </div>
                      </div>

                      {chatError && <p className="text-xs text-red-300" role="alert">{chatError}</p>}
                      {/* Bottom Chat Input Bar */}
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          handleSendChatMessage();
                        }}
                        className="pt-2 border-t border-white/10 shrink-0 flex items-center gap-2"
                      >
                        <input
                          type="text"
                          maxLength={10_000}
                          value={chatInput}
                          onChange={(e) => setChatInput(e.target.value)}
                          placeholder="Ask a follow-up…"
                          disabled={isSendingChat}
                          className="flex-1 min-w-0 px-4 py-2.5 rounded-xl bg-black/50 border border-white/15 focus:border-cyan-400/60 text-white placeholder-zinc-400 text-base sm:text-sm font-sans focus:outline-none transition-colors"
                        />
                        <button
                          type="submit"
                          disabled={!chatInput.trim() || isSendingChat}
                          className="p-2.5 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/35 border border-cyan-500/40 text-cyan-200 hover:text-white transition-all disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer flex items-center justify-center shrink-0"
                          title="Send message"
                        >
                          <Send className="w-4 h-4" />
                        </button>
                      </form>
                    </>
                  )}

                </div>
              </LiquidGlass>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

    </div>
  );
};

