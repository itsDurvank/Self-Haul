'use client';

import React, { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { LiquidGlass } from '@/components/ui/LiquidGlass';
import { soundEngine } from '@/lib/audio';

interface InstallPromptEvent extends Event {
  prompt(): Promise<unknown>;
}

export const InstallPwaButton: React.FC = () => {
  const [deferredPrompt, setDeferredPrompt] = useState<InstallPromptEvent | null>(null);

  useEffect(() => {
    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as InstallPromptEvent);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    return () => window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
  }, []);

  const handleInstallClick = async () => {
    if (!deferredPrompt) return;
    soundEngine.playButtonClickSound();
    setDeferredPrompt(null);
    await deferredPrompt.prompt().catch(() => undefined);
  };

  if (!deferredPrompt) return null;

  return (
    <LiquidGlass
      aberrationIntensity={1.5}
      blurAmount={0.06}
      borderRadius={100}
      displacementScale={30}
      elasticity={0.25}
      padding="6px 14px"
      onClick={handleInstallClick}
      className="flex items-center gap-2 text-xs font-mono font-semibold text-zinc-200 hover:text-white cursor-pointer transition-all border border-white/20 hover:border-white/50"
      title="Install Self-Haul as native app"
    >
      <Download className="w-3.5 h-3.5 text-zinc-300 animate-bounce" />
      <span>INSTALL APP</span>
    </LiquidGlass>
  );
};
