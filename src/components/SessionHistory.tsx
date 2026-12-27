'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowLeft, ChevronDown, ChevronUp, History, Sparkles } from 'lucide-react';
import { LiquidGlass } from '@/components/ui/LiquidGlass';
import { soundEngine } from '@/lib/audio';

interface SavedSessionEntry {
  id: string;
  question: string;
  rephrasedText: string | null;
  answer: string | null;
  skipped: boolean;
}

interface SavedSessionGroup {
  sessionId: string;
  dateIso: string;
  entries: SavedSessionEntry[];
}


interface SessionHistoryProps {
  userId: string;
  save: Promise<boolean>;
  onClose: () => void;
  onDeleted: (sessionId: string, ids: string[]) => void;
}

function formatDate(dateIso: string) {
  return new Date(dateIso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function SessionHistory({ userId, save, onClose, onDeleted }: SessionHistoryProps) {
  const [sessionsLoading, setSessionsLoading] = useState(true);
  const [sessionsList, setSessionsList] = useState<SavedSessionGroup[]>([]);
  const [sessionsExpandedMap, setSessionsExpandedMap] = useState<Record<string, boolean>>({});
  const [selectedSession, setSelectedSession] = useState<SavedSessionGroup | null>(null);
  const [error, setError] = useState('');
  const [saveFailed, setSaveFailed] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const deleteDialog = useRef<HTMLDialogElement>(null);

  const loadSessions = useCallback(async (signal?: AbortSignal) => {
    try {
      const saved = await save;
      if (signal?.aborted) return;
      setSaveFailed(!saved);
      const response = await fetch('/api/sessions', {
        cache: 'no-store', signal, headers: { 'x-self-haul-account': userId },
      });
      if (!response.ok) throw new Error('Could not load sessions.');
      const data = await response.json();
      if (!signal?.aborted) {
        setSessionsList(data.sessions);
        setError('');
      }
    } catch {
      if (!signal?.aborted) setError('Could not load sessions. Try again.');
    } finally {
      if (!signal?.aborted) setSessionsLoading(false);
    }
  }, [save, userId]);

  useEffect(() => {
    const controller = new AbortController();
    void save.then(() => {
      if (!controller.signal.aborted) void loadSessions(controller.signal);
    });
    return () => controller.abort();
  }, [loadSessions, save]);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape' || deleting || deleteDialog.current?.open) return;
      setError('');
      if (selectedSession) setSelectedSession(null);
      else onClose();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [deleting, selectedSession, onClose]);

  async function deleteSession(session: SavedSessionGroup) {
    setDeleting(true);
    setError('');
    try {
      const ids = session.entries.map((entry) => entry.id);
      const response = await fetch('/api/sessions', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId, sessionId: session.sessionId, questionIds: ids }),
      });
      if (!response.ok) throw new Error('Could not delete session.');
      onDeleted(session.sessionId, ids);
      setSessionsList((previous) => previous.filter((item) => item.sessionId !== session.sessionId));
      setSelectedSession(null);
    } catch {
      setError('Could not delete this session. Try again.');
    } finally {
      setDeleting(false);
    }
  }

  function toggleSessionEntryExpand(entryId: string) {
    soundEngine.playButtonClickSound();
    setSessionsExpandedMap((previous) => ({ ...previous, [entryId]: !previous[entryId] }));
  }

  return (
    <motion.div
      role="dialog"
      aria-modal="true"
      aria-label="Sessions"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.25 }}
      className="fixed inset-0 z-50 bg-[#030306] overflow-y-auto custom-scrollbar flex flex-col text-white select-none"
    >

      {/* SCREEN 1: THE SESSIONS GRID (Strictly just boxes) */}
      {!selectedSession ? (
        <div className="relative z-10 w-full min-h-screen flex flex-col px-6 py-8 sm:px-12 sm:py-10 lg:px-16 lg:py-12">
          {/* Top Navigation Bar: "SESSIONS" matching the Private Ritual pill & Portal font */}
          <div className="w-full flex items-center justify-between pb-6 border-b border-white/10 shrink-0">
            <div className="inline-flex items-center gap-2.5 px-5 py-2 rounded-full bg-black/50 backdrop-blur-xl border border-white/15 shadow-[0_4px_20px_rgba(0,0,0,0.8),inset_0_1px_1px_rgba(255,255,255,0.2)]">
              <Sparkles className="w-3.5 h-3.5 text-zinc-200 shrink-0" />
              <h1 className="text-xs sm:text-sm md:text-base font-mono font-medium tracking-[0.3em] uppercase text-white">
                SESSIONS
              </h1>
            </div>
          </div>

          {/* Content: Grid of strictly just boxes */}
          <div className="w-full flex-1 mt-8">
            {saveFailed && (
              <p className="mb-5 text-sm text-amber-200" role="status">
                Your current ritual could not be saved. Return to the ritual to retry the save.
              </p>
            )}
            {sessionsLoading ? (
              <div className="w-full py-32 flex flex-col items-center justify-center space-y-4">
                <div className="w-8 h-8 rounded-full border-2 border-white/20 border-t-white animate-spin" />
                <span className="text-xs font-mono text-zinc-300 tracking-[0.25em] uppercase">
                  Loading archives...
                </span>
              </div>
            ) : error ? (
              <div className="py-20 text-center">
                <p className="text-sm text-red-300" role="alert">{error}</p>
                <button type="button" className="mt-4 underline" onClick={() => void loadSessions()}>Retry</button>
              </div>
            ) : sessionsList.length === 0 ? (
              <div className="w-full py-32 flex flex-col items-center justify-center text-center space-y-3">
                <History className="w-12 h-12 text-zinc-500 mb-2" />
                <h3 className="text-sm font-mono tracking-[0.2em] uppercase text-zinc-200">No Previous Sessions Yet</h3>
                <p className="text-xs font-mono text-zinc-400 max-w-sm">
                  Your doubts and reflections are saved here as you write.
                </p>
              </div>
            ) : (
              <div className="w-full grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-6 items-start pb-20">
                {sessionsList.map((session, sIdx) => (
                  <motion.button
                    type="button"
                    key={session.sessionId}
                    initial={{ opacity: 0, y: 15 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ delay: sIdx * 0.05 }}
                    whileHover={{ scale: 1.02, y: -2 }}
                    whileTap={{ scale: 0.98 }}
                    onClick={() => {
                      soundEngine.playButtonClickSound();
                      setSelectedSession(session);
                    }}
                    className="cursor-pointer group"
                  >
                    <LiquidGlass
                      aberrationIntensity={1.5}
                      blurAmount={0.06}
                      borderRadius={24}
                      displacementScale={30}
                      elasticity={0.2}
                      padding="24px 26px"
                      saturation={120}
                      glowOnHoverOnly={true}
                      style={{
                        background: 'radial-gradient(circle at 50% 0%, rgba(35, 40, 52, 0.75) 0%, rgba(12, 14, 20, 0.9) 100%)',
                        boxShadow: 'inset 0 1px 1px rgba(255, 255, 255, 0.2), 0 10px 30px rgba(0, 0, 0, 0.7)',
                      }}
                      className="w-full min-h-[140px] sm:min-h-[155px] border border-white/15 group-hover:border-white/40 transition-all duration-300 flex flex-col justify-between"
                    >
                      <div className="w-full flex flex-col justify-between h-full space-y-6 text-left">
                        {/* Top-Left Date (strictly matching the Paint sketch) */}
                        <div className="space-y-1.5">
                          <span className="text-[10px] font-mono text-zinc-400 uppercase tracking-[0.3em] block font-semibold">
                            DATE
                          </span>
                          <h3 className="text-sm sm:text-base font-mono font-semibold tracking-[0.15em] uppercase text-white group-hover:text-zinc-100 transition-colors">
                            {formatDate(session.dateIso)}
                          </h3>
                        </div>

                        {/* Bottom Footer Info inside Box */}
                        <div className="flex items-center justify-between pt-3 border-t border-white/10 text-xs font-mono tracking-wider text-zinc-400">
                          <span>
                            {session.entries.length} {session.entries.length === 1 ? 'ENTRY' : 'ENTRIES'}
                          </span>
                          <span className="text-white/80 group-hover:text-white transition-colors tracking-widest uppercase">
                            [ OPEN ]
                          </span>
                        </div>
                      </div>
                    </LiquidGlass>
                  </motion.button>
                ))}
              </div>
            )}
          </div>
        </div>
      ) : (
        /* SCREEN 2: DEDICATED SESSION CHAT / DETAILS SCREEN */
        <div className="relative z-10 w-full min-h-screen flex flex-col px-6 py-8 sm:px-12 sm:py-10 lg:px-16 lg:py-12">
          {/* Top Header of the Detail Screen */}
          <div className="w-full flex items-center justify-between pb-6 border-b border-white/10 shrink-0">
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
              <div className="inline-flex items-center gap-2.5 px-4 py-1.5 rounded-full bg-black/50 backdrop-blur-xl border border-white/15 shadow-[0_4px_20px_rgba(0,0,0,0.6),inset_0_1px_1px_rgba(255,255,255,0.2)] w-fit">
                <Sparkles className="w-3.5 h-3.5 text-zinc-200" />
                <h2 className="text-xs sm:text-sm font-mono font-semibold tracking-[0.25em] uppercase text-white">
                  {formatDate(selectedSession.dateIso)}
                </h2>
              </div>
              <span className="text-xs font-mono tracking-wider text-zinc-400">
                {selectedSession.entries.length} {selectedSession.entries.length === 1 ? 'entry' : 'entries'} in this ritual
              </span>
            </div>

            <button
              type="button"
              onClick={() => deleteDialog.current?.showModal()}
              disabled={deleting}
              className="ml-3 shrink-0 rounded-full border border-red-400/50 px-3 py-2 text-xs text-red-200 hover:bg-red-500/15 disabled:opacity-50"
            >
              {deleting ? 'Deleting…' : 'Delete session'}
            </button>
          </div>

          <dialog
            ref={deleteDialog}
            aria-labelledby="delete-session-title"
            aria-describedby="delete-session-description"
            className="fixed inset-0 m-auto h-fit w-[calc(100%-2rem)] max-w-md rounded-2xl border border-white/15 bg-[#141417] p-6 text-white shadow-2xl backdrop:bg-black/75"
          >
            <h3 id="delete-session-title" className="text-lg font-semibold">Delete this session?</h3>
            <p id="delete-session-description" className="mt-2 text-sm leading-relaxed text-zinc-300">
              This removes the session and its saved entries from Sessions and AI memory.
            </p>
            <div className="mt-6 flex flex-wrap justify-end gap-3">
              <button
                type="button"
                className="rounded-full border border-white/25 px-4 py-2 text-sm hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-offset-2"
                onClick={() => deleteDialog.current?.close()}
              >
                Cancel
              </button>
              <button
                type="button"
                className="rounded-full border border-red-400/50 px-4 py-2 text-sm text-red-200 hover:bg-red-500/15 focus-visible:outline-2 focus-visible:outline-offset-2"
                onClick={() => {
                  deleteDialog.current?.close();
                  void deleteSession(selectedSession);
                }}
              >
                Delete permanently
              </button>
            </div>
          </dialog>

          {error && <p className="pt-4 text-sm text-red-300" role="alert">{error}</p>}
          {/* Scrollable Q&A Cards matching reviewing section UI */}
          <div className="w-full max-w-3xl mx-auto my-6 space-y-4 pb-24">
            {selectedSession.entries.map((entry, idx) => {
              const isExpanded = !!sessionsExpandedMap[entry.id];

              return (
                <motion.div
                  key={entry.id}
                  initial={{ opacity: 0, y: 15 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: idx * 0.05 }}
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
                    onClick={() => toggleSessionEntryExpand(entry.id)}
                    style={{
                      background: 'linear-gradient(135deg, rgba(255, 255, 255, 0.08) 0%, rgba(255, 255, 255, 0.02) 100%)',
                      boxShadow: 'inset 0 1px 1px 0 rgba(255, 255, 255, 0.4), 0 10px 30px rgba(0, 0, 0, 0.3)',
                    }}
                    className="w-full border border-white/25 hover:border-white/45 transition-all duration-300 cursor-pointer"
                  >
                    <div className="w-full flex flex-col space-y-3 text-left">
                      {/* Card Header: ENTRY # & Expand Toggle (pure white text) */}
                      <div className="flex items-center justify-between gap-4 pb-0.5 border-b border-white/10 pb-2">
                        <span className="text-xs font-mono font-semibold text-white uppercase tracking-[0.2em]">
                          ENTRY {idx + 1}
                        </span>
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] font-mono text-zinc-400">
                            {isExpanded ? 'Collapse' : 'Tap to expand'}
                          </span>
                          {isExpanded ? (
                            <ChevronUp className="w-4 h-4 text-white" />
                          ) : (
                            <ChevronDown className="w-4 h-4 text-zinc-400" />
                          )}
                        </div>
                      </div>

                      {/* 1. ORIGINAL DOUBT */}
                      <div className="space-y-1">
                        <span className="text-[10px] font-mono text-zinc-400 uppercase tracking-widest font-semibold block">
                          ORIGINAL DOUBT
                        </span>
                        <div className={`text-sm sm:text-base font-sans text-zinc-200 font-normal leading-relaxed ${!isExpanded ? 'line-clamp-1' : ''}`}>
                          &ldquo;{entry.question}&rdquo;
                        </div>
                      </div>

                      {/* Animated Expandable Narration & Response */}
                      <AnimatePresence>
                        {isExpanded && (
                          <motion.div
                            initial={{ opacity: 0, height: 0 }}
                            animate={{ opacity: 1, height: 'auto' }}
                            exit={{ opacity: 0, height: 0 }}
                            transition={{ duration: 0.25 }}
                            className="space-y-3 pt-2 border-t border-white/10 overflow-hidden"
                          >
                            {/* 2. THIRD-PERSON NARRATION */}
                            {entry.rephrasedText && (
                              <div className="space-y-1 bg-white/[0.03] p-3 rounded-xl border border-white/10">
                                <span className="text-[10px] font-mono text-white uppercase tracking-widest font-semibold block">
                                  THIRD-PERSON NARRATION
                                </span>
                                <p className="text-sm font-serif italic text-zinc-200 leading-relaxed">
                                  {entry.rephrasedText}
                                </p>
                              </div>
                            )}

                            {/* 3. YOUR RESPONSE */}
                            <div className="space-y-1 bg-white/[0.02] p-3 rounded-xl border border-white/5">
                              <span className="text-[10px] font-mono text-white uppercase tracking-widest font-semibold block">
                                YOUR RESPONSE
                              </span>
                              {entry.skipped ? (
                                <p className="text-sm font-sans italic text-zinc-400">[Skipped]</p>
                              ) : entry.answer ? (
                                <p className="text-sm sm:text-base font-sans text-zinc-100 leading-relaxed whitespace-pre-wrap">
                                  {entry.answer}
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
        </div>
      )}

      {/* Bottom-Left Floating Back Button: hierarchically takes user back to sessions preview or back to ritual */}
      <motion.div
        role="dialog"
        aria-modal="true"
        aria-label="Sessions"
        initial={{ opacity: 0, scale: 0.9, y: 12 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.9, y: 12 }}
        whileHover={{ scale: 1.05, y: -2 }}
        whileTap={{ scale: 0.93, y: 1 }}
        transition={{ type: 'spring', stiffness: 450, damping: 20 }}
        className="fixed bottom-6 left-6 sm:bottom-8 sm:left-8 z-50 pointer-events-auto"
      >
        <LiquidGlass
          aberrationIntensity={1.5}
          blurAmount={0.08}
          borderRadius={999}
          displacementScale={30}
          elasticity={0.25}
          padding="12px"
          onClick={() => {
            soundEngine.playButtonClickSound();
            if (deleting) return;
            setError('');
            if (selectedSession) {
              setSelectedSession(null);
            } else {
              onClose();
            }
          }}
          style={{
            background: 'radial-gradient(circle at 50% 0%, rgba(35, 40, 52, 0.75) 0%, rgba(12, 14, 20, 0.85) 100%)',
            boxShadow: 'inset 0 1px 1px rgba(255, 255, 255, 0.25), 0 4px 12px rgba(0, 0, 0, 0.4)',
          }}
          className="flex items-center justify-center text-zinc-200 hover:text-white cursor-pointer transition-all duration-300 focus:outline-none border border-white/25 hover:border-white/50 shadow-2xl"
          title={selectedSession ? 'Back to Sessions Preview' : 'Back to Ritual'}
        >
          <ArrowLeft className="w-5 h-5 text-zinc-100" />
        </LiquidGlass>
      </motion.div>
    </motion.div>
  );
}
