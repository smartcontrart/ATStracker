import { type ClassValue, clsx } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Formats financial prices adaptively (4-5 decimals for Forex/low-priced crypto,
 * 2 decimals for equities & major assets).
 */
export function formatPrice(
  price: number | null | undefined,
  category?: string
): string {
  if (price === null || price === undefined || !Number.isFinite(price)) {
    return '—';
  }
  if (category === 'forex') {
    return price >= 50 ? price.toFixed(3) : price.toFixed(5);
  }
  if (price < 1) return price.toFixed(5);
  if (price < 10) return price.toFixed(4);
  return price.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export interface DidiToM20Metrics {
  didiToM20Pct: number;
  /** Live price progress from Didi (0%) to M20 (100%), clamped to [0, 100] */
  progressPct: number;
  /** Implicit R:R to M20: remaining reward to M20 divided by current risk to Didi */
  rrToM20: number | null;
}

export function computeDidiToM20Metrics(params: {
  livePrice: number;
  didiPrice: number;
  didiM20Price?: number | null;
  didiToM20Pct?: number | null;
  setupSide?: 'BUY' | 'SELL' | 'NONE';
}): DidiToM20Metrics | null {
  const { livePrice, didiPrice, didiM20Price, setupSide } = params;
  if (!Number.isFinite(didiPrice) || didiPrice <= 0) return null;

  const hasM20 =
    typeof didiM20Price === 'number' &&
    Number.isFinite(didiM20Price) &&
    didiM20Price > 0;

  const didiToM20Pct =
    typeof params.didiToM20Pct === 'number' &&
    Number.isFinite(params.didiToM20Pct)
      ? params.didiToM20Pct
      : hasM20
      ? (Math.abs(didiM20Price! - didiPrice) / didiPrice) * 100
      : null;

  if (didiToM20Pct === null || didiToM20Pct <= 0) return null;

  const isSell = setupSide === 'SELL';
  let progressPct = 0;
  let rrToM20: number | null = null;

  if (hasM20 && Number.isFinite(livePrice) && livePrice > 0) {
    const directionalSpan = isSell
      ? didiPrice - didiM20Price!
      : didiM20Price! - didiPrice;
    const distanceFromDidi = isSell
      ? didiPrice - livePrice
      : livePrice - didiPrice;
    const remainingToM20 = isSell
      ? livePrice - didiM20Price!
      : didiM20Price! - livePrice;

    if (directionalSpan > 0) {
      progressPct = Math.max(
        0,
        Math.min(100, (distanceFromDidi / directionalSpan) * 100)
      );
      if (distanceFromDidi > 0 && remainingToM20 > 0) {
        rrToM20 = remainingToM20 / distanceFromDidi;
      }
    }
  }

  return {
    didiToM20Pct,
    progressPct,
    rrToM20,
  };
}
