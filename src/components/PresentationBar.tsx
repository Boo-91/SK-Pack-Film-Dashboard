import React, { useEffect, useRef, useState } from 'react';
import { motion } from 'motion/react';
import {
  Maximize2,
  Minimize2,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  X,
} from 'lucide-react';

export type PresentIntervalSec = 10 | 15 | 30 | 60;

export interface PresentSlideInfo {
  id: string;
  label: string;
}

const INTERVAL_OPTIONS: { value: PresentIntervalSec; label: string }[] = [
  { value: 10, label: '10s' },
  { value: 15, label: '15s' },
  { value: 30, label: '30s' },
  { value: 60, label: '1m' },
];

interface PresentationBarProps {
  slides: PresentSlideInfo[];
  activeSlideId: string;
  isPlaying: boolean;
  intervalSec: PresentIntervalSec;
  resetToken: number;
  isFullscreen: boolean;
  canFullscreen: boolean;
  onSelectSlide: (id: string) => void;
  onPrev: () => void;
  onNext: () => void;
  onAdvance: () => void;
  onTogglePlay: () => void;
  onChangeInterval: (sec: PresentIntervalSec) => void;
  onToggleFullscreen: () => void;
  onExit: () => void;
}

export function PresentationBar({
  slides,
  activeSlideId,
  isPlaying,
  intervalSec,
  resetToken,
  isFullscreen,
  canFullscreen,
  onSelectSlide,
  onPrev,
  onNext,
  onAdvance,
  onTogglePlay,
  onChangeInterval,
  onToggleFullscreen,
  onExit,
}: PresentationBarProps) {
  const activeIndex = Math.max(
    0,
    slides.findIndex((s) => s.id === activeSlideId)
  );
  const activeSlide = slides[activeIndex];

  const [elapsedSec, setElapsedSec] = useState(0);
  const accumulatedMsRef = useRef(0);
  const startedAtRef = useRef<number | null>(null);
  const advancedForCycleRef = useRef(false);
  const onAdvanceRef = useRef(onAdvance);
  onAdvanceRef.current = onAdvance;

  useEffect(() => {
    accumulatedMsRef.current = 0;
    startedAtRef.current = isPlaying ? Date.now() : null;
    advancedForCycleRef.current = false;
    setElapsedSec(0);
  }, [activeSlideId, intervalSec, resetToken]);

  useEffect(() => {
    if (!isPlaying) {
      if (startedAtRef.current !== null) {
        accumulatedMsRef.current += Date.now() - startedAtRef.current;
        startedAtRef.current = null;
      }
      return;
    }

    startedAtRef.current = Date.now();
    const totalMs = intervalSec * 1000;

    const tick = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        startedAtRef.current = Date.now();
        return;
      }
      const runningMs =
        startedAtRef.current !== null ? Date.now() - startedAtRef.current : 0;
      const totalElapsedMs = accumulatedMsRef.current + runningMs;

      if (totalElapsedMs >= totalMs) {
        setElapsedSec(intervalSec);
        if (!advancedForCycleRef.current) {
          advancedForCycleRef.current = true;
          onAdvanceRef.current();
        }
        return;
      }

      const nextElapsedSec = Math.min(intervalSec, Math.floor(totalElapsedMs / 1000));
      setElapsedSec((prev) => (prev === nextElapsedSec ? prev : nextElapsedSec));
    };

    const timer = window.setInterval(tick, 500);
    return () => {
      if (startedAtRef.current !== null) {
        accumulatedMsRef.current += Date.now() - startedAtRef.current;
        startedAtRef.current = null;
      }
      window.clearInterval(timer);
    };
  }, [isPlaying, intervalSec, activeSlideId, resetToken]);

  const remainingSec = Math.max(0, intervalSec - elapsedSec);
  const progressPct = Math.min(100, Math.max(0, (elapsedSec / intervalSec) * 100));

  return (
    <motion.div
      initial={{ opacity: 0, y: 24, scale: 0.97 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: 24, scale: 0.97 }}
      transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
      className="fixed bottom-4 sm:bottom-5 left-1/2 -translate-x-1/2 z-40 w-[calc(100%-1.5rem)] sm:w-auto max-w-[96vw]"
      role="region"
      aria-label="Presentation loop controls"
    >
      <div className="bg-[#0B0720]/88 backdrop-blur-xl border border-[#D1B8FF]/24 rounded-2xl shadow-[0_20px_50px_-10px_rgba(11,7,32,0.95),0_0_32px_-8px_rgba(106,47,200,0.65)] overflow-hidden">
        {/* Top Countdown Progress Line */}
        <div className="h-[2.5px] w-full bg-[#25134D]/80 overflow-hidden">
          <div
            className="h-full bg-gradient-to-r from-[#6A2FC8] via-[#9D71E8] to-[#D1B8FF] shadow-[0_0_10px_rgba(157,113,232,0.9)] transition-[width] duration-700 ease-linear"
            style={{ width: `${progressPct}%` }}
          />
        </div>

        <div className="px-3 py-2 sm:px-4 sm:py-2.5 flex flex-wrap sm:flex-nowrap items-center justify-between sm:justify-center gap-2.5 sm:gap-3.5">
          {/* Slide Indicator Dots + Current Slide Info */}
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex items-center gap-1 shrink-0">
              {slides.map((slide, idx) => {
                const isCurrent = idx === activeIndex;
                return (
                  <button
                    key={slide.id}
                    type="button"
                    onClick={() => onSelectSlide(slide.id)}
                    title={slide.label}
                    aria-label={`Jump to ${slide.label}`}
                    className={`h-1.5 rounded-full transition-all duration-200 cursor-pointer ${
                      isCurrent
                        ? 'w-5 bg-[#9D71E8] shadow-[0_0_8px_rgba(157,113,232,0.85)]'
                        : 'w-1.5 bg-[#D1B8FF]/30 hover:bg-[#D1B8FF]/65'
                    }`}
                  />
                );
              })}
            </div>

            <div className="flex items-center gap-1.5 text-xs min-w-0">
              <span className="font-mono tabular-nums text-[#D1B8FF]/70 shrink-0">
                {activeIndex + 1}/{slides.length}
              </span>
              <span className="text-[#D1B8FF]/40 shrink-0">·</span>
              <span className="font-medium text-[#F2E9FF] truncate max-w-[110px] sm:max-w-[140px]">
                {activeSlide?.label}
              </span>
              <span className="font-mono tabular-nums text-[11px] text-[#D1B8FF]/75 shrink-0 ml-0.5">
                {isPlaying ? `${remainingSec}s` : 'Paused'}
              </span>
            </div>
          </div>

          <span
            aria-hidden="true"
            className="hidden sm:block h-5 w-px bg-[#D1B8FF]/14 shrink-0"
          />

          {/* Playback Transport Controls: Previous · Play/Pause · Next */}
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={onPrev}
              title="Previous page (Left Arrow)"
              aria-label="Previous page"
              className="p-2 rounded-xl text-[#D1B8FF]/85 hover:text-[#F2E9FF] bg-[#25134D]/60 hover:bg-[#6A2FC8]/35 border border-[#D1B8FF]/14 transition-colors duration-150 cursor-pointer"
            >
              <SkipBack className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={onTogglePlay}
              title={isPlaying ? 'Pause loop (Space)' : 'Resume loop (Space)'}
              aria-label={isPlaying ? 'Pause loop' : 'Play loop'}
              className={`inline-flex items-center gap-1.5 h-8 px-3 rounded-xl text-xs font-medium whitespace-nowrap cursor-pointer transition-all duration-150 ${
                isPlaying
                  ? 'btn-violet-glow'
                  : 'bg-[#25134D]/75 hover:bg-[#6A2FC8]/40 text-[#F2E9FF] border border-[#9D71E8]/40'
              }`}
            >
              {isPlaying ? (
                <>
                  <Pause className="w-3.5 h-3.5" />
                  <span>Pause</span>
                </>
              ) : (
                <>
                  <Play className="w-3.5 h-3.5" />
                  <span>Play</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={onNext}
              title="Next page (Right Arrow)"
              aria-label="Next page"
              className="p-2 rounded-xl text-[#D1B8FF]/85 hover:text-[#F2E9FF] bg-[#25134D]/60 hover:bg-[#6A2FC8]/35 border border-[#D1B8FF]/14 transition-colors duration-150 cursor-pointer"
            >
              <SkipForward className="w-3.5 h-3.5" />
            </button>
          </div>

          <span
            aria-hidden="true"
            className="hidden sm:block h-5 w-px bg-[#D1B8FF]/14 shrink-0"
          />

          {/* Time Slot Selector: 10s, 15s, 30s, 1m */}
          <div
            className="flex items-center gap-0.5 p-0.5 bg-[#25134D]/65 border border-[#D1B8FF]/16 rounded-xl shrink-0"
            role="group"
            aria-label="Slide interval duration"
          >
            {INTERVAL_OPTIONS.map((opt) => {
              const active = intervalSec === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => onChangeInterval(opt.value)}
                  className={`relative px-2.5 py-1 text-[11px] font-mono font-medium rounded-lg transition-colors duration-150 cursor-pointer whitespace-nowrap ${
                    active
                      ? 'text-[#F2E9FF]'
                      : 'text-[#D1B8FF]/65 hover:text-[#F2E9FF]'
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="presentIntervalPill"
                      transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                      className="absolute inset-0 bg-gradient-to-r from-[#6A2FC8] to-[#9D71E8]/90 rounded-lg shadow-[0_0_14px_-3px_rgba(106,47,200,0.85)]"
                    />
                  )}
                  <span className="relative z-10">{opt.label}</span>
                </button>
              );
            })}
          </div>

          <span
            aria-hidden="true"
            className="hidden sm:block h-5 w-px bg-[#D1B8FF]/14 shrink-0"
          />

          {/* Fullscreen & Exit Present */}
          <div className="flex items-center gap-1.5 shrink-0">
            {canFullscreen && (
              <button
                type="button"
                onClick={onToggleFullscreen}
                title={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                aria-label={
                  isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'
                }
                className="p-2 rounded-xl text-[#D1B8FF]/80 hover:text-[#F2E9FF] bg-[#25134D]/60 hover:bg-[#6A2FC8]/35 border border-[#D1B8FF]/14 transition-colors duration-150 cursor-pointer"
              >
                {isFullscreen ? (
                  <Minimize2 className="w-3.5 h-3.5" />
                ) : (
                  <Maximize2 className="w-3.5 h-3.5" />
                )}
              </button>
            )}

            <button
              type="button"
              onClick={onExit}
              title="Exit presentation mode (Esc)"
              aria-label="Exit presentation mode"
              className="inline-flex items-center gap-1 h-8 px-2.5 rounded-xl text-xs font-medium text-[#D1B8FF]/85 hover:text-[#F2E9FF] bg-[#25134D]/60 hover:bg-rose-500/25 border border-[#D1B8FF]/14 hover:border-rose-400/35 transition-colors duration-150 cursor-pointer whitespace-nowrap"
            >
              <X className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Exit</span>
            </button>
          </div>
        </div>
      </div>
    </motion.div>
  );
}
