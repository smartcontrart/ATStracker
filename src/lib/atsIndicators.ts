import { ALL_TIMEFRAMES, HIGHER_TIMEFRAMES } from '../types/ats.ts';
import type {
  ATSBaseline,
  ATSLineKey,
  ATSPolarity,
  BollingerBandPoint,
  DidiTarget,
  JackMatrix,
  MatchedHTFLevel,
  MovingAveragePoint,
  OggyMatrix,
  OHLCVBar,
  ParabolicSARPoint,
  SetupStepMarker,
  Timeframe,
  TimeframeATSData,
  TimeframeSetup1234,
} from '../types/ats.ts';

const CHART_PROXIMITY_PCT_BY_TF: Record<Timeframe, number> = {
  D: 4.5,
  W: 6.5,
  M: 10.0,
  '3M': 12.0,
  '6M': 14.0,
  '12M': 16.0,
};

/**
 * Maximum acceptable "Autour" overshoot % before a level is considered truly
 * pierced ("transpercé — ne fait plus effet").
 * E.g. Support at 100$: dip to 99.5$ or 99.0$ (-0.5% to -1.2%) is valid "Autour";
 * drop to 97$ (-3%) is PIERCED. Matches tol_brk (1.0% - 1.4%) in setup1234.pine.
 */
export const AUTOUR_OVERSHOOT_TOL_PCT: Record<Timeframe, number> = {
  D: 1.0,
  W: 1.2,
  M: 1.3,
  '3M': 1.5,
  '6M': 1.5,
  '12M': 1.6,
};

const TIMEFRAME_ORDER_INDEX: Record<Timeframe, number> = {
  D: 0,
  W: 1,
  M: 2,
  '3M': 3,
  '6M': 4,
  '12M': 5,
};

export function resolveATSPolarity(
  currentPrice: number,
  historicalClose: number
): ATSPolarity {
  return currentPrice >= historicalClose ? 'GREEN' : 'RED';
}

/**
 * Computes continuous AT.S "Autour" quality weight (0..1) for a candidate level.
 * - approachPct > 0 means price is approaching BEFORE touching the level (e.g. 101$ on 100$ support)
 * - approachPct < 0 means price slightly overshot INTO the "Autour" halo (e.g. 99.3$ on 100$ support)
 */
export function computeAutourWeight(
  signedApproachPct: number,
  maxOvershootPct: number,
  maxApproachPct = 2.2
): {
  zone: 'EXACT' | 'APPROACH' | 'OVERSHOOT_AUTOUR' | 'DISTANT' | 'PIERCED';
  weight: number;
} {
  if (signedApproachPct < -maxOvershootPct) {
    return { zone: 'PIERCED', weight: 0 };
  }

  // Slight overshoot into "Autour" zone (e.g. 99.5$ or 99.0$ around 100$ support)
  if (signedApproachPct < 0) {
    const ratio = Math.abs(signedApproachPct) / maxOvershootPct; // 0..1
    const weight = Math.max(0.68, 0.96 - ratio * 0.28);
    return { zone: 'OVERSHOOT_AUTOUR', weight };
  }

  // Exact touch zone (0% to +0.35%)
  if (signedApproachPct <= 0.35) {
    return { zone: 'EXACT', weight: 1.0 };
  }

  // Core AT.S approach zone (+0.35% to +1.2%, e.g. 100.4$ - 101.2$)
  if (signedApproachPct <= 1.2) {
    const ratio = (signedApproachPct - 0.35) / 0.85;
    return { zone: 'APPROACH', weight: 1.0 - ratio * 0.14 }; // 1.0 -> 0.86
  }

  // Outer "Autour" halo (+1.2% to +2.2%)
  if (signedApproachPct <= maxApproachPct) {
    const ratio = (signedApproachPct - 1.2) / (maxApproachPct - 1.2);
    return { zone: 'APPROACH', weight: Math.max(0.25, 0.86 - ratio * 0.61) };
  }

  return { zone: 'DISTANT', weight: 0 };
}

/**
 * Evaluates structural polarity (Support vs Resistance) and STRICT unbroken integrity:
 * - CRITICAL RULE: Do NOT render or use any Jack or Oggy line that has already been
 *   pierced/broken by the live price.
 *   - If a Green support is currently ABOVE livePrice (`levelPrice > currentPrice`), it is BROKEN.
 *   - If a Red resistance is currently BELOW livePrice (`levelPrice < currentPrice`), it is BROKEN.
 *   - If recent closes sliced across the level from one side to the other, it is BROKEN.
 */
function evaluateBaselineIntegrity(
  bars: OHLCVBar[],
  refIdx: number,
  levelPrice: number,
  currentPrice: number,
  timeframe: Timeframe,
  recentDailyBars?: OHLCVBar[]
): {
  polarity: ATSPolarity;
  isPierced: boolean;
  autourZone: ATSBaseline['autourZone'];
  autourWeight: number;
} {
  const lastIdx = bars.length - 1;
  const maxOvershootPct = AUTOUR_OVERSHOOT_TOL_PCT[timeframe];
  const curBar = bars[lastIdx];
  const prevBar = lastIdx > refIdx ? bars[lastIdx - 1] : null;

  // 0. Timeframe-bar piercing guard:
  // If the current bar (or previous-to-current bar transition) sliced straight across `levelPrice`,
  // the line was pierced ("transpercé") and must NOT be plotted or flipped into the opposite polarity.
  if (
    (curBar.open < levelPrice && currentPrice > levelPrice) ||
    (prevBar && prevBar.close < levelPrice && currentPrice > levelPrice)
  ) {
    return {
      polarity: 'RED',
      isPierced: true,
      autourZone: 'PIERCED',
      autourWeight: 0,
    };
  }
  if (
    (curBar.open > levelPrice && currentPrice < levelPrice) ||
    (prevBar && prevBar.close > levelPrice && currentPrice < levelPrice)
  ) {
    return {
      polarity: 'GREEN',
      isPierced: true,
      autourZone: 'PIERCED',
      autourWeight: 0,
    };
  }
  // Intrabar deep wick breach on the current timeframe bar (> maxOvershootPct beyond the level)
  if (
    currentPrice >= levelPrice &&
    curBar.low < levelPrice * (1 - maxOvershootPct / 100)
  ) {
    return {
      polarity: 'GREEN',
      isPierced: true,
      autourZone: 'PIERCED',
      autourWeight: 0,
    };
  }
  if (
    currentPrice <= levelPrice &&
    curBar.high > levelPrice * (1 + maxOvershootPct / 100)
  ) {
    return {
      polarity: 'RED',
      isPierced: true,
      autourZone: 'PIERCED',
      autourWeight: 0,
    };
  }

  const dailyConsistent =
    Boolean(recentDailyBars) &&
    recentDailyBars!.length >= 4 &&
    Math.abs(
      recentDailyBars![recentDailyBars!.length - 1].close - bars[lastIdx].close
    ) <= Math.max(0.01, bars[lastIdx].close * 0.02);

  if (dailyConsistent && recentDailyBars) {
    const afterRef = recentDailyBars.filter(
      (b) => b.time > bars[refIdx].time
    );
    const recent = afterRef.slice(-10);

    if (recent.length >= 2) {
      const priorSlice = recent.slice(
        Math.max(0, recent.length - 6),
        recent.length - 1
      );
      const priorAvgClose =
        priorSlice.reduce((sum, b) => sum + b.close, 0) / priorSlice.length;

      const maxClose = Math.max(...recent.map((b) => b.close));
      const minClose = Math.min(...recent.map((b) => b.close));

      // Sliced straight across level in recent sessions
      const slicedThroughCloses =
        maxClose > levelPrice * 1.002 && minClose < levelPrice * 0.998;

      const structuralSupport =
        priorAvgClose > levelPrice ||
        (priorAvgClose === levelPrice && currentPrice >= levelPrice);

      if (structuralSupport) {
        // Strict rule: if Green support is currently ABOVE livePrice (currentPrice < levelPrice), it is BROKEN!
        const piercedDown =
          currentPrice < levelPrice ||
          slicedThroughCloses ||
          minClose < levelPrice * 0.998;

        if (piercedDown) {
          return {
            polarity: 'GREEN',
            isPierced: true,
            autourZone: 'PIERCED',
            autourWeight: 0,
          };
        }

        const signedApproachPct =
          ((currentPrice - levelPrice) / levelPrice) * 100;
        const { zone, weight } = computeAutourWeight(
          signedApproachPct,
          maxOvershootPct
        );
        return {
          polarity: 'GREEN',
          isPierced: false,
          autourZone: zone,
          autourWeight: weight,
        };
      } else {
        // Strict rule: if Red resistance is currently BELOW livePrice (currentPrice > levelPrice), it is BROKEN!
        const piercedUp =
          currentPrice > levelPrice ||
          slicedThroughCloses ||
          maxClose > levelPrice * 1.002;

        if (piercedUp) {
          return {
            polarity: 'RED',
            isPierced: true,
            autourZone: 'PIERCED',
            autourWeight: 0,
          };
        }

        const signedApproachPct =
          ((levelPrice - currentPrice) / levelPrice) * 100;
        const { zone, weight } = computeAutourWeight(
          signedApproachPct,
          maxOvershootPct
        );
        return {
          polarity: 'RED',
          isPierced: false,
          autourZone: zone,
          autourWeight: weight,
        };
      }
    }
  }

  // Fallback on single-timeframe series
  const recentStart = Math.max(refIdx + 1, lastIdx - 3);
  const priorBars = bars.slice(recentStart, lastIdx);
  const anchor =
    priorBars.length > 0
      ? priorBars.reduce((sum, b) => sum + b.close, 0) / priorBars.length
      : bars[lastIdx].open;

  const structuralSupport =
    anchor > levelPrice || (anchor === levelPrice && currentPrice >= levelPrice);

  if (structuralSupport) {
    let piercedDown = currentPrice < levelPrice;
    if (!piercedDown) {
      for (const b of priorBars) {
        if (b.close < levelPrice) {
          piercedDown = true;
          break;
        }
      }
    }

    if (piercedDown) {
      return {
        polarity: 'GREEN',
        isPierced: true,
        autourZone: 'PIERCED',
        autourWeight: 0,
      };
    }

    const signedApproachPct = ((currentPrice - levelPrice) / levelPrice) * 100;
    const { zone, weight } = computeAutourWeight(
      signedApproachPct,
      maxOvershootPct
    );
    return {
      polarity: 'GREEN',
      isPierced: false,
      autourZone: zone,
      autourWeight: weight,
    };
  } else {
    let piercedUp = currentPrice > levelPrice;
    if (!piercedUp) {
      for (const b of priorBars) {
        if (b.close > levelPrice) {
          piercedUp = true;
          break;
        }
      }
    }

    if (piercedUp) {
      return {
        polarity: 'RED',
        isPierced: true,
        autourZone: 'PIERCED',
        autourWeight: 0,
      };
    }

    const signedApproachPct = ((levelPrice - currentPrice) / levelPrice) * 100;
    const { zone, weight } = computeAutourWeight(
      signedApproachPct,
      maxOvershootPct
    );
    return {
      polarity: 'RED',
      isPierced: false,
      autourZone: zone,
      autourWeight: weight,
    };
  }
}

function buildBaseline(
  bars: OHLCVBar[],
  currentPrice: number,
  timeframe: Timeframe,
  key: ATSLineKey,
  family: 'Jack' | 'Oggy',
  offset: number,
  recentDailyBars?: OHLCVBar[]
): ATSBaseline | null {
  const targetIdx = bars.length - 1 - offset;
  if (targetIdx < 0 || targetIdx >= bars.length) {
    return null;
  }

  const refBar = bars[targetIdx];
  const price = refBar.close;
  if (!Number.isFinite(price) || price <= 0) {
    return null;
  }

  const distancePct = ((currentPrice - price) / price) * 100;
  const absDistanceFromLivePct =
    (Math.abs(currentPrice - price) / currentPrice) * 100;

  const { polarity, isPierced, autourZone, autourWeight } =
    evaluateBaselineIntegrity(
      bars,
      targetIdx,
      price,
      currentPrice,
      timeframe,
      recentDailyBars
    );

  const shouldPlotOnChart =
    !isPierced && absDistanceFromLivePct <= CHART_PROXIMITY_PCT_BY_TF[timeframe];

  return {
    key,
    family,
    offset,
    price,
    polarity,
    isPierced,
    autourZone,
    autourWeight,
    shouldPlotOnChart,
    referenceTime: refBar.time,
    referenceBucket: refBar.bucketKey,
    timeframe,
    label: `${timeframe}-${key}`,
    distancePct,
  };
}

/**
 * A. The "Jack" Indicator (M20 Baseline Matrix: t-21, t-20, t-19)
 */
export function calculateJackMatrix(
  bars: OHLCVBar[],
  currentPrice: number,
  timeframe: Timeframe,
  recentDailyBars?: OHLCVBar[]
): JackMatrix {
  return {
    Jack_Minus1: buildBaseline(
      bars,
      currentPrice,
      timeframe,
      'Jack_Minus1',
      'Jack',
      21,
      recentDailyBars
    ),
    Jack_0: buildBaseline(
      bars,
      currentPrice,
      timeframe,
      'Jack_0',
      'Jack',
      20,
      recentDailyBars
    ),
    Jack_Plus1: buildBaseline(
      bars,
      currentPrice,
      timeframe,
      'Jack_Plus1',
      'Jack',
      19,
      recentDailyBars
    ),
  };
}

/**
 * B. The "Oggy" Indicator (M7 Baseline Matrix: t-8, t-7, t-6)
 */
export function calculateOggyMatrix(
  bars: OHLCVBar[],
  currentPrice: number,
  timeframe: Timeframe,
  recentDailyBars?: OHLCVBar[]
): OggyMatrix {
  return {
    Oggy_Minus1: buildBaseline(
      bars,
      currentPrice,
      timeframe,
      'Oggy_Minus1',
      'Oggy',
      8,
      recentDailyBars
    ),
    Oggy_0: buildBaseline(
      bars,
      currentPrice,
      timeframe,
      'Oggy_0',
      'Oggy',
      7,
      recentDailyBars
    ),
    Oggy_Plus1: buildBaseline(
      bars,
      currentPrice,
      timeframe,
      'Oggy_Plus1',
      'Oggy',
      6,
      recentDailyBars
    ),
  };
}

export function flattenTimeframeBaselines(
  Jack: JackMatrix,
  Oggy: OggyMatrix,
  onlyUnpierced = false
): ATSBaseline[] {
  const all = [
    Jack.Jack_Minus1,
    Jack.Jack_0,
    Jack.Jack_Plus1,
    Oggy.Oggy_Minus1,
    Oggy.Oggy_0,
    Oggy.Oggy_Plus1,
  ].filter((line): line is ATSBaseline => line !== null);

  return onlyUnpierced ? all.filter((l) => !l.isPierced) : all;
}

/**
 * Simple Moving Average Series (M7 and M20 curves on AT.S charts).
 */
export function calculateSMASeries(
  bars: OHLCVBar[],
  period: number
): MovingAveragePoint[] {
  if (bars.length < period) return [];

  const points: MovingAveragePoint[] = [];
  let sum = 0;

  for (let i = 0; i < bars.length; i++) {
    sum += bars[i].close;
    if (i >= period) {
      sum -= bars[i - period].close;
    }
    if (i >= period - 1) {
      const value = sum / period;
      const prevValue =
        points.length > 0 ? points[points.length - 1].value : value;
      points.push({
        time: bars[i].time,
        value,
        isGreen: value >= prevValue,
      });
    }
  }

  return points;
}

/**
 * C1. Bollinger Bands (20 periods, 2 standard deviations).
 */
export function calculateBollingerBands(
  bars: OHLCVBar[],
  period = 20,
  stdDevMultiplier = 2
): BollingerBandPoint[] {
  if (bars.length < period) return [];

  const points: BollingerBandPoint[] = [];
  let rollingSum = 0;

  for (let i = 0; i < bars.length; i++) {
    rollingSum += bars[i].close;
    if (i >= period) {
      rollingSum -= bars[i - period].close;
    }

    if (i >= period - 1) {
      const mid = rollingSum / period;
      let sumSqDiff = 0;
      for (let j = i - period + 1; j <= i; j++) {
        const diff = bars[j].close - mid;
        sumSqDiff += diff * diff;
      }
      const stdDev = Math.sqrt(sumSqDiff / period);
      const upper = mid + stdDevMultiplier * stdDev;
      const lower = mid - stdDevMultiplier * stdDev;
      const bandwidth = mid > 0 ? (upper - lower) / mid : 0;

      const prev = points.length > 0 ? points[points.length - 1] : null;

      points.push({
        time: bars[i].time,
        upper,
        mid,
        lower,
        stdDev,
        bandwidth,
        upperGreen: prev ? upper >= prev.upper : true,
        midGreen: prev ? mid >= prev.mid : true,
        lowerGreen: prev ? lower >= prev.lower : true,
      });
    }
  }

  return points;
}

export function calculateTypicalBollingerBands(
  bars: OHLCVBar[],
  period = 20,
  stdDevMultiplier = 2
): BollingerBandPoint[] {
  if (bars.length < period) return [];
  const typicalBars: OHLCVBar[] = bars.map((b) => ({
    ...b,
    close: (b.high + b.low + b.close) / 3,
  }));
  return calculateBollingerBands(typicalBars, period, stdDevMultiplier);
}

export function detectBollingerCompression(
  bb: BollingerBandPoint[],
  currentPrice: number
): { oppositeBandCurvingInwards: boolean; bbCompressing: boolean } {
  if (bb.length < 2) {
    return { oppositeBandCurvingInwards: false, bbCompressing: false };
  }

  const curr = bb[bb.length - 1];
  const prev = bb[bb.length - 2];

  const bbCompressing = curr.bandwidth < prev.bandwidth;
  const oppositeBandCurvingInwards =
    currentPrice <= curr.mid
      ? curr.upper < prev.upper
      : curr.lower > prev.lower;

  return { oppositeBandCurvingInwards, bbCompressing };
}

/**
 * C2. Exact "SAR Wilder AT.S" matching the user's TradingView Pine Script:
 * - Plots `tmpSAR[1]` with `col = tendance[1] == 1 ? green : red`
 */
export function calculateParabolicSAR(
  bars: OHLCVBar[],
  increment = 0.02,
  maxfacteur = 0.2
): ParabolicSARPoint[] {
  if (bars.length === 0) return [];
  if (bars.length === 1) {
    return [
      {
        time: bars[0].time,
        value: bars[0].low,
        isBullish: true,
        isFlip: false,
        af: 0.02,
      },
    ];
  }

  const result: ParabolicSARPoint[] = [];

  let facteur = 0.02;
  let tmpSAR = bars[0].low;
  let extreme = bars[0].high;
  let tendance: 1 | -1 = 1;

  result.push({
    time: bars[0].time,
    value: tmpSAR,
    isBullish: true,
    isFlip: false,
    af: facteur,
  });

  for (let i = 1; i < bars.length; i++) {
    const high = bars[i].high;
    const low = bars[i].low;
    const high1 = bars[i - 1].high;
    const low1 = bars[i - 1].low;

    const tmpsar1 = tmpSAR;
    const extreme1 = extreme;
    const tendance1 = tendance;

    const plottedBullish = tendance1 === 1;
    const prevBullish =
      result.length > 0 ? result[result.length - 1].isBullish : plottedBullish;

    result.push({
      time: bars[i].time,
      value: tmpsar1,
      isBullish: plottedBullish,
      isFlip: i >= 2 ? plottedBullish !== prevBullish : false,
      af: facteur,
    });

    if (tendance1 === 1) {
      extreme = Math.max(extreme1, high);
      if (tmpsar1 > low) {
        tendance = -1;
        facteur = 0.02;
        tmpSAR = extreme;
        extreme = low;
      } else {
        if (extreme > extreme1 && facteur < maxfacteur) {
          facteur = Math.min(maxfacteur, facteur + increment);
        }
        tmpSAR = tmpsar1 + facteur * (extreme - tmpsar1);
        tmpSAR = Math.min(tmpSAR, Math.min(low, low1));
      }
    } else {
      extreme = Math.min(extreme1, low);
      if (tmpsar1 < high) {
        tendance = 1;
        facteur = 0.02;
        tmpSAR = extreme;
        extreme = high;
      } else {
        if (extreme < extreme1 && facteur < maxfacteur) {
          facteur = Math.min(maxfacteur, facteur + increment);
        }
        tmpSAR = tmpsar1 + facteur * (extreme - tmpsar1);
        tmpSAR = Math.max(tmpSAR, Math.max(high, high1));
      }
    }
  }

  return result;
}

/**
 * Étape 2 — Tracé de Dee-Dee (Didi):
 * Identifies the short-term control threshold to reclaim (Bull) or break (Bear),
 * falling back to nearest unpierced resistance/support.
 */
export function calculateLocalDidi(
  timeframe: Timeframe,
  Jack: JackMatrix,
  Oggy: OggyMatrix,
  latestSMA7: MovingAveragePoint | null,
  latestBB: BollingerBandPoint | null,
  currentPrice: number
): DidiTarget | null {
  const minThreshold = currentPrice * 1.0005;
  const candidates: DidiTarget[] = [];

  // Short-term Oggy / Jack control thresholds above price
  for (const line of flattenTimeframeBaselines(Jack, Oggy, true)) {
    if (line.price > minThreshold) {
      candidates.push({
        price: line.price,
        label: line.label,
        timeframe,
        sourceType: line.family === 'Jack' ? 'Red_Jack' : 'Red_Oggy',
        upsidePct: ((line.price - currentPrice) / currentPrice) * 100,
      });
    }
  }

  // Intermediate M7 (SMA7) target
  if (latestSMA7 && latestSMA7.value > minThreshold) {
    candidates.push({
      price: latestSMA7.value,
      label: `${timeframe}-M7`,
      timeframe,
      sourceType: 'SMA7',
      upsidePct: ((latestSMA7.value - currentPrice) / currentPrice) * 100,
    });
  }

  if (latestBB && latestBB.upper > minThreshold) {
    candidates.push({
      price: latestBB.upper,
      label: `${timeframe}-BB_Upper`,
      timeframe,
      sourceType: 'HTF_BB_Upper',
      upsidePct: ((latestBB.upper - currentPrice) / currentPrice) * 100,
    });
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => a.price - b.price);
  return candidates[0];
}

export function calculateLocalDownsideDidi(
  timeframe: Timeframe,
  Jack: JackMatrix,
  Oggy: OggyMatrix,
  latestSMA7: MovingAveragePoint | null,
  latestBB: BollingerBandPoint | null,
  currentPrice: number
): DidiTarget | null {
  const maxThreshold = currentPrice * 0.9995;
  const candidates: DidiTarget[] = [];

  for (const line of flattenTimeframeBaselines(Jack, Oggy, true)) {
    if (line.price < maxThreshold) {
      candidates.push({
        price: line.price,
        label: line.label,
        timeframe,
        sourceType: line.family === 'Jack' ? 'Green_Jack' : 'Green_Oggy',
        upsidePct: ((currentPrice - line.price) / currentPrice) * 100,
      });
    }
  }

  if (latestSMA7 && latestSMA7.value < maxThreshold) {
    candidates.push({
      price: latestSMA7.value,
      label: `${timeframe}-M7`,
      timeframe,
      sourceType: 'SMA7',
      upsidePct: ((currentPrice - latestSMA7.value) / currentPrice) * 100,
    });
  }

  if (latestBB && latestBB.lower < maxThreshold && latestBB.lower > 0) {
    candidates.push({
      price: latestBB.lower,
      label: `${timeframe}-BB_Lower`,
      timeframe,
      sourceType: 'HTF_BB_Lower',
      upsidePct: ((currentPrice - latestBB.lower) / currentPrice) * 100,
    });
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.price - a.price);
  return candidates[0];
}

const EMPTY_SETUP_1234: TimeframeSetup1234 = {
  status: 'NONE',
  isBull: true,
  signalBarTime: null,
  signalPriceLevel: null,
  confluenceText: '',
  tp1Sma7: null,
  tp2Sma20: null,
  tp1Hit: false,
  tp2Hit: false,
};

export function calculateTimeframeATS(
  bars: OHLCVBar[],
  currentPrice: number,
  timeframe: Timeframe,
  recentDailyBars?: OHLCVBar[]
): TimeframeATSData {
  const Jack = calculateJackMatrix(
    bars,
    currentPrice,
    timeframe,
    recentDailyBars
  );
  const Oggy = calculateOggyMatrix(
    bars,
    currentPrice,
    timeframe,
    recentDailyBars
  );

  const sma7 = calculateSMASeries(bars, 7);
  const sma20 = calculateSMASeries(bars, 20);
  const latestSMA7 = sma7.length > 0 ? sma7[sma7.length - 1] : null;
  const latestSMA20 = sma20.length > 0 ? sma20[sma20.length - 1] : null;

  // Official BOLL ATS (ProRealTime): 20-period Simple, 2 StdDev, applied to Typical Price (H+L+C)/3
  const bollingerBands = calculateTypicalBollingerBands(bars, 20, 2);
  const latestBB =
    bollingerBands.length > 0
      ? bollingerBands[bollingerBands.length - 1]
      : null;
  const { oppositeBandCurvingInwards, bbCompressing } =
    detectBollingerCompression(bollingerBands, currentPrice);

  const parabolicSAR = calculateParabolicSAR(bars, 0.02, 0.2);
  const latestSAR =
    parabolicSAR.length > 0 ? parabolicSAR[parabolicSAR.length - 1] : null;
  const prevSAR =
    parabolicSAR.length > 1 ? parabolicSAR[parabolicSAR.length - 2] : null;

  const sarFlippedBullishRecently = Boolean(
    (latestSAR && latestSAR.isBullish && latestSAR.isFlip) ||
      (prevSAR && prevSAR.isBullish && prevSAR.isFlip && latestSAR?.isBullish)
  );

  const sarFlippedBearishRecently = Boolean(
    (latestSAR && !latestSAR.isBullish && latestSAR.isFlip) ||
      (prevSAR && !prevSAR.isBullish && prevSAR.isFlip && !latestSAR?.isBullish)
  );

  const Didi = calculateLocalDidi(
    timeframe,
    Jack,
    Oggy,
    latestSMA7,
    latestBB,
    currentPrice
  );

  return {
    timeframe,
    bars,
    Jack,
    Oggy,
    sma7,
    sma20,
    latestSMA7,
    latestSMA20,
    bollingerBands,
    latestBB,
    oppositeBandCurvingInwards,
    bbCompressing,
    parabolicSAR,
    latestSAR,
    sarFlippedBullishRecently,
    sarFlippedBearishRecently,
    Didi,
    setup1234: EMPTY_SETUP_1234,
  };
}

/**
 * Wilder's RMA ATR(14) — exact match to TradingView `ta.atr(14)`.
 */
function calculateATRSeries(bars: OHLCVBar[], period = 14): number[] {
  const n = bars.length;
  const atr = new Array<number>(n).fill(Number.NaN);
  if (n < period) return atr;

  const tr = new Array<number>(n).fill(0);
  tr[0] = bars[0].high - bars[0].low;
  for (let i = 1; i < n; i++) {
    const prevClose = bars[i - 1].close;
    tr[i] = Math.max(
      bars[i].high - bars[i].low,
      Math.abs(bars[i].high - prevClose),
      Math.abs(bars[i].low - prevClose)
    );
  }

  let sum = 0;
  for (let i = 0; i < period; i++) sum += tr[i];
  atr[period - 1] = sum / period;
  for (let i = period; i < n; i++) {
    atr[i] = (atr[i - 1] * (period - 1) + tr[i]) / period;
  }
  return atr;
}

/**
 * Exact port of `strong_bb_divergence` from `setup1234.pine` (lines 92-99):
 * Both Typical-price Bollinger Bands must expand outward by >= 5% of ATR(14) for 2 consecutive bars.
 */
function hasStrongBBDivergence(
  bbArr: BollingerBandPoint[],
  atrArr: number[],
  bbOffset: number,
  barIdx: number
): boolean {
  for (let i = 0; i <= 1; i++) {
    const k = barIdx - i;
    const bbIdx = k - bbOffset;
    if (bbIdx < 1 || bbIdx >= bbArr.length) return false;
    const atrVal = atrArr[k];
    if (!Number.isFinite(atrVal) || atrVal <= 0) return false;
    const minMove = atrVal * 0.05;
    const cur = bbArr[bbIdx];
    const prev = bbArr[bbIdx - 1];
    if (cur.upper - prev.upper < minMove || prev.lower - cur.lower < minMove) {
      return false;
    }
  }
  return true;
}

/**
 * Exact 1:1 port of `setup1234.pine` ("Setup Rebond Multi-HTF — Strict Mode"):
 * Single source of truth for S1 (Candidate), S2 (Confirmed), S3 (TP1 M7 Hit),
 * S4 (TP2 M20 Hit), and chart 1->2->3->4 markers + 2 Billes targets.
 */
function populateSetup1234Signals(
  timeframes: Record<Timeframe, TimeframeATSData>,
  currentPrice: number
): void {
  const triggerTfs: Timeframe[] = ['D', 'W', 'M', '3M', '6M'];

  // Multi-day/week/month monitoring lifecycle: setups stay active until either
  // invalidated (close breaks Didi SL) or completed (close crosses M20).
  const CANDIDATE_MAX_AGE: Record<Timeframe, number> = {
    D: 10,
    W: 4,
    M: 3,
    '3M': 20,
    '6M': 20,
    '12M': 20,
  };
  const CONFIRMED_MAX_AGE: Record<Timeframe, number> = {
    D: 25,
    W: 12,
    M: 8,
    '3M': 20,
    '6M': 20,
    '12M': 20,
  };
  // HTF approach tolerance (2.0%) & wick overshoot tolerance (1.0% W/M, 1.4% 3M/6M/12M)
  const TOL_APP_BY_HTF: Record<Timeframe, number> = {
    D: 0.02,
    W: 0.02,
    M: 0.02,
    '3M': 0.02,
    '6M': 0.02,
    '12M': 0.02,
  };
  const TOL_BRK_BY_HTF: Record<Timeframe, number> = {
    D: 0.01,
    W: 0.01,
    M: 0.01,
    '3M': 0.014,
    '6M': 0.014,
    '12M': 0.014,
  };
  const INVALID_TOL = 0.005;

  for (const tf of triggerTfs) {
    const tfData = timeframes[tf];
    const bars = tfData.bars;
    const bbArr = tfData.bollingerBands;
    if (
      bars.length < 22 ||
      bbArr.length < 3 ||
      !tfData.latestSMA7 ||
      !tfData.latestSMA20
    ) {
      tfData.setup1234 = { ...EMPTY_SETUP_1234 };
      continue;
    }

    const higherTfs = ALL_TIMEFRAMES.filter(
      (htf) => TIMEFRAME_ORDER_INDEX[htf] > TIMEFRAME_ORDER_INDEX[tf]
    );
    if (higherTfs.length === 0) {
      tfData.setup1234 = { ...EMPTY_SETUP_1234 };
      continue;
    }

    const bbOffset = bars.length - bbArr.length;
    const sma7Offset = bars.length - tfData.sma7.length;
    const sma20Offset = bars.length - tfData.sma20.length;
    const atrArr = calculateATRSeries(bars, 14);

    const candMaxAge = CANDIDATE_MAX_AGE[tf];
    const confMaxAge = CONFIRMED_MAX_AGE[tf];
    const scanMaxAge = Math.max(candMaxAge, confMaxAge);

    interface EvaluatedCandidate {
      barIdx: number;
      age: number;
      isBull: boolean;
      priceLevel: number;
      isConfirmed: boolean;
      step2BarIdx: number;
      tp1Hit: boolean;
      step3BarIdx: number;
      tp2Hit: boolean;
      step4BarIdx: number;
      matchedLevels: MatchedHTFLevel[];
      matchedBaselines: ATSBaseline[];
    }

    let bestCandidate: EvaluatedCandidate | null = null;

    // Scan from most recent bar back to scanMaxAge; pick the most recent valid setup
    for (let age = 0; age <= Math.min(scanMaxAge, bars.length - 3); age++) {
      const barIdx = bars.length - 1 - age;
      const testBar = bars[barIdx];
      const bbIdx = barIdx - bbOffset;
      if (bbIdx < 2 || bbIdx >= bbArr.length) continue;

      const bbAtBar = bbArr[bbIdx];
      const prevBbAtBar = bbArr[bbIdx - 1];
      if (bbAtBar.upper <= bbAtBar.lower) continue;

      // 2-bar ATR BB divergence (setup1234.pine) + 0.2% band breakout
      const isDiverging = hasStrongBBDivergence(bbArr, atrArr, bbOffset, barIdx);
      if (!isDiverging) continue;

      const bullBreakout = testBar.low <= bbAtBar.lower * (1 - 0.002);
      const bearBreakout =
        testBar.high >= bbAtBar.upper * (1 + 0.002) &&
        bbAtBar.lower < prevBbAtBar.lower;

      if (!bullBreakout && !bearBreakout) continue;

      const sidesToEval: Array<'BULL' | 'BEAR'> = [];
      if (bullBreakout) sidesToEval.push('BULL');
      if (bearBreakout) sidesToEval.push('BEAR');

      for (const sideKey of sidesToEval) {
        const isBull = sideKey === 'BULL';
        const priceLevel = isBull ? testBar.low : testBar.high;

        // 1. Invalidation checks across the ENTIRE active lifetime (Didi SL intact)
        let isValid = true;
        const invalidFloor = priceLevel * (1 - INVALID_TOL);
        const invalidCeil = priceLevel * (1 + INVALID_TOL);

        for (let k = barIdx; k < bars.length; k++) {
          if (isBull ? bars[k].close < invalidFloor : bars[k].close > invalidCeil) {
            isValid = false;
            break;
          }
        }
        if (!isValid) continue;

        // Expire setups that already closed across SMA20 more than 1 bar ago
        // (keeps fresh S4 TP2 M20 hits visible for 1-2 bars)
        if (age > 0) {
          for (let k = barIdx + 1; k < bars.length - 2; k++) {
            const s20Idx = k - sma20Offset;
            const s20AtK =
              s20Idx >= 0 && s20Idx < tfData.sma20.length
                ? tfData.sma20[s20Idx].value
                : tfData.latestSMA20.value;
            if (isBull ? bars[k].close >= s20AtK : bars[k].close <= s20AtK) {
              isValid = false;
              break;
            }
          }
        }
        if (!isValid) continue;

        // 2. Step 2 Confirmation (exact setup1234.pine lines 430-435 / 474-479):
        //    Opposite BB reverses direction on a strictly LATER bar within candidate_confirmation_window
        let step2BarIdx = -1;
        const confirmEnd = Math.min(bars.length - 1, barIdx + candMaxAge);
        for (let k = barIdx + 1; k <= confirmEnd; k++) {
          const bIdx = k - bbOffset;
          if (bIdx < 1 || bIdx >= bbArr.length) continue;
          const hookedInward = isBull
            ? bbArr[bIdx].upper < bbArr[bIdx - 1].upper
            : bbArr[bIdx].lower > bbArr[bIdx - 1].lower;
          if (hookedInward) {
            step2BarIdx = k;
            break;
          }
        }
        const isConfirmed = step2BarIdx >= 0;

        // Invalidation rule: once in Step 3 (opposite BB inverted inward), if the opposite BB
        // switches direction back outward (starts diverging again) on any later bar, invalidate.
        if (isConfirmed) {
          let reDiverged = false;
          for (let k = step2BarIdx + 1; k < bars.length; k++) {
            const bIdx = k - bbOffset;
            if (bIdx < 1 || bIdx >= bbArr.length) continue;
            const turnedBackOutward = isBull
              ? bbArr[bIdx].upper > bbArr[bIdx - 1].upper
              : bbArr[bIdx].lower < bbArr[bIdx - 1].lower;
            if (turnedBackOutward) {
              reDiverged = true;
              break;
            }
          }
          if (reDiverged) continue;
        }

        // Enforce exact display age window (candidate_max_age for S1, confirmed_max_age for S2/S3/S4)
        const maxDisplayAge = isConfirmed ? confMaxAge : candMaxAge;
        if (age > maxDisplayAge) continue;

        // 3. Strictly Higher-TF S/R Confluence at Step 1 bar (all 10 levels from setup1234.pine)
        const matchedLevels: MatchedHTFLevel[] = [];
        const matchedBaselines: ATSBaseline[] = [];
        const refPrice = testBar.close;

        for (const htf of higherTfs) {
          const htfData = timeframes[htf];
          const tolApp = TOL_APP_BY_HTF[htf];
          const tolBrk = TOL_BRK_BY_HTF[htf];
          const htfLastBar =
            htfData.bars.length > 0
              ? htfData.bars[htfData.bars.length - 1]
              : null;

          const isNearBull = (target: number) =>
            target > 0 &&
            refPrice > target &&
            (testBar.low < target
              ? target - testBar.low <= refPrice * tolBrk
              : testBar.low - target <= refPrice * tolApp) &&
            (!htfLastBar || htfLastBar.low >= target - refPrice * tolBrk);

          const isNearBear = (target: number) =>
            target > 0 &&
            refPrice < target &&
            (testBar.high > target
              ? testBar.high - target <= refPrice * tolBrk
              : target - testBar.high <= refPrice * tolApp) &&
            (!htfLastBar || htfLastBar.high <= target + refPrice * tolBrk);

          const pushLevel = (
            label: string,
            kind: MatchedHTFLevel['kind'],
            price: number
          ) => {
            const distPct =
              currentPrice > 0
                ? Math.round((((price - currentPrice) / currentPrice) * 100) * 100) /
                  100
                : 0;
            matchedLevels.push({
              label,
              timeframe: htf,
              kind,
              price,
              distancePct: distPct,
            });
          };

          // 1. HTF SMA7 (rising for BUY, falling for SELL)
          if (htfData.latestSMA7) {
            if (isBull && htfData.latestSMA7.isGreen && isNearBull(htfData.latestSMA7.value)) {
              pushLevel(`${htf}-MM7`, 'MM7', htfData.latestSMA7.value);
            } else if (
              !isBull &&
              !htfData.latestSMA7.isGreen &&
              isNearBear(htfData.latestSMA7.value)
            ) {
              pushLevel(`${htf}-MM7`, 'MM7', htfData.latestSMA7.value);
            }
          }

          // 2. HTF SMA20 (rising for BUY, falling for SELL)
          if (htfData.latestSMA20) {
            if (isBull && htfData.latestSMA20.isGreen && isNearBull(htfData.latestSMA20.value)) {
              pushLevel(`${htf}-MM20`, 'MM20', htfData.latestSMA20.value);
            } else if (
              !isBull &&
              !htfData.latestSMA20.isGreen &&
              isNearBear(htfData.latestSMA20.value)
            ) {
              pushLevel(`${htf}-MM20`, 'MM20', htfData.latestSMA20.value);
            }
          }

          // 3. HTF Polarities: Oggy (Pol6/7/8) & Jack (Pol19/20/21)
          for (const line of flattenTimeframeBaselines(
            htfData.Jack,
            htfData.Oggy,
            false
          )) {
            if (isBull && isNearBull(line.price)) {
              pushLevel(line.label, line.family, line.price);
              matchedBaselines.push(line);
            } else if (!isBull && isNearBear(line.price)) {
              pushLevel(line.label, line.family, line.price);
              matchedBaselines.push(line);
            }
          }

          // 4. HTF SAR AT.S (committed previous-period Wilder SAR)
          if (htfData.latestSAR && htfData.latestSAR.value > 0) {
            if (
              isBull &&
              htfData.latestSAR.isBullish &&
              isNearBull(htfData.latestSAR.value)
            ) {
              pushLevel(`${htf}-SAR`, 'SAR', htfData.latestSAR.value);
            } else if (
              !isBull &&
              !htfData.latestSAR.isBullish &&
              isNearBear(htfData.latestSAR.value)
            ) {
              pushLevel(`${htf}-SAR`, 'SAR', htfData.latestSAR.value);
            }
          }

          // 5. HTF Bollinger Bands (rising BBLow for BUY, falling BBHigh for SELL)
          if (htfData.latestBB) {
            if (
              isBull &&
              htfData.latestBB.lowerGreen &&
              isNearBull(htfData.latestBB.lower)
            ) {
              pushLevel(`${htf}-BB Low`, 'BB', htfData.latestBB.lower);
            } else if (
              !isBull &&
              !htfData.latestBB.upperGreen &&
              isNearBear(htfData.latestBB.upper)
            ) {
              pushLevel(`${htf}-BB Up`, 'BB', htfData.latestBB.upper);
            }
          }
        }

        if (matchedLevels.length === 0) continue;

        // Sort matched levels by highest timeframe first, then closest to live price
        matchedLevels.sort((a, b) => {
          const tfDiff =
            TIMEFRAME_ORDER_INDEX[b.timeframe] -
            TIMEFRAME_ORDER_INDEX[a.timeframe];
          if (tfDiff !== 0) return tfDiff;
          return Math.abs(a.distancePct) - Math.abs(b.distancePct);
        });

        // 4. Step 3 (TP1 M7 Hit) & Step 4 (TP2 M20 Hit) — strictly sequential after Step 2
        let tp1Hit = false;
        let step3BarIdx = -1;
        let tp2Hit = false;
        let step4BarIdx = -1;

        if (isConfirmed) {
          for (let k = step2BarIdx; k < bars.length; k++) {
            const s7Idx = k - sma7Offset;
            const m7AtK =
              s7Idx >= 0 && s7Idx < tfData.sma7.length
                ? tfData.sma7[s7Idx].value
                : tfData.latestSMA7.value;
            if (isBull ? bars[k].high >= m7AtK : bars[k].low <= m7AtK) {
              tp1Hit = true;
              step3BarIdx = k;
              break;
            }
          }
          if (tp1Hit && step3BarIdx >= 0) {
            for (let k = step3BarIdx; k < bars.length; k++) {
              const s20Idx = k - sma20Offset;
              const m20AtK =
                s20Idx >= 0 && s20Idx < tfData.sma20.length
                  ? tfData.sma20[s20Idx].value
                  : tfData.latestSMA20.value;
              if (isBull ? bars[k].high >= m20AtK : bars[k].low <= m20AtK) {
                tp2Hit = true;
                step4BarIdx = k;
                break;
              }
            }
          }
        }

        bestCandidate = {
          barIdx,
          age,
          isBull,
          priceLevel,
          isConfirmed,
          step2BarIdx,
          tp1Hit,
          step3BarIdx,
          tp2Hit,
          step4BarIdx,
          matchedLevels,
          matchedBaselines,
        };
        break;
      }

      if (bestCandidate) break;
    }

    if (!bestCandidate) {
      tfData.setup1234 = { ...EMPTY_SETUP_1234 };
      continue;
    }

    const signalBar = bars[bestCandidate.barIdx];
    const steps: SetupStepMarker[] = [
      {
        step: 1,
        time: signalBar.time,
        price: bestCandidate.priceLevel,
      },
    ];
    if (bestCandidate.isConfirmed && bestCandidate.step2BarIdx >= 0) {
      const b2 = bars[bestCandidate.step2BarIdx];
      steps.push({
        step: 2,
        time: b2.time,
        price: bestCandidate.isBull ? b2.low : b2.high,
      });
    }
    if (bestCandidate.tp1Hit && bestCandidate.step3BarIdx >= 0) {
      const b3 = bars[bestCandidate.step3BarIdx];
      steps.push({
        step: 3,
        time: b3.time,
        price: bestCandidate.isBull ? b3.high : b3.low,
      });
    }
    if (bestCandidate.tp2Hit && bestCandidate.step4BarIdx >= 0) {
      const b4 = bars[bestCandidate.step4BarIdx];
      steps.push({
        step: 4,
        time: b4.time,
        price: bestCandidate.isBull ? b4.high : b4.low,
      });
    }

    const stepNumber: 1 | 2 | 3 | 4 = !bestCandidate.isConfirmed
      ? 1
      : bestCandidate.tp1Hit && bestCandidate.tp2Hit
      ? 4
      : bestCandidate.tp1Hit
      ? 3
      : 2;

    tfData.setup1234 = {
      status: bestCandidate.isConfirmed ? 'CONFIRMED' : 'CANDIDATE',
      stepNumber,
      steps,
      isBull: bestCandidate.isBull,
      signalBarTime: signalBar.time,
      signalPriceLevel: bestCandidate.priceLevel,
      ageBars: bestCandidate.age,
      confluenceText: Array.from(
        new Set(bestCandidate.matchedLevels.map((l) => l.label))
      )
        .slice(0, 5)
        .join(', '),
      tp1Sma7: tfData.latestSMA7.value,
      tp2Sma20: tfData.latestSMA20.value,
      tp1Hit: bestCandidate.tp1Hit,
      tp2Hit: bestCandidate.tp2Hit,
      matchedLevels: bestCandidate.matchedLevels,
      matchedBaselines: bestCandidate.matchedBaselines,
    };
  }
}

export function calculateGlobalDidi(
  timeframes: Record<Timeframe, TimeframeATSData>,
  currentPrice: number
): DidiTarget | null {
  // Prefer Trigger/Short-term intermediate M7 or short-term control threshold (Étape 2/4),
  // else nearest unpierced HTF resistance
  if (
    timeframes.D.latestSMA7 &&
    timeframes.D.latestSMA7.value > currentPrice * 1.004
  ) {
    return {
      price: timeframes.D.latestSMA7.value,
      label: 'D-M7 (Bille 1)',
      timeframe: 'D',
      sourceType: 'SMA7',
      upsidePct:
        ((timeframes.D.latestSMA7.value - currentPrice) / currentPrice) * 100,
    };
  }

  const minThreshold = currentPrice * 1.002;
  const htfCandidates: DidiTarget[] = [];

  for (const tf of HIGHER_TIMEFRAMES) {
    const tfData = timeframes[tf];
    if (tfData.latestSMA7 && tfData.latestSMA7.value > minThreshold) {
      htfCandidates.push({
        price: tfData.latestSMA7.value,
        label: `${tf}-M7`,
        timeframe: tf,
        sourceType: 'SMA7',
        upsidePct:
          ((tfData.latestSMA7.value - currentPrice) / currentPrice) * 100,
      });
    }
    for (const line of flattenTimeframeBaselines(
      tfData.Jack,
      tfData.Oggy,
      true
    )) {
      if (line.polarity === 'RED' && line.price > minThreshold) {
        htfCandidates.push({
          price: line.price,
          label: line.label,
          timeframe: tf,
          sourceType: line.family === 'Jack' ? 'Red_Jack' : 'Red_Oggy',
          upsidePct: ((line.price - currentPrice) / currentPrice) * 100,
        });
      }
    }
    if (tfData.latestBB && tfData.latestBB.upper > minThreshold) {
      htfCandidates.push({
        price: tfData.latestBB.upper,
        label: `${tf}-BB_Upper`,
        timeframe: tf,
        sourceType: 'HTF_BB_Upper',
        upsidePct: ((tfData.latestBB.upper - currentPrice) / currentPrice) * 100,
      });
    }
  }

  if (htfCandidates.length > 0) {
    htfCandidates.sort((a, b) => a.price - b.price);
    return htfCandidates[0];
  }

  return timeframes.D.Didi;
}

export function calculateGlobalDownsideDidi(
  timeframes: Record<Timeframe, TimeframeATSData>,
  currentPrice: number
): DidiTarget | null {
  if (
    timeframes.D.latestSMA7 &&
    timeframes.D.latestSMA7.value < currentPrice * 0.996
  ) {
    return {
      price: timeframes.D.latestSMA7.value,
      label: 'D-M7 (Bille 1)',
      timeframe: 'D',
      sourceType: 'SMA7',
      upsidePct:
        ((currentPrice - timeframes.D.latestSMA7.value) / currentPrice) * 100,
    };
  }

  const maxThreshold = currentPrice * 0.998;
  const htfCandidates: DidiTarget[] = [];

  for (const tf of HIGHER_TIMEFRAMES) {
    const tfData = timeframes[tf];
    if (tfData.latestSMA7 && tfData.latestSMA7.value < maxThreshold) {
      htfCandidates.push({
        price: tfData.latestSMA7.value,
        label: `${tf}-M7`,
        timeframe: tf,
        sourceType: 'SMA7',
        upsidePct:
          ((currentPrice - tfData.latestSMA7.value) / currentPrice) * 100,
      });
    }
    for (const line of flattenTimeframeBaselines(
      tfData.Jack,
      tfData.Oggy,
      true
    )) {
      if (line.polarity === 'GREEN' && line.price < maxThreshold) {
        htfCandidates.push({
          price: line.price,
          label: line.label,
          timeframe: tf,
          sourceType: line.family === 'Jack' ? 'Green_Jack' : 'Green_Oggy',
          upsidePct: ((currentPrice - line.price) / currentPrice) * 100,
        });
      }
    }
    if (
      tfData.latestBB &&
      tfData.latestBB.lower < maxThreshold &&
      tfData.latestBB.lower > 0
    ) {
      htfCandidates.push({
        price: tfData.latestBB.lower,
        label: `${tf}-BB_Lower`,
        timeframe: tf,
        sourceType: 'HTF_BB_Lower',
        upsidePct: ((currentPrice - tfData.latestBB.lower) / currentPrice) * 100,
      });
    }
  }

  if (htfCandidates.length > 0) {
    htfCandidates.sort((a, b) => b.price - a.price);
    return htfCandidates[0];
  }

  return calculateLocalDownsideDidi(
    'D',
    timeframes.D.Jack,
    timeframes.D.Oggy,
    timeframes.D.latestSMA7,
    timeframes.D.latestBB,
    currentPrice
  );
}

export function computeAllTimeframesATS(
  resampledBars: Record<Timeframe, OHLCVBar[]>,
  currentPrice: number
): {
  timeframes: Record<Timeframe, TimeframeATSData>;
  Didi: DidiTarget | null;
  downsideDidi: DidiTarget | null;
} {
  const timeframes = {} as Record<Timeframe, TimeframeATSData>;
  const recentDailyBars = resampledBars.D.slice(-16);

  for (const tf of ALL_TIMEFRAMES) {
    timeframes[tf] = calculateTimeframeATS(
      resampledBars[tf],
      currentPrice,
      tf,
      recentDailyBars
    );
  }

  populateSetup1234Signals(timeframes, currentPrice);

  const Didi = calculateGlobalDidi(timeframes, currentPrice);
  const downsideDidi = calculateGlobalDownsideDidi(timeframes, currentPrice);
  return { timeframes, Didi, downsideDidi };
}
