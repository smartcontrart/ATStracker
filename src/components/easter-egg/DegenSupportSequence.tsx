'use client';

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  Check,
  Copy,
  Mail,
  RotateCcw,
  Wrench,
} from 'lucide-react';
import { Button } from '@/components/ui/button';

export type DegenSupportPhase =
  | 'idle'
  | 'loading'
  | 'flipped'
  | 'shattered'
  | 'crashed';

interface DegenSupportSequenceProps {
  phase: DegenSupportPhase;
  onReset: () => void;
}

const MCDONALDS_RECIPIENT = 'careers@mcdonalds.com';
const MCDONALDS_SUBJECT =
  'Urgent Application: Fry Station Executive (Former SmartBerg Technical Analyst)';
const MCDONALDS_BODY = `Dear McDonald's Hiring Team,

I am writing to urgently apply for the position of Chief Fry Station Specialist (or literally any shift with immediate, non-leveraged cash flow) after my multi-timeframe trading portfolio achieved unprecedented levels of downward velocity.

Why I am uniquely qualified for the Golden Arches:
- Elite Risk Management: I have successfully turned several large fortunes into small fortunes in record time, meaning I will never burn the fries faster than I burned my margin account.
- Certified Falling-Knife Reflexes: Years of buying stonks and shitcoins in literal freefall mean if a spatula drops in the kitchen, I will catch it bare-handed.
- 24/7 Graveyard Stamina: Watching candles bleed at 3:47 AM has conditioned me for every overnight drive-thru shift on Earth.
- Deep Visual Familiarity: I already spend 14 hours a day staring at red bars, broken supports, and yellow Bollinger Clouds that look remarkably similar to melted American cheese.

Respectfully yours,
A Reformed SmartBerg Trader
(Former Diamond Hands, Future Employee of the Month)`;

export function buildMcDonaldsMailtoUrl(): string {
  const subject = encodeURIComponent(MCDONALDS_SUBJECT);
  const body = encodeURIComponent(MCDONALDS_BODY);
  return `mailto:${MCDONALDS_RECIPIENT}?subject=${subject}&body=${body}`;
}

export function buildMcDonaldsGmailUrl(): string {
  const params = new URLSearchParams({
    view: 'cm',
    fs: '1',
    to: MCDONALDS_RECIPIENT,
    su: MCDONALDS_SUBJECT,
    body: MCDONALDS_BODY,
  });
  return `https://mail.google.com/mail/?${params.toString()}`;
}

export function openMcDonaldsDraftEmail(): void {
  if (typeof window === 'undefined') return;
  try {
    window.location.href = buildMcDonaldsMailtoUrl();
  } catch {
    // Browser blocked automatic external protocol launch without user gesture
  }
}

const LOADING_DURATION_MS = 4000;

function getLoadingSubtext(pct: number): string {
  if (pct < 25) return 'Contacting Degens Anonymous Support Group...';
  if (pct < 55)
    return 'Reclassifying margin losses as "long-term conviction holds"...';
  if (pct < 82) return 'Calibrating 180° gravity inverter so stonks go up...';
  return 'Deploying emergency portfolio fix...';
}

export const DegenSupportSequence: React.FC<DegenSupportSequenceProps> = ({
  phase,
  onReset,
}) => {
  const [progress, setProgress] = useState(0);
  const [copied, setCopied] = useState(false);
  const [mailtoClicked, setMailtoClicked] = useState(false);

  // Smoothly animate 0 -> 100% over 4 seconds during the 'loading' phase
  useEffect(() => {
    if (phase !== 'crashed') {
      setMailtoClicked(false);
    }
    if (phase !== 'loading') {
      setProgress(0);
      return;
    }

    const start = performance.now();
    let rafId = 0;

    const tick = (now: number) => {
      const elapsed = now - start;
      const pct = Math.min(100, Math.round((elapsed / LOADING_DURATION_MS) * 100));
      setProgress(pct);
      if (elapsed < LOADING_DURATION_MS) {
        rafId = requestAnimationFrame(tick);
      }
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [phase]);

  if (phase === 'idle' || typeof document === 'undefined') return null;

  const mailtoHref = buildMcDonaldsMailtoUrl();
  const gmailHref = buildMcDonaldsGmailUrl();

  const handleCopyLetter = async () => {
    try {
      await navigator.clipboard.writeText(
        `Subject: ${MCDONALDS_SUBJECT}\n\n${MCDONALDS_BODY}`
      );
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard blocked
    }
  };

  return createPortal(
    <>
      {/* PHASE 1: Centered 4-Second "Fixing your portfolio..." Loading Modal */}
      {phase === 'loading' && (
        <div
          style={{ zIndex: 99995 }}
          className="fixed inset-0 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-md rounded-2xl border-2 border-amber-500/80 bg-[#0b0e14] p-6 text-zinc-100 shadow-[0_0_55px_rgba(245,158,11,0.3)] font-mono">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-amber-400">
                <Wrench className="h-5 w-5 animate-spin" />
                <span className="text-xs font-black uppercase tracking-widest">
                  Degens Anonymous Support Group
                </span>
              </div>
              <span className="text-sm font-black text-amber-300">
                {progress}%
              </span>
            </div>

            <h2 className="mt-3 text-xl font-black text-white">
              Fixing your portfolio...
            </h2>

            <div className="mt-4 h-3.5 w-full overflow-hidden rounded-full border border-zinc-700 bg-zinc-900 p-0.5">
              <div
                className="h-full rounded-full bg-gradient-to-r from-rose-500 via-amber-400 to-emerald-400 transition-[width] duration-75"
                style={{ width: `${progress}%` }}
              />
            </div>

            <p className="mt-3 text-xs text-zinc-400">
              {getLoadingSubtext(progress)}
            </p>
          </div>
        </div>
      )}

      {/* PHASE 2 & 3: Subtle Top Escape Pill So Bottom Window Floor Is Unobstructed */}
      {(phase === 'flipped' || phase === 'shattered') && (
        <div
          style={{ zIndex: 99990 }}
          className="fixed top-4 left-1/2 -translate-x-1/2 flex items-center gap-3 rounded-xl border-2 border-rose-500 bg-[#0b0e14]/95 px-4 py-2 font-mono text-xs text-zinc-100 shadow-[0_0_28px_rgba(244,63,94,0.45)]"
        >
          <span className="font-black text-rose-400 animate-pulse">
            {phase === 'flipped'
              ? '🙃 INVERTING GRAVITY...'
              : '💥 GRAVITY FAILURE — ALL SUPPORTS COLLAPSED'}
          </span>
          <button
            type="button"
            onClick={onReset}
            className="rounded bg-zinc-800 px-2 py-0.5 text-[10px] font-bold text-zinc-200 hover:bg-zinc-700"
          >
            Abort (Esc)
          </button>
        </div>
      )}

      {/* PHASE 4: FATAL PORTFOLIO ERROR + McDonald's Motivation Letter Email Launcher */}
      {phase === 'crashed' && (
        <div
          style={{ zIndex: 99996 }}
          className="fixed inset-0 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
        >
          <div className="w-full max-w-xl overflow-hidden rounded-2xl border-2 border-rose-500 bg-[#0b0e14] text-zinc-100 shadow-[0_0_70px_rgba(244,63,94,0.45)]">
            {/* Fatal Error Banner */}
            <div className="flex items-center justify-between gap-3 border-b border-rose-500/40 bg-gradient-to-r from-rose-700 via-rose-600 to-amber-500 px-5 py-3.5 text-white">
              <div className="flex items-center gap-2.5 font-mono">
                <AlertTriangle className="h-6 w-6 shrink-0 animate-bounce" />
                <div>
                  <div className="text-sm font-black uppercase tracking-wider">
                    FATAL ERROR · ERR_GRAVITY_LIQUIDATION
                  </div>
                  <div className="text-[11px] opacity-95">
                    Portfolio fix failed catastrophically. Charts shattered.
                  </div>
                </div>
              </div>
              <span className="rounded bg-black/30 px-2 py-0.5 font-mono text-[10px] font-black uppercase">
                0% SURVIVAL
              </span>
            </div>

            <div className="p-5 space-y-4">
              <p className="font-mono text-sm leading-relaxed text-zinc-200">
                Here... We prepared you a{' '}
                <strong className="text-amber-400">McDonald&apos;s</strong>{' '}
                application. Come back soon!
              </p>

              {/* Draft Cover Letter Preview */}
              <div className="rounded-xl border border-zinc-800 bg-[#07090e] p-3.5 font-mono text-xs">
                <div className="mb-2 flex items-center justify-between border-b border-zinc-800 pb-2 text-[11px] text-zinc-400">
                  <span>
                    To:{' '}
                    <strong className="text-amber-300">
                      {MCDONALDS_RECIPIENT}
                    </strong>
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyLetter()}
                    className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[10px] font-bold text-zinc-200 hover:border-amber-500 hover:text-amber-300"
                  >
                    {copied ? (
                      <>
                        <Check className="h-3 w-3 text-emerald-400" />
                        Copied
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        Copy Draft
                      </>
                    )}
                  </button>
                </div>
                <div className="mb-1.5 text-[11px] font-bold text-white">
                  Subject: {MCDONALDS_SUBJECT}
                </div>
                <pre className="max-h-44 overflow-y-auto whitespace-pre-wrap font-sans text-xs leading-relaxed text-zinc-300">
                  {MCDONALDS_BODY}
                </pre>
              </div>

              {/* Action Buttons */}
              <div className="space-y-2 pt-1">
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <a
                      href={mailtoHref}
                      onClick={() => setMailtoClicked(true)}
                      className="inline-flex items-center gap-2 rounded-lg bg-gradient-to-r from-amber-500 to-yellow-400 px-3.5 py-2 font-mono text-xs font-black uppercase tracking-wide text-black shadow-[0_0_20px_rgba(245,158,11,0.4)] transition-transform hover:scale-[1.02] hover:brightness-105"
                    >
                      <Mail className="h-4 w-4" />
                      🍟 Open Mail App
                    </a>

                    <a
                      href={gmailHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/60 bg-amber-500/15 px-3 py-2 font-mono text-xs font-bold text-amber-300 transition-colors hover:bg-amber-500/25 hover:text-amber-200"
                    >
                      Open in Gmail ↗
                    </a>
                  </div>

                  <Button variant="outline" size="sm" onClick={onReset}>
                    <RotateCcw className="h-3.5 w-3.5 text-amber-400" />
                    Restore Gravity &amp; Terminal (Esc)
                  </Button>
                </div>

                {mailtoClicked && (
                  <p className="font-mono text-[11px] text-zinc-400">
                    Nothing opened? Your browser/Mac likely has no default{' '}
                    <code className="text-amber-300">mailto:</code> app set —
                    use <strong className="text-amber-300">Open in Gmail ↗</strong>{' '}
                    or <strong className="text-zinc-200">Copy Draft</strong>.
                  </p>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </>,
    document.body
  );
};
