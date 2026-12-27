"use client";

import React, { useEffect, useRef, useState, useMemo } from "react";
import { cn } from "@/lib/utils";
import { FAMOUS_QUOTES } from "@/data/quotes";

const FLAP_CHARS = " ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$()-+&=;:'\"%,./?°";

const BOARD_ROWS = 6;
const BOARD_COLS = 22;

const BASE_COL_DELAY = 30;
const BASE_ROW_DELAY = 20;
const BASE_STEP_MS = 55;
const BASE_FLIP_S = 0.35;
const BASE_TOTAL_S =
  ((BOARD_COLS - 1) * BASE_COL_DELAY +
    (BOARD_ROWS - 1) * BASE_ROW_DELAY +
    8 * BASE_STEP_MS) /
  1000;

export type AccentColor = {
  top: string;
  bottom: string;
  text: string;
};

export const ACCENT_COLORS: AccentColor[] = [
  { top: "bg-red-600", bottom: "bg-red-700", text: "text-white" },
  { top: "bg-orange-500", bottom: "bg-orange-600", text: "text-white" },
  { top: "bg-yellow-400", bottom: "bg-yellow-500", text: "text-neutral-950" },
  { top: "bg-emerald-600", bottom: "bg-emerald-700", text: "text-white" },
  { top: "bg-blue-600", bottom: "bg-blue-700", text: "text-white" },
  { top: "bg-purple-600", bottom: "bg-purple-700", text: "text-white" },
  { top: "bg-white", bottom: "bg-neutral-200", text: "text-neutral-950" },
  { top: "bg-yellow-400", bottom: "bg-blue-600", text: "text-neutral-950" },
  { top: "bg-blue-600", bottom: "bg-yellow-400", text: "text-white" },
];

const CELL_TEXT_STYLE: React.CSSProperties = {
  fontSize: "clamp(9px, 2vw, 22px)",
  lineHeight: 1,
  fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
  fontWeight: 800,
};

// ── Individual Split-Flap Character ───────────────────────────────────

const textClass = "absolute inset-x-0 flex select-none items-center justify-center tracking-wider";
const flapHalf = "absolute inset-x-0 h-[calc(50%-0.5px)] overflow-hidden";

const FlapCell = React.memo(function FlapCell() {
  return (
    <div data-flap-cell className="relative flex aspect-[3/5] flex-col overflow-hidden rounded-[3px] border border-[#23232c] bg-[#141417] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] select-none">
      <div className="relative flex-1 perspective-dramatic transform-3d">
        <div className="absolute inset-y-0 inset-x-0 z-40 pointer-events-none flex items-center justify-between px-[0.5px]">
          <div className="h-1.5 w-[2px] rounded-r-sm bg-[#0a0a0c]" />
          <div className="h-1.5 w-[2px] rounded-l-sm bg-[#0a0a0c]" />
        </div>
        <div data-flap-panel className={cn(flapHalf, "top-0 rounded-t-[2px] bg-[#141417]")}>
          <div data-flap-letter className={cn(textClass, "top-0 h-[200%] text-white")} style={CELL_TEXT_STYLE}>{"\u00A0"}</div>
        </div>
        <div data-flap-panel className={cn(flapHalf, "bottom-0 rounded-b-[2px] bg-[#141417]")}>
          <div data-flap-letter className={cn(textClass, "bottom-0 h-[200%] text-white")} style={CELL_TEXT_STYLE}>{"\u00A0"}</div>
          <div className="absolute inset-x-0 bottom-[2px] flex flex-col gap-[2px] px-1 opacity-25 pointer-events-none">
            <div className="h-[0.5px] w-full bg-black" />
            <div className="h-[0.5px] w-full bg-black" />
          </div>
          <div data-flap-animation className="pointer-events-none absolute inset-0 bg-[linear-gradient(to_bottom,rgba(0,0,0,0.7),transparent_60%)] opacity-0" />
        </div>
        <div data-flap-panel data-flap-animation className={cn(flapHalf, "invisible top-0 z-10 origin-bottom rounded-t-[2px] backface-hidden transform-3d bg-[#1a1a1f]")}>
          <div data-flap-letter className={cn(textClass, "top-0 h-[200%] text-white")} style={CELL_TEXT_STYLE}>{"\u00A0"}</div>
          <div data-flap-animation className="pointer-events-none absolute inset-0 bg-[linear-gradient(to_bottom,transparent,rgba(0,0,0,0.85))] opacity-0" />
        </div>
        <div data-flap-panel data-flap-animation className={cn(flapHalf, "invisible bottom-0 z-10 origin-top rounded-b-[2px] backface-hidden transform-3d bg-[#141417]")}>
          <div data-flap-letter className={cn(textClass, "bottom-0 h-[200%] text-white")} style={CELL_TEXT_STYLE}>{"\u00A0"}</div>
          <div data-flap-animation className="pointer-events-none absolute inset-0 bg-[linear-gradient(to_top,transparent,rgba(0,0,0,0.6))] opacity-0" />
        </div>
        <div className="pointer-events-none absolute inset-x-0 top-1/2 z-30 h-[1.5px] -translate-y-[0.75px] bg-[#070709] shadow-[0_0.5px_0_rgba(255,255,255,0.06)]" />
      </div>
    </div>
  );
});

function createFlapAnimations(element: HTMLElement, duration: number) {
  const [castShadow, top, topShade, bottom, bottomShade] =
    element.querySelectorAll<HTMLElement>("[data-flap-animation]");
  const bottomDuration = duration * 0.85;
  const delay = duration * 0.45;
  return [
    new KeyframeEffect(castShadow, [{ opacity: 0.6 }, { opacity: 0 }], { duration: duration * 1.2, easing: "ease-out" }),
    new KeyframeEffect(top, [
      { transform: "rotateX(0deg)", visibility: "visible" },
      { transform: "rotateX(-100deg)", visibility: "visible" },
    ], { duration, easing: "cubic-bezier(0.55, 0.055, 0.675, 0.19)" }),
    new KeyframeEffect(topShade, [{ opacity: 0 }, { opacity: 0.8 }], { duration }),
    new KeyframeEffect(bottom, [
      { transform: "rotateX(90deg)", visibility: "visible" },
      { transform: "rotateX(0deg)", visibility: "visible" },
    ], { duration: bottomDuration, delay, easing: "cubic-bezier(0.33, 1.55, 0.64, 1)" }),
    new KeyframeEffect(bottomShade, [{ opacity: 0.5 }, { opacity: 0 }], { duration: bottomDuration, delay }),
  ].map((effect) => new Animation(effect, document.timeline));
}

function animateBoard(grid: HTMLDivElement, board: string[][], colDelay: number, rowDelay: number, stepMs: number, flipMs: number) {
  const elements = grid.querySelectorAll<HTMLElement>("[data-flap-cell]");
  const start = performance.now();
  const cells = board.flatMap((row, rowIndex) => row.flatMap((character, colIndex) => {
    const element = elements[rowIndex * BOARD_COLS + colIndex];
    const panels = [...element.querySelectorAll<HTMLElement>("[data-flap-panel]")];
    const letters = [...element.querySelectorAll<HTMLElement>("[data-flap-letter]")];
    const target = FLAP_CHARS.includes(character.toUpperCase()) ? character.toUpperCase() : " ";
    const current = letters[0].textContent === "\u00A0" ? " " : letters[0].textContent ?? " ";
    if (current === target && !element.dataset.scrambling) return [];

    return [{
      element, panels, letters, target, current,
      delay: rowIndex * rowDelay + colIndex * colDelay,
      totalSteps: target === " " ? 6 + Math.floor(Math.random() * 6) : 20 + Math.floor(Math.random() * 10),
      step: 0,
      accent: ACCENT_COLORS[Number(element.dataset.accent)] ?? null,
      animations: [] as Animation[],
    }];
  }));

  let frame = 0;
  function tick(now: number) {
    let hasWork = false;
    for (const cell of cells) {
      if (cell.step === cell.totalSteps) continue;
      const nextStep = Math.min(cell.totalSteps, Math.floor((now - start - cell.delay) / stepMs) + 1);
      if (nextStep <= cell.step) {
        hasWork = true;
        continue;
      }

      cell.step = nextStep;
      const final = nextStep === cell.totalSteps;
      const previous = cell.current;
      const previousAccent = cell.accent;
      cell.current = final
        ? cell.target
        : FLAP_CHARS[1 + Math.floor(Math.random() * (FLAP_CHARS.length - 1))];
      const accentIndex = !final && Math.random() < 0.25 ? Math.floor(Math.random() * ACCENT_COLORS.length) : -1;
      cell.accent = ACCENT_COLORS[accentIndex] ?? null;
      cell.element.dataset.accent = String(accentIndex);
      if (final) delete cell.element.dataset.scrambling;
      else cell.element.dataset.scrambling = "1";

      const [top, bottom, oldTop, newBottom] = cell.panels;
      for (const [panel, previousColor, nextColor] of [
        [top, previousAccent?.top ?? "bg-[#141417]", cell.accent?.top ?? "bg-[#141417]"],
        [bottom, previousAccent?.bottom ?? "bg-[#141417]", cell.accent?.bottom ?? "bg-[#141417]"],
        [oldTop, oldTop.dataset.color ?? "bg-[#1a1a1f]", previousAccent?.top ?? "bg-[#1a1a1f]"],
        [newBottom, previousAccent?.bottom ?? "bg-[#141417]", cell.accent?.bottom ?? "bg-[#141417]"],
      ] as const) {
        if (previousColor !== nextColor) panel.classList.replace(previousColor, nextColor);
      }
      oldTop.dataset.color = previousAccent?.top ?? "bg-[#1a1a1f]";

      cell.letters.forEach((letter, index) => {
        const character = index === 2 ? previous : cell.current;
        const color = (index === 2 ? previousAccent : cell.accent)?.text ?? "text-white";
        const oldColor = letter.dataset.color ?? "text-white";
        if (oldColor !== color) {
          letter.classList.replace(oldColor, color);
          letter.dataset.color = color;
        }
        const glyph = character === " " ? "\u00A0" : character;
        if (letter.textContent !== glyph && letter.firstChild) letter.firstChild.nodeValue = glyph;
      });

      if (!cell.animations.length) cell.animations = createFlapAnimations(cell.element, flipMs);
      for (const animation of cell.animations) {
        animation.currentTime = 0;
        animation.play();
      }
      if (!final) hasWork = true;
    }
    if (hasWork) frame = requestAnimationFrame(tick);
  }
  if (cells.length) frame = requestAnimationFrame(tick);

  return () => {
    cancelAnimationFrame(frame);
    for (const cell of cells) {
      for (const animation of cell.animations) animation.cancel();
    }
  };
}

function wrapParagraph(paragraph: string, maxCols: number): string[] {
  const lines: string[] = [];
  const words = paragraph.split(/[ \t]+/).filter(Boolean);
  let currentLine = "";

  for (const word of words) {
    if (word.length > maxCols) {
      if (currentLine) {
        lines.push(currentLine);
        currentLine = "";
      }
      lines.push(word.slice(0, maxCols));
      continue;
    }

    if (!currentLine) {
      currentLine = word;
    } else if (currentLine.length + 1 + word.length <= maxCols) {
      currentLine += " " + word;
    } else {
      lines.push(currentLine);
      currentLine = word;
    }
  }

  if (currentLine) lines.push(currentLine);
  return lines;
}

function wrapText(input: string, maxCols: number): string[] {
  return input
    .split("\n")
    .flatMap((paragraph) =>
      paragraph.trim() === "" ? [""] : wrapParagraph(paragraph, maxCols)
    );
}

// ── Main TextFlippingBoard Component ──────────────────────────────────

export interface TextFlippingBoardProps {
  rows?: string[];
  text?: string;
  className?: string;
  /** Total animation duration in seconds. Defaults to ~1.2s. */
  duration?: number;
  /** Auto rotation interval in ms (default 6500ms) */
  quoteIntervalMs?: number;
}

export function TextFlippingBoard({
  text: explicitText,
  className,
  duration = BASE_TOTAL_S,
  quoteIntervalMs = 9500,
}: TextFlippingBoardProps) {
  const gridRef = useRef<HTMLDivElement>(null);
  const [quoteIndex, setQuoteIndex] = useState(() =>
    Math.floor(Math.random() * FAMOUS_QUOTES.length)
  );

  // Automatically cycle through random famous quotes if no explicit text is provided
  useEffect(() => {
    if (explicitText) return;
    const timer = setInterval(() => {
      setQuoteIndex(Math.floor(Math.random() * FAMOUS_QUOTES.length));
    }, quoteIntervalMs);
    return () => clearInterval(timer);
  }, [explicitText, quoteIntervalMs]);

  const currentDisplay = useMemo(() => {
    if (explicitText) return explicitText;
    const q = FAMOUS_QUOTES[quoteIndex] || FAMOUS_QUOTES[0];
    return `"${q.text.toUpperCase()}"\n- ${q.author.toUpperCase()}`;
  }, [explicitText, quoteIndex]);

  const scale = Math.max(duration, 0.01) / BASE_TOTAL_S;
  const colDelay = BASE_COL_DELAY * scale;
  const rowDelay = BASE_ROW_DELAY * scale;
  const stepMs = BASE_STEP_MS * scale;
  const flipDur = Math.min(0.6, Math.max(0.15, BASE_FLIP_S * scale));

  const board = useMemo(() => {
    const grid: string[][] = Array.from({ length: BOARD_ROWS }, () =>
      Array.from({ length: BOARD_COLS }, () => " ")
    );

    const lines = wrapText(currentDisplay, BOARD_COLS).slice(0, BOARD_ROWS);
    const startRow = Math.max(0, Math.floor((BOARD_ROWS - lines.length) / 2));

    lines.forEach((line, i) => {
      const row = startRow + i;
      if (row >= BOARD_ROWS) return;
      const chars = line.split("");
      const startCol = Math.max(
        0,
        Math.floor((BOARD_COLS - chars.length) / 2)
      );
      chars.forEach((ch, c) => {
        if (startCol + c < BOARD_COLS) {
          grid[row][startCol + c] = ch;
        }
      });
    });

    return grid;
  }, [currentDisplay]);

  useEffect(() => {
    if (gridRef.current) return animateBoard(gridRef.current, board, colDelay, rowDelay, stepMs, flipDur * 1000);
  }, [board, colDelay, rowDelay, stepMs, flipDur]);

  return (
    <div
      className={cn(
        "relative mx-auto w-full max-w-3xl rounded-2xl bg-[#09090b] border border-[#1f1f24] p-3 sm:p-5 shadow-[0_25px_80px_-15px_rgba(0,0,0,0.95),inset_0_1px_1px_rgba(255,255,255,0.05)]",
        className
      )}
    >
      <div
        ref={gridRef}
        className="grid gap-[2px] sm:gap-[3px]"
        style={{ gridTemplateColumns: `repeat(${BOARD_COLS}, 1fr)` }}
      >
        {board.map((row, r) => row.map((_, c) => <FlapCell key={`${r}-${c}`} />))}
      </div>
    </div>
  );
}
