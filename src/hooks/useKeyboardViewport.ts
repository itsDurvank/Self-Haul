'use client';

import { useEffect, useState } from 'react';

export interface KeyboardViewport {
  top: number;
  height: number;
}

interface UseKeyboardViewportOptions {
  enabled?: boolean;
  maxWidth?: number;
  lockBodyWhenOpen?: boolean;
  minHeight?: number;
}

/**
 * Tracks the visible viewport above the soft keyboard on iOS Safari and
 * Android browsers that don't shrink the layout viewport with the keyboard.
 */
export function useKeyboardViewport({
  enabled = true,
  maxWidth = 640,
  lockBodyWhenOpen = false,
  minHeight = 220,
}: UseKeyboardViewportOptions = {}): KeyboardViewport | null {
  const [viewport, setViewport] = useState<KeyboardViewport | null>(null);

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') {
      setViewport(null);
      return;
    }

    const vv = window.visualViewport;
    const isMobile = () => window.innerWidth < maxWidth;
    const timers: number[] = [];
    let wasKeyboardOpen = false;

    const update = () => {
      if (!isMobile() || !vv) {
        wasKeyboardOpen = false;
        setViewport(null);
        return;
      }

      const heightDiff = window.innerHeight - vv.height;
      if (heightDiff > 80) {
        wasKeyboardOpen = true;
        setViewport({
          top: Math.max(0, Math.round(vv.offsetTop)),
          height: Math.max(minHeight, Math.round(vv.height)),
        });
      } else {
        if (wasKeyboardOpen && window.scrollY > 0) {
          window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
        }
        wasKeyboardOpen = false;
        setViewport(null);
      }
    };

    const scheduleUpdate = () => {
      update();
      [60, 180, 320, 500].forEach((delay) => {
        timers.push(window.setTimeout(update, delay));
      });
    };

    update();
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', scheduleUpdate);
    window.addEventListener('focusin', scheduleUpdate);
    window.addEventListener('focusout', scheduleUpdate);

    return () => {
      timers.forEach((id) => window.clearTimeout(id));
      vv?.removeEventListener('resize', update);
      vv?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', scheduleUpdate);
      window.removeEventListener('focusin', scheduleUpdate);
      window.removeEventListener('focusout', scheduleUpdate);
      setViewport(null);
    };
  }, [enabled, maxWidth, minHeight]);

  useEffect(() => {
    if (!enabled || !lockBodyWhenOpen || !viewport || typeof document === 'undefined') return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [enabled, lockBodyWhenOpen, viewport]);

  return viewport;
}
