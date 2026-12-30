'use client';

import React, { useRef, useState } from 'react';

export interface LiquidGlassProps extends React.HTMLAttributes<HTMLElement> {
  children: React.ReactNode;
  aberrationIntensity?: number;
  blurAmount?: number;
  borderRadius?: number;
  displacementScale?: number;
  elasticity?: number;
  padding?: string;
  saturation?: number;
  mode?: 'standard' | 'polar' | 'prominent' | 'shader';
  glowOnHoverOnly?: boolean;
}

export const LiquidGlass: React.FC<LiquidGlassProps> = ({
  children,
  blurAmount = 0.08,
  borderRadius = 100,
  elasticity = 0.3,
  padding = '14px 24px',
  saturation = 140,
  glowOnHoverOnly = false,
  className = '',
  style,
  ...elementProps
}) => {
  // Keep optional effect settings out of the native element's attributes.
  delete elementProps.aberrationIntensity;
  delete elementProps.displacementScale;
  delete elementProps.mode;

  const containerRef = useRef<HTMLElement | null>(null);
  const interactive = Boolean(elementProps.onClick);
  const Element = interactive ? 'button' : 'div';
  const [mousePos, setMousePos] = useState({ x: 0.5, y: 0.5 });
  const [isHovered, setIsHovered] = useState(false);

  const handlePointerPosition = (clientX: number, clientY: number) => {
    if (!containerRef.current) return;
    const rect = containerRef.current.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const y = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
    setMousePos({ x, y });
  };

  const resetPointer = () => {
    setIsHovered(false);
    setMousePos({ x: 0.5, y: 0.5 });
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (e.pointerType === 'touch') {
      setIsHovered(true);
      handlePointerPosition(e.clientX, e.clientY);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLElement>) => {
    if (e.pointerType === 'touch' && !isHovered) return;
    handlePointerPosition(e.clientX, e.clientY);
  };

  const handlePointerEnter = (e: React.PointerEvent<HTMLElement>) => {
    if (e.pointerType === 'mouse') {
      setIsHovered(true);
    }
  };

  const offsetX = (mousePos.x - 0.5) * 15 * elasticity;
  const offsetY = (mousePos.y - 0.5) * 15 * elasticity;

  return (
    <Element
      ref={(element: HTMLElement | null) => { containerRef.current = element; }}
      type={interactive ? 'button' : undefined}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={resetPointer}
      onPointerUp={(e) => {
        if (e.pointerType !== 'mouse') resetPointer();
      }}
      onPointerCancel={resetPointer}
      onTouchEnd={resetPointer}
      onTouchCancel={resetPointer}
      style={{
        padding: padding,
        borderRadius: `${borderRadius}px`,
        backdropFilter: `blur(${blurAmount * 120}px) saturate(${saturation}%)`,
        WebkitBackdropFilter: `blur(${blurAmount * 120}px) saturate(${saturation}%)`,
        transform: isHovered ? `translate3d(${offsetX}px, ${offsetY}px, 0)` : 'translate3d(0, 0, 0)',
        transition: isHovered ? 'transform 0.1s ease-out' : 'transform 0.5s ease-out',
        ...style,
      }}
      className={`relative overflow-hidden ${interactive ? 'text-inherit focus-visible:!outline-2 focus-visible:!outline-offset-2 focus-visible:!outline-cyan-200' : ''} ${style?.background ? '' : 'bg-white/5'} border border-white/20 ${style?.boxShadow || className.includes('shadow-') ? '' : 'shadow-[inset_0_1px_1px_rgba(255,255,255,0.4)]'} ${className}`}
      {...elementProps}
    >
      {/* Liquid Refractive Edge Glow & Chromatic Aberration Rim */}
      <div
        className="absolute inset-0 pointer-events-none transition-opacity duration-300"
        style={{
          borderRadius: `${borderRadius}px`,
          background: `radial-gradient(circle at ${mousePos.x * 100}% ${mousePos.y * 100}%, rgba(255, 255, 255, 0.2) 0%, rgba(255, 255, 255, 0.05) 45%, transparent 70%)`,
          opacity: glowOnHoverOnly ? (isHovered ? 1 : 0) : 1,
          boxShadow: isHovered
            ? `inset 0 0 15px rgba(255, 255, 255, 0.3), 0 0 25px rgba(255, 255, 255, 0.2)`
            : `inset 0 0 8px rgba(255, 255, 255, 0.15)`,
        }}
      />

      {/* Content */}
      <div className="relative z-10 w-full h-full min-h-0 flex items-center justify-center">
        {children}
      </div>
    </Element>
  );
};

export default LiquidGlass;
