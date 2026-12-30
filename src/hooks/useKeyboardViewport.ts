'use client';

import { useEffect, useState } from 'react';

export interface KeyboardViewportState {
  bottomOffset: number;
  isKeyboardOpen: boolean;
}

interface UseKeyboardViewportOptions {
  enabled?: boolean;
  maxWidth?: number;
}

/**
 * Computes the height of the soft keyboard covering the bottom of the layout viewport.
 *
 * Uses `window.innerHeight - (vv.height + vv.offsetTop)` instead of moving a
 * full-screen `position: fixed` container with `top: vv.offsetTop`, which avoids
 * iOS Safari's compositor clipping and double-offset gap above the keyboard.
 */
export function useKeyboardViewport({
  enabled = true,
  maxWidth = 640,
}: UseKeyboardViewportOptions = {}): KeyboardViewportState {
  const [state, setState] = useState<KeyboardViewportState>({
    bottomOffset: 0,
    isKeyboardOpen: false,
  });

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') {
      setState({ bottomOffset: 0, isKeyboardOpen: false });
      return;
    }

    const vv = window.visualViewport;
    const isMobile = () => window.innerWidth < maxWidth;
    const timers: number[] = [];

    const update = () => {
      if (!isMobile() || !vv) {
        setState({ bottomOffset: 0, isKeyboardOpen: false });
        return;
      }

      const heightDiff = window.innerHeight - vv.height;
      const isKeyboardOpen = heightDiff > 80;
      const bottomOffset = isKeyboardOpen
        ? Math.max(0, Math.round(window.innerHeight - (vv.height + vv.offsetTop)))
        : 0;

      setState((prev) =>
        prev.bottomOffset === bottomOffset && prev.isKeyboardOpen === isKeyboardOpen
          ? prev
          : { bottomOffset, isKeyboardOpen }
      );
    };

    const scheduleUpdate = () => {
      update();
      [50, 120, 220, 350, 500].forEach((delay) => {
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
      setState({ bottomOffset: 0, isKeyboardOpen: false });
    };
  }, [enabled, maxWidth]);

  return state;
}
