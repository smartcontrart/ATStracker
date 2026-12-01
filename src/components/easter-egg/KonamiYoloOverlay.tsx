'use client';

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

const KONAMI_SEQUENCE = [
  'arrowup',
  'arrowup',
  'arrowdown',
  'arrowdown',
  'arrowleft',
  'arrowright',
  'arrowleft',
  'arrowright',
  'b',
  'a',
];

const YOLO_DURATION_MS = 5000;

export const KonamiYoloOverlay: React.FC = () => {
  const [triggerId, setTriggerId] = useState<number>(0);
  const [active, setActive] = useState<boolean>(false);
  const bufferRef = useRef<string[]>([]);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTypingTarget =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);

      // Ignore regular text typing inside inputs so users can type tickers like "BA" safely
      if (isTypingTarget) return;

      const key = e.key.toLowerCase();
      const buf = bufferRef.current;
      buf.push(key);
      if (buf.length > KONAMI_SEQUENCE.length) {
        buf.shift();
      }

      const matched =
        buf.length === KONAMI_SEQUENCE.length &&
        KONAMI_SEQUENCE.every((expected, idx) => buf[idx] === expected);

      if (matched) {
        bufferRef.current = [];
        setTriggerId((prev) => prev + 1);
        setActive(true);
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => {
          setActive(false);
          timerRef.current = null;
        }, YOLO_DURATION_MS);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  if (!active || typeof document === 'undefined') return null;

  return createPortal(
    <div
      key={triggerId}
      style={{ zIndex: 99999 }}
      className="pointer-events-none fixed inset-0 overflow-hidden select-none"
      aria-hidden="true"
    >
      {/* Waving Flashing Rainbow Background */}
      <div className="yolo-rainbow-bg absolute inset-0" />

      {/* Giant Ridiculous Color-Shifting YOLO Rising Bottom → Top */}
      <div className="relative z-10 flex h-full w-full items-center justify-center">
        <div className="yolo-word-rise uppercase">YOLO</div>
      </div>
    </div>,
    document.body
  );
};
