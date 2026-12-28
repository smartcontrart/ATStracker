import { getStockSector } from '../data/stockSectors.ts';
import { flattenTimeframeBaselines } from './atsIndicators.ts';
import { ALL_TIMEFRAMES, HIGHER_TIMEFRAMES } from '../types/ats.ts';
import type {
  AssetCategory,
  ATSBaseline,
  AtsState,
  AtsStateDetectionResult,
  DidiTarget,
  MacroTargetTP2,
  MatchedHTFLevel,
  ScreenerResult,
  SetupConfirmationStatus,
  SetupDirection,
  SetupScoreBreakdown,
  Timeframe,
  TimeframeATSData,
  TimeframeHorizonSummary,
} from '../types/ats.ts';

/**
 * Timeframe hierarchy rank: higher timeframe setups ALWAYS outrank lower timeframe setups.
 * (e.g., 3M BB exit + 6M/12M resistance >> D BB exit + W resistance)
 */
export const TIMEFRAME_RANK: Record<Timeframe, number> = {
  D: 0,
  W: 1,
  M: 2,
  '3M': 3,
  '6M': 4,
  '12M': 5,
};

/** Trigger timeframes scanned from HIGHEST to LOWEST (12M has no higher TF above it) */
const TRIGGER_TIMEFRAMES_DESC: readonly Timeframe[] = [
  '6M',
  '3M',
  'M',
  'W',
  'D',
] as const;

/** Proximity % tolerance by Higher Timeframe (higher TFs have much larger candles, so 4-6% is visually touching) */
const HTF_SR_PROXIMITY_TOL_BY_TF: Record<Timeframe, number> = {
  D: 0.02,
  W: 0.025,
  M: 0.04,
  '3M': 0.05,
  '6M': 0.055,
  '12M': 0.06,
};

/** Small AT.S "Autour" touch halo for dynamic curves (MM7, MM20, BB) that still hold their Green/Red slope color */
const DYNAMIC_CURVE_OVERSHOOT_BY_TF: Record<Timeframe, number> = {
  D: 0.005,
  W: 0.01,
  M: 0.02,
  '3M': 0.03,
  '6M': 0.03,
  '12M': 0.03,
};

const TRIGGER_TF_SCORE: Record<Timeframe, number> = {
  D: 2,
  W: 5,
  M: 8,
  '3M': 11,
  '6M': 13,
  '12M': 13,
};

const HTF_SR_TF_SCORE: Record<Timeframe, number> = {
  D: 1,
  W: 3,
  M: 5,
  '3M': 8,
  '6M': 10,
  '12M': 12,
};

export function getSetupStepNumber(state: AtsState | null | undefined): 1 | 2 | 3 | 4 | null {
  if (state === 'STEP 1: THE WALL') return 1;
  if (state === 'STEP 2: REVERSAL CONFIRMED') return 2;
  if (state === 'STEP 3: TP1 (M7) HIT') return 3;
  if (state === 'STEP 4: TP2 (M20) HIT') return 4;
  return null;
}

export function isAnyStepState(state: AtsState | null | undefined): boolean {
  return getSetupStepNumber(state) !== null;
}

/**
 * 0-100 Setup Confidence Score combining 5 pillars:
 * - Pillar 1 (0-25): Timeframe Power (BB-exit Trigger TF + Highest S/R TF)
 * - Pillar 2 (0-25): Number of Higher-TF Supports/Resistances backing the setup (+ Multi-HTF bonus)
 * - Pillar 3 (0-20): S/R Closeness — price closer to Support (above it for BUY) or Resistance (below it for SELL) scores higher
 * - Pillar 4 (0-15): Earliness / Proximity to Didi (closer to Didi = earlier = higher score)
 * - Pillar 5 (0-15): Bollinger Band Divergence on the trigger TF (stronger divergence = higher score)
 */
export function computeSetupConfidenceScore(params: {
  triggerTf: Timeframe;
  side?: 'BUY' | 'SELL' | 'NONE';
  livePrice?: number;
  matchedLevels: MatchedHTFLevel[];
  riskToDidiPct: number;
  phase2Diverging: boolean;
  bbExpansionPct: number;
}): { score: number; breakdown: SetupScoreBreakdown } {
  const {
    triggerTf,
    side = 'BUY',
    livePrice,
    matchedLevels,
    riskToDidiPct,
    phase2Diverging,
    bbExpansionPct,
  } = params;
  if (matchedLevels.length === 0) {
    return {
      score: 0,
      breakdown: {
        timeframePts: 0,
        srCountPts: 0,
        srClosenessPts: 0,
        nearestSrDistPct: 0,
        earlinessPts: 0,
        bbDivergencePts: 0,
        bbExpansionPct: 0,
        distinctHtfCount: 0,
      },
    };
  }

  // Pillar 1: Timeframe Power (max 25)
  const highestHtf = matchedLevels[0].timeframe;
  const timeframePts = Math.min(
    25,
    TRIGGER_TF_SCORE[triggerTf] + HTF_SR_TF_SCORE[highestHtf]
  );

  // Pillar 2: Number of Supports/Resistances + Multi-HTF Confluence (max 25)
  const count = matchedLevels.length;
  const distinctHtfCount = new Set(matchedLevels.map((l) => l.timeframe)).size;
  const baseCountPts =
    count >= 4 ? 22 : count === 3 ? 18 : count === 2 ? 13 : 6;
  const multiHtfBonus = distinctHtfCount >= 2 ? 3 : 0;
  const srCountPts = Math.min(25, baseCountPts + multiHtfBonus);

  // Pillar 3: Directional Closeness to Supports (below price for BUY) / Resistances (above price for SELL) (max 20)
  // Closer to the wall = higher score than price sitting further away above support / below resistance.
  const directionalDists = matchedLevels
    .map((l) => {
      if (livePrice && livePrice > 0 && l.price > 0) {
        if (side === 'BUY') {
          // Support sits below price; small dynamic halo overshoot counts as right on the support (~0%)
          return l.price <= livePrice
            ? ((livePrice - l.price) / livePrice) * 100
            : Math.min(0.4, ((l.price - livePrice) / livePrice) * 100);
        }
        if (side === 'SELL') {
          // Resistance sits above price; small dynamic halo overshoot counts as right on the resistance (~0%)
          return l.price >= livePrice
            ? ((l.price - livePrice) / livePrice) * 100
            : Math.min(0.4, ((livePrice - l.price) / livePrice) * 100);
        }
      }
      return Math.abs(l.distancePct);
    })
    .sort((a, b) => a - b);

  const nearestSrDistPct = directionalDists[0] ?? 0;
  const closestThree = directionalDists.slice(0, 3);
  const avgClosestThree =
    closestThree.reduce((sum, d) => sum + d, 0) / closestThree.length;
  const effectiveSrDistPct = nearestSrDistPct * 0.65 + avgClosestThree * 0.35;
  const srClosenessPts = Math.max(
    1,
    Math.min(20, Math.round(20 * Math.exp(-effectiveSrDistPct / 2.3)))
  );

  // Pillar 4: Earliness / Proximity to Didi (max 15)
  let earlinessPts = 1;
  if (riskToDidiPct <= 0.5) earlinessPts = 15;
  else if (riskToDidiPct <= 1.0) earlinessPts = 13;
  else if (riskToDidiPct <= 2.0) earlinessPts = 10;
  else if (riskToDidiPct <= 3.5) earlinessPts = 7;
  else if (riskToDidiPct <= 5.5) earlinessPts = 4;

  // Pillar 5: Bollinger Band Divergence on Trigger TF (max 15)
  let bbDivergencePts = 0;
  if (phase2Diverging) {
    if (bbExpansionPct >= 25) bbDivergencePts = 15;
    else if (bbExpansionPct >= 15) bbDivergencePts = 13;
    else if (bbExpansionPct >= 8) bbDivergencePts = 10;
    else if (bbExpansionPct >= 3) bbDivergencePts = 8;
    else bbDivergencePts = 6;
  } else if (bbExpansionPct >= 10) {
    bbDivergencePts = 5;
  } else if (bbExpansionPct > 0) {
    bbDivergencePts = 3;
  }

  const score = Math.min(
    100,
    timeframePts + srCountPts + srClosenessPts + earlinessPts + bbDivergencePts
  );
  return {
    score,
    breakdown: {
      timeframePts,
      srCountPts,
      srClosenessPts,
      nearestSrDistPct: Math.round(nearestSrDistPct * 100) / 100,
      earlinessPts,
      bbDivergencePts,
      bbExpansionPct: Math.round(bbExpansionPct * 10) / 10,
      distinctHtfCount,
    },
  };
}

/**
 * Upgrades any cached snapshot ScreenerResult created with the legacy 4-pillar score
 * to the 5-pillar score including Support/Resistance Closeness.
 */
export function normalizeScreenerScore(row: ScreenerResult): ScreenerResult {
  const hydratedSector =
    row.category === 'stocks'
      ? getStockSector(row.symbol, row.sector)
      : row.sector ?? null;

  if (
    !row.bbExitTimeframe ||
    !row.matchedHtfLevels ||
    row.matchedHtfLevels.length === 0 ||
    row.scoreBreakdown?.srClosenessPts !== undefined
  ) {
    if (row.sector !== hydratedSector) {
      return { ...row, sector: hydratedSector };
    }
    return row;
  }

  const { score, breakdown } = computeSetupConfidenceScore({
    triggerTf: row.bbExitTimeframe,
    side: row.setupSide,
    livePrice: row.livePrice,
    matchedLevels: row.matchedHtfLevels,
    riskToDidiPct: row.RiskToDidi,
    phase2Diverging: row.gatekeeperChecks?.check1Phase2Diverging ?? false,
    bbExpansionPct: row.scoreBreakdown?.bbExpansionPct ?? 0,
  });

  return {
    ...row,
    sector: hydratedSector,
    setupConfidenceScore: score,
    scoreBreakdown: breakdown,
  };
}

/**
 * Re-scores an existing ScreenerResult in-memory using a fresh live price & 24h change %.
 * Recomputes Pillar 3 (S/R Closeness), Pillar 4 (Didi Earliness), RiskToDidi, and
 * level distances while preserving full-scan Pillar 1 (Timeframes), Pillar 2 (S/R Count),
 * and Pillar 5 (BB Divergence) so compact snapshots with >6 HTF levels keep full precision.
 */
export function reScoreScreenerRowWithLiveQuote(
  row: ScreenerResult,
  livePrice: number,
  change24hPct?: number
): ScreenerResult {
  if (!Number.isFinite(livePrice) || livePrice <= 0) return row;

  const nextChange =
    typeof change24hPct === 'number' && Number.isFinite(change24hPct)
      ? change24hPct
      : row.change24hPct;

  if (
    !isAnyStepState(row.atsState) ||
    !row.bbExitTimeframe ||
    !row.matchedHtfLevels ||
    row.matchedHtfLevels.length === 0
  ) {
    return {
      ...row,
      livePrice,
      change24hPct: nextChange,
    };
  }

  // If the live quote matches the stored price (e.g. markets closed / fresh snapshot),
  // keep the exact full-precision snapshot score untouched rather than recomputing.
  if (
    row.livePrice > 0 &&
    Math.abs(livePrice - row.livePrice) / row.livePrice < 0.0001
  ) {
    if (nextChange === row.change24hPct) return row;
    return {
      ...row,
      change24hPct: nextChange,
    };
  }

  const side = row.setupSide;
  const didiPrice = row.didiPrice;
  const riskToDidiPct =
    didiPrice > 0
      ? side === 'BUY'
        ? Math.max(0, ((livePrice - didiPrice) / didiPrice) * 100)
        : Math.max(0, ((didiPrice - livePrice) / livePrice) * 100)
      : row.RiskToDidi;

  const roundedRisk = Math.round(riskToDidiPct * 100) / 100;

  const updatedLevels: MatchedHTFLevel[] = row.matchedHtfLevels.map((l) => ({
    ...l,
    distancePct:
      Math.round((((l.price - livePrice) / livePrice) * 100) * 100) / 100,
  }));

  const recomputed = computeSetupConfidenceScore({
    triggerTf: row.bbExitTimeframe,
    side,
    livePrice,
    matchedLevels: updatedLevels,
    riskToDidiPct: roundedRisk,
    phase2Diverging: Boolean(row.gatekeeperChecks?.check1Phase2Diverging),
    bbExpansionPct: row.scoreBreakdown?.bbExpansionPct ?? 0,
  });

  // Preserve full-scan structural pillars (Pillar 1, 2, 5) when available so
  // compact snapshots (which cap matchedHtfLevels at 6) keep exact S/R count points.
  const prev = row.scoreBreakdown;
  const timeframePts =
    prev && prev.timeframePts > 0
      ? prev.timeframePts
      : recomputed.breakdown.timeframePts;
  const srCountPts =
    prev && prev.srCountPts > 0
      ? prev.srCountPts
      : recomputed.breakdown.srCountPts;
  const distinctHtfCount =
    prev && prev.distinctHtfCount > 0
      ? prev.distinctHtfCount
      : recomputed.breakdown.distinctHtfCount;
  const bbDivergencePts =
    prev !== undefined
      ? prev.bbDivergencePts
      : recomputed.breakdown.bbDivergencePts;
  const bbExpansionPct =
    prev !== undefined
      ? prev.bbExpansionPct
      : recomputed.breakdown.bbExpansionPct;

  const srClosenessPts = recomputed.breakdown.srClosenessPts ?? 0;
  const nearestSrDistPct = recomputed.breakdown.nearestSrDistPct ?? 0;
  const earlinessPts = recomputed.breakdown.earlinessPts;

  const score = Math.min(
    100,
    timeframePts + srCountPts + srClosenessPts + earlinessPts + bbDivergencePts
  );

  return {
    ...row,
    livePrice,
    change24hPct: nextChange,
    setupConfidenceScore: score,
    scoreBreakdown: {
      timeframePts,
      srCountPts,
      srClosenessPts,
      nearestSrDistPct,
      earlinessPts,
      bbDivergencePts,
      bbExpansionPct,
      distinctHtfCount,
    },
    matchedHtfLevels: updatedLevels,
    wallProximityPct: updatedLevels[0]?.distancePct ?? row.wallProximityPct,
    RiskToDidi: roundedRisk,
    RiskToDidiPercentage: roundedRisk,
    riskPct: roundedRisk,
  };
}

export const ATS_STATE_SORT_PRIORITY: Record<AtsState, number> = {
  'STEP 2: REVERSAL CONFIRMED': 5,
  'STEP 1: THE WALL': 4,
  'STEP 3: TP1 (M7) HIT': 3,
  'STEP 4: TP2 (M20) HIT': 2,
  'NO SETUP': 1,
  INVALIDATED: 0,
};

function getStateTier(state: AtsState): number {
  if (state === 'STEP 1: THE WALL' || state === 'STEP 2: REVERSAL CONFIRMED') {
    return 2;
  }
  if (state === 'STEP 3: TP1 (M7) HIT' || state === 'STEP 4: TP2 (M20) HIT') {
    return 1;
  }
  return 0;
}

export type ScreenerSortKey = 'STATE' | 'CLUSTER' | 'RISK';

/**
 * Sorts screener results with Fresh S1/S2 setups at top, then S3/S4 target-hit setups, then inactive:
 * - Default ('STATE'): Tier -> Highest Conviction Score (0-100) -> S/R Count -> Higher TF Rank -> Tightest Risk to Didi.
 * - 'CLUSTER': ClusterDensityCount (desc) -> setupHierarchyRank (desc) -> RiskToDidi (asc).
 * - 'RISK': Tier -> RiskToDidi (asc) -> setupHierarchyRank (desc).
 */
export function compareScreenerResults(
  a: ScreenerResult,
  b: ScreenerResult,
  sortKey: ScreenerSortKey = 'STATE'
): number {
  const aTier = getStateTier(a.atsState);
  const bTier = getStateTier(b.atsState);

  if (sortKey === 'CLUSTER') {
    if (b.ClusterDensityCount !== a.ClusterDensityCount) {
      return b.ClusterDensityCount - a.ClusterDensityCount;
    }
    if (b.setupHierarchyRank !== a.setupHierarchyRank) {
      return b.setupHierarchyRank - a.setupHierarchyRank;
    }
    if (a.RiskToDidi !== b.RiskToDidi) {
      return a.RiskToDidi - b.RiskToDidi;
    }
    return a.symbol.localeCompare(b.symbol);
  }

  if (sortKey === 'RISK') {
    if (aTier !== bTier) return bTier - aTier;
    if (a.RiskToDidi !== b.RiskToDidi) return a.RiskToDidi - b.RiskToDidi;
    if (b.setupHierarchyRank !== a.setupHierarchyRank) {
      return b.setupHierarchyRank - a.setupHierarchyRank;
    }
    return a.symbol.localeCompare(b.symbol);
  }

  // Default ('STATE'): Fresh Entry Tier (S1/S2) -> Target-Hit Tier (S3/S4) -> Highest Score (0-100) -> S/R Count -> Higher TF Rank -> Tightest Risk to Didi -> Symbol
  if (aTier !== bTier) return bTier - aTier;
  if (b.setupConfidenceScore !== a.setupConfidenceScore) {
    return b.setupConfidenceScore - a.setupConfidenceScore;
  }
  if (b.ClusterDensityCount !== a.ClusterDensityCount) {
    return b.ClusterDensityCount - a.ClusterDensityCount;
  }
  if (b.setupHierarchyRank !== a.setupHierarchyRank) {
    return b.setupHierarchyRank - a.setupHierarchyRank;
  }
  const stateDiff =
    ATS_STATE_SORT_PRIORITY[b.atsState] - ATS_STATE_SORT_PRIORITY[a.atsState];
  if (stateDiff !== 0) return stateDiff;
  if (a.RiskToDidi !== b.RiskToDidi) {
    return a.RiskToDidi - b.RiskToDidi;
  }
  return a.symbol.localeCompare(b.symbol);
}

const SHORT_KEY_LABELS: Record<string, string> = {
  Jack_Minus1: 'Jack-1',
  Jack_0: 'Jack0',
  Jack_Plus1: 'Jack+1',
  Oggy_Minus1: 'Oggy-1',
  Oggy_0: 'Oggy0',
  Oggy_Plus1: 'Oggy+1',
};

function fmtNum(val: number, category: AssetCategory): string {
  if (category === 'forex') return val >= 50 ? val.toFixed(3) : val.toFixed(5);
  if (val < 1) return val.toFixed(5);
  if (val < 10) return val.toFixed(4);
  return val.toFixed(2);
}

function buildHorizonMatrix(
  timeframes: Record<Timeframe, TimeframeATSData>,
  livePrice: number
): Record<Timeframe, TimeframeHorizonSummary> {
  const matrix = {} as Record<Timeframe, TimeframeHorizonSummary>;

  for (const tf of ALL_TIMEFRAMES) {
    const tfData = timeframes[tf];
    const allLines = flattenTimeframeBaselines(tfData.Jack, tfData.Oggy, false);

    // Strictly exclude pierced lines (Green support > livePrice or Red resistance < livePrice)
    const unbrokenLines = allLines.filter(
      (l) =>
        !l.isPierced &&
        (l.polarity === 'GREEN' ? l.price <= livePrice : l.price >= livePrice)
    );
    const piercedCount = allLines.length - unbrokenLines.length;

    const greenLines: string[] = [];
    const redLines: string[] = [];
    let oggyCount = 0;
    const wallTouches: TimeframeHorizonSummary['wallTouches'] = [];

    for (const l of unbrokenLines) {
      const shortName = SHORT_KEY_LABELS[l.key] || l.key;
      if (l.family === 'Oggy') oggyCount++;
      if (l.polarity === 'GREEN') {
        greenLines.push(shortName);
      } else {
        redLines.push(shortName);
      }

      const absDistPct = (Math.abs(livePrice - l.price) / livePrice) * 100;
      if (absDistPct <= 1.5) {
        wallTouches.push({
          shortName,
          label: l.label,
          family: l.family,
          polarity: l.polarity,
          price: l.price,
          absDistancePct: absDistPct,
        });
      }
    }

    let bbState: TimeframeHorizonSummary['bbState'] = 'NA';
    if (tfData.latestBB) {
      if (tfData.oppositeBandCurvingInwards) bbState = 'CURVING_IN';
      else if (tfData.bbCompressing) bbState = 'COMPRESSING';
      else bbState = 'EXPANDING';
    }

    let sarState: TimeframeHorizonSummary['sarState'] = 'NA';
    if (tfData.latestSAR) {
      if (tfData.sarFlippedBullishRecently) sarState = 'BULL_FLIP';
      else if (tfData.sarFlippedBearishRecently) sarState = 'BEAR_FLIP';
      else sarState = tfData.latestSAR.isBullish ? 'BULL' : 'BEAR';
    }

    matrix[tf] = {
      timeframe: tf,
      greenCount: greenLines.length,
      redCount: redLines.length,
      oggyCount,
      piercedCount,
      greenLines,
      redLines,
      wallTouches,
      bbState,
      sarState,
      m7Price: tfData.latestSMA7?.value ?? null,
      m20Price: tfData.latestSMA20?.value ?? tfData.latestBB?.mid ?? null,
    };
  }

  return matrix;
}

/**
 * Finds all valid Higher-Timeframe (`htf > triggerTf`) Supports (for Bottom BB Exit)
 * or Resistances (for Top BB Exit) among: SAR, MM7, MM20, Jack, and Oggy.
 */
function findHigherTimeframeSR(params: {
  triggerTf: Timeframe;
  side: 'BUY' | 'SELL';
  livePrice: number;
  refExtremePrice: number;
  timeframes: Record<Timeframe, TimeframeATSData>;
}): {
  matchedLevels: MatchedHTFLevel[];
  matchedBaselines: ATSBaseline[];
} {
  const { triggerTf, side, livePrice, refExtremePrice, timeframes } = params;
  const triggerRank = TIMEFRAME_RANK[triggerTf];
  const higherTfs = ALL_TIMEFRAMES.filter(
    (tf) => TIMEFRAME_RANK[tf] > triggerRank
  );

  const matchedLevels: MatchedHTFLevel[] = [];
  const matchedBaselines: ATSBaseline[] = [];

  for (const htf of higherTfs) {
    const htfData = timeframes[htf];
    const proximityTol = HTF_SR_PROXIMITY_TOL_BY_TF[htf];
    const curveOvershoot = DYNAMIC_CURVE_OVERSHOOT_BY_TF[htf];

    // 1. Unbroken Jack & Oggy baselines (strictly excluding pierced lines)
    const unbroken = flattenTimeframeBaselines(htfData.Jack, htfData.Oggy, true);
    for (const line of unbroken) {
      if (side === 'BUY') {
        if (line.polarity === 'GREEN' && line.price <= livePrice) {
          const distLive = (livePrice - line.price) / livePrice;
          const distExt = Math.abs(refExtremePrice - line.price) / livePrice;
          if (distLive <= proximityTol || distExt <= proximityTol) {
            matchedLevels.push({
              label: line.label,
              timeframe: htf,
              kind: line.family,
              price: line.price,
              distancePct: distLive * 100,
            });
            matchedBaselines.push(line);
          }
        }
      } else {
        if (line.polarity === 'RED' && line.price >= livePrice) {
          const distLive = (line.price - livePrice) / livePrice;
          const distExt = Math.abs(line.price - refExtremePrice) / livePrice;
          if (distLive <= proximityTol || distExt <= proximityTol) {
            matchedLevels.push({
              label: line.label,
              timeframe: htf,
              kind: line.family,
              price: line.price,
              distancePct: distLive * 100,
            });
            matchedBaselines.push(line);
          }
        }
      }
    }

    // 2. MM7 (SMA 7) — Green/rising for Support, Red/falling for Resistance (with HTF "Autour" curve halo)
    if (htfData.latestSMA7 && htfData.latestSMA7.value > 0) {
      const m7 = htfData.latestSMA7.value;
      if (
        side === 'BUY' &&
        htfData.latestSMA7.isGreen &&
        m7 <= livePrice * (1 + curveOvershoot)
      ) {
        const distLive = Math.abs(livePrice - m7) / livePrice;
        const distExt = Math.abs(refExtremePrice - m7) / livePrice;
        if (distLive <= proximityTol || distExt <= proximityTol) {
          matchedLevels.push({
            label: `${htf}-MM7`,
            timeframe: htf,
            kind: 'MM7',
            price: m7,
            distancePct: distLive * 100,
          });
        }
      } else if (
        side === 'SELL' &&
        !htfData.latestSMA7.isGreen &&
        m7 >= livePrice * (1 - curveOvershoot)
      ) {
        const distLive = Math.abs(m7 - livePrice) / livePrice;
        const distExt = Math.abs(m7 - refExtremePrice) / livePrice;
        if (distLive <= proximityTol || distExt <= proximityTol) {
          matchedLevels.push({
            label: `${htf}-MM7`,
            timeframe: htf,
            kind: 'MM7',
            price: m7,
            distancePct: distLive * 100,
          });
        }
      }
    }

    // 3. MM20 (SMA 20) — Green/rising for Support, Red/falling for Resistance (with HTF "Autour" curve halo)
    if (htfData.latestSMA20 && htfData.latestSMA20.value > 0) {
      const m20 = htfData.latestSMA20.value;
      if (
        side === 'BUY' &&
        htfData.latestSMA20.isGreen &&
        m20 <= livePrice * (1 + curveOvershoot)
      ) {
        const distLive = Math.abs(livePrice - m20) / livePrice;
        const distExt = Math.abs(refExtremePrice - m20) / livePrice;
        if (distLive <= proximityTol || distExt <= proximityTol) {
          matchedLevels.push({
            label: `${htf}-MM20`,
            timeframe: htf,
            kind: 'MM20',
            price: m20,
            distancePct: distLive * 100,
          });
        }
      } else if (
        side === 'SELL' &&
        !htfData.latestSMA20.isGreen &&
        m20 >= livePrice * (1 - curveOvershoot)
      ) {
        const distLive = Math.abs(m20 - livePrice) / livePrice;
        const distExt = Math.abs(m20 - refExtremePrice) / livePrice;
        if (distLive <= proximityTol || distExt <= proximityTol) {
          matchedLevels.push({
            label: `${htf}-MM20`,
            timeframe: htf,
            kind: 'MM20',
            price: m20,
            distancePct: distLive * 100,
          });
        }
      }
    }

    // 4. Wilder SAR AT.S — Strictly unbroken & unflipped on the current HTF bar:
    //    Bullish (below price, bar low >= sar) for Support; Bearish (above price, bar high <= sar) for Resistance
    const htfLastBar =
      htfData.bars.length > 0 ? htfData.bars[htfData.bars.length - 1] : null;
    if (htfData.latestSAR && htfData.latestSAR.value > 0) {
      const sar = htfData.latestSAR.value;
      if (
        side === 'BUY' &&
        htfData.latestSAR.isBullish &&
        sar <= livePrice &&
        (!htfLastBar || htfLastBar.low >= sar)
      ) {
        const distLive = (livePrice - sar) / livePrice;
        const distExt = Math.abs(refExtremePrice - sar) / livePrice;
        if (distLive <= proximityTol || distExt <= proximityTol) {
          matchedLevels.push({
            label: `${htf}-SAR`,
            timeframe: htf,
            kind: 'SAR',
            price: sar,
            distancePct: distLive * 100,
          });
        }
      } else if (
        side === 'SELL' &&
        !htfData.latestSAR.isBullish &&
        sar >= livePrice &&
        (!htfLastBar || htfLastBar.high <= sar)
      ) {
        const distLive = (sar - livePrice) / livePrice;
        const distExt = Math.abs(sar - refExtremePrice) / livePrice;
        if (distLive <= proximityTol || distExt <= proximityTol) {
          matchedLevels.push({
            label: `${htf}-SAR`,
            timeframe: htf,
            kind: 'SAR',
            price: sar,
            distancePct: distLive * 100,
          });
        }
      }
    }

    // 5. Higher-Timeframe Bollinger Bands — STRICT band role + color polarity:
    //    BUY Support = ONLY Green (rising) LOWER BB; SELL Resistance = ONLY Red (falling) UPPER BB.
    //    (A Green Upper BB is NOT a Buy support, and a Red Lower BB is NOT a Sell resistance.)
    if (htfData.latestBB) {
      const { upper, lower, upperGreen, lowerGreen } = htfData.latestBB;
      if (side === 'BUY') {
        if (lower > 0 && lowerGreen && lower <= livePrice * (1 + curveOvershoot)) {
          const distLive = Math.abs(livePrice - lower) / livePrice;
          const distExt = Math.abs(refExtremePrice - lower) / livePrice;
          if (distLive <= proximityTol || distExt <= proximityTol) {
            matchedLevels.push({
              label: `${htf}-BB Low`,
              timeframe: htf,
              kind: 'BB',
              price: lower,
              distancePct: distLive * 100,
            });
          }
        }
      } else {
        if (upper > 0 && !upperGreen && upper >= livePrice * (1 - curveOvershoot)) {
          const distLive = Math.abs(upper - livePrice) / livePrice;
          const distExt = Math.abs(upper - refExtremePrice) / livePrice;
          if (distLive <= proximityTol || distExt <= proximityTol) {
            matchedLevels.push({
              label: `${htf}-BB Up`,
              timeframe: htf,
              kind: 'BB',
              price: upper,
              distancePct: distLive * 100,
            });
          }
        }
      }
    }
  }

  // Sort matched levels by highest timeframe first, then closest to livePrice
  matchedLevels.sort((a, b) => {
    const tfDiff = TIMEFRAME_RANK[b.timeframe] - TIMEFRAME_RANK[a.timeframe];
    if (tfDiff !== 0) return tfDiff;
    return a.distancePct - b.distancePct;
  });

  return { matchedLevels, matchedBaselines };
}

/**
 * Simplified Multi-Timeframe BB-Exit + Higher-Timeframe Support/Resistance Screener:
 *
 * 1. Scans trigger timeframes from HIGHEST to LOWEST (`6M -> 3M -> M -> W -> D`).
 * 2. Checks if price is exiting the Bollinger Band by the BOTTOM (Buy) or by the TOP (Sell).
 * 3. Checks if combined with a Support (Bottom exit) or Resistance (Top exit) on a STRICTLY HIGHER
 *    timeframe (`htf > triggerTf`) using: SAR, MM7, MM20, Jack, or Oggy.
 * 4. Ranks higher-timeframe setups strictly above lower-timeframe setups
 *    (e.g. 3M BB exit + 6M/12M resistance >> D BB exit + W resistance).
 */
export function detectAtsSetup(assetData: {
  livePrice: number;
  timeframes: Record<Timeframe, TimeframeATSData>;
}): AtsStateDetectionResult {
  const { livePrice, timeframes } = assetData;

  let bestMatch: {
    triggerTf: Timeframe;
    side: 'BUY' | 'SELL';
    highestHtf: Timeframe;
    rank: number;
    score: number;
    scoreBreakdown: SetupScoreBreakdown;
    matchedLevels: MatchedHTFLevel[];
    matchedBaselines: ATSBaseline[];
    didiPrice: number;
    didiM20Price: number | null;
    didiToM20Pct: number | null;
    riskToDidiPct: number;
    phase3HookedInward: boolean;
    phase2Diverging: boolean;
  } | null = null;

  for (const triggerTf of TRIGGER_TIMEFRAMES_DESC) {
    const tfData = timeframes[triggerTf];
    const bars = tfData.bars;
    const bbArr = tfData.bollingerBands;
    if (bars.length < 2 || bbArr.length < 2) continue;

    const curBar = bars[bars.length - 1];
    const prevBar = bars[bars.length - 2];
    const currBB = bbArr[bbArr.length - 1];
    const prevBB = bbArr[bbArr.length - 2];
    if (currBB.upper <= currBB.lower) continue;

    const m7 = tfData.latestSMA7?.value ?? currBB.mid;
    const m20 = tfData.latestSMA20?.value ?? currBB.mid;

    // Check if price exited the Bollinger Band on the current bar OR held a prior-bar exit
    // while STILL before TP1 (M7 / M20) — so Step 2 bounces off HTF S/R are detected before M7 is hit!
    const curExitedBottom =
      livePrice < currBB.lower || curBar.low <= currBB.lower * 1.002;
    const prevExitedBottomHeld =
      prevBar.low <= prevBB.lower * 1.002 &&
      curBar.low >= prevBar.low * 0.99 &&
      livePrice >= prevBar.low * 0.99;
    const stillBeforeBullTP1 =
      livePrice <= currBB.lower * 1.015 ||
      livePrice < Math.min(m7, m20) * 1.002;

    const curExitedTop =
      livePrice > currBB.upper || curBar.high >= currBB.upper * 0.998;
    const prevExitedTopHeld =
      prevBar.high >= prevBB.upper * 0.998 &&
      curBar.high <= prevBar.high * 1.01 &&
      livePrice <= prevBar.high * 1.01;
    const stillBeforeBearTP1 =
      livePrice >= currBB.upper * 0.985 ||
      livePrice > Math.max(m7, m20) * 0.998;

    const exitedBottom =
      (curExitedBottom || prevExitedBottomHeld) && stillBeforeBullTP1;
    const exitedTop =
      (curExitedTop || prevExitedTopHeld) && stillBeforeBearTP1;

    if (!exitedBottom && !exitedTop) continue;

    const sidesToCheck: Array<'BUY' | 'SELL'> = [];
    if (exitedBottom) sidesToCheck.push('BUY');
    if (exitedTop) sidesToCheck.push('SELL');

    for (const side of sidesToCheck) {
      const refExtremePrice =
        side === 'BUY'
          ? curExitedBottom
            ? Math.min(curBar.low, livePrice)
            : Math.min(prevBar.low, curBar.low, livePrice)
          : curExitedTop
          ? Math.max(curBar.high, livePrice)
          : Math.max(prevBar.high, curBar.high, livePrice);

      const { matchedLevels, matchedBaselines } = findHigherTimeframeSR({
        triggerTf,
        side,
        livePrice,
        refExtremePrice,
        timeframes,
      });

      if (matchedLevels.length === 0) continue;

      const highestHtf = matchedLevels[0].timeframe;
      const triggerRank = TIMEFRAME_RANK[triggerTf];
      const htfRank = TIMEFRAME_RANK[highestHtf];
      // Higher trigger timeframe & higher S/R timeframe ALWAYS outrank lower timeframes
      const rank =
        triggerRank * 100 + htfRank * 15 + Math.min(14, matchedLevels.length);

      // Step 2 requires the opposite BB to change BOTH direction AND color:
      // - BUY: upper BB flips from green (up) -> red (down)
      // - SELL: lower BB flips from red (down) -> green (up)
      const oppositeBandFlipped =
        side === 'BUY'
          ? prevBB.upperGreen && !currBB.upperGreen && currBB.upper < prevBB.upper
          : !prevBB.lowerGreen && currBB.lowerGreen && currBB.lower > prevBB.lower;
      const setupConfirmedOnSameSide =
        tfData.setup1234?.status === 'CONFIRMED' &&
        tfData.setup1234.isBull === (side === 'BUY');
      const stillActivelyBreakingOut =
        (side === 'BUY' ? livePrice < currBB.lower : livePrice > currBB.upper) &&
        currBB.bandwidth >= prevBB.bandwidth;
      const phase3HookedInward =
        (oppositeBandFlipped || setupConfirmedOnSameSide) &&
        !stillActivelyBreakingOut;
      const phase2Diverging =
        currBB.upper > prevBB.upper && currBB.lower < prevBB.lower;

      // Measure Bollinger Band divergence strength (% bandwidth expansion over 1-2 bars)
      const prev2BB = bbArr.length >= 3 ? bbArr[bbArr.length - 3] : null;
      const bwExp1 =
        prevBB.bandwidth > 0
          ? ((currBB.bandwidth - prevBB.bandwidth) / prevBB.bandwidth) * 100
          : 0;
      const bwExp2 =
        prev2BB && prev2BB.bandwidth > 0
          ? (((currBB.bandwidth - prev2BB.bandwidth) / prev2BB.bandwidth) *
              100) *
            0.65
          : bwExp1;
      const bbExpansionPct = Math.max(bwExp1, bwExp2);

      // Sync Didi extreme & M20-at-Didi with the per-TF setup1234 engine when active on same side
      const tfSetup = tfData.setup1234;
      const setupMatchesSide =
        tfSetup &&
        tfSetup.status !== 'NONE' &&
        tfSetup.signalPriceLevel !== null &&
        tfSetup.isBull === (side === 'BUY');

      const didiPrice = setupMatchesSide
        ? tfSetup.signalPriceLevel!
        : refExtremePrice;

      // Determine M20 at the exact Didi bar (either from setup1234 or curBar/prevBar)
      let didiM20Price: number | null = setupMatchesSide
        ? tfSetup.didiM20Price ?? null
        : null;
      if (didiM20Price === null) {
        const sma20Arr = tfData.sma20;
        const usedPrevBar =
          side === 'BUY'
            ? !curExitedBottom && prevBar.low <= curBar.low
            : !curExitedTop && prevBar.high >= curBar.high;
        if (usedPrevBar && sma20Arr.length >= 2) {
          didiM20Price = sma20Arr[sma20Arr.length - 2].value;
        } else {
          didiM20Price = tfData.latestSMA20?.value ?? currBB.mid;
        }
      }
      const didiToM20Pct =
        didiPrice > 0 && didiM20Price !== null && didiM20Price > 0
          ? Math.round((Math.abs(didiM20Price - didiPrice) / didiPrice) * 10000) /
            100
          : null;

      const riskToDidiPct =
        didiPrice > 0 && livePrice > 0
          ? side === 'BUY'
            ? Math.max(0, ((livePrice - didiPrice) / didiPrice) * 100)
            : Math.max(0, ((didiPrice - livePrice) / livePrice) * 100)
          : 0;

      const { score, breakdown } = computeSetupConfidenceScore({
        triggerTf,
        side,
        livePrice,
        matchedLevels,
        riskToDidiPct,
        phase2Diverging,
        bbExpansionPct,
      });

      if (
        !bestMatch ||
        score > bestMatch.score ||
        (score === bestMatch.score && rank > bestMatch.rank)
      ) {
        bestMatch = {
          triggerTf,
          side,
          highestHtf,
          rank,
          score,
          scoreBreakdown: breakdown,
          matchedLevels,
          matchedBaselines,
          didiPrice,
          didiM20Price,
          didiToM20Pct,
          riskToDidiPct,
          phase3HookedInward,
          phase2Diverging,
        };
      }
    }
  }

  // If no fresh Step 1 / Step 2 entry is active, check for Step 3 (TP1 M7 Hit) & Step 4 (TP2 M20 Hit)
  // progressions from the per-timeframe chronological 1-2-3-4 milestone engine
  if (!bestMatch) {
    let bestMatureMatch: {
      triggerTf: Timeframe;
      side: 'BUY' | 'SELL';
      highestHtf: Timeframe;
      rank: number;
      score: number;
      scoreBreakdown: SetupScoreBreakdown;
      matchedLevels: MatchedHTFLevel[];
      matchedBaselines: ATSBaseline[];
      didiPrice: number;
      didiM20Price: number | null;
      didiToM20Pct: number | null;
      riskToDidiPct: number;
      stepNumber: 3 | 4;
      phase2Diverging: boolean;
    } | null = null;

    for (const triggerTf of TRIGGER_TIMEFRAMES_DESC) {
      const tfData = timeframes[triggerTf];
      const setup = tfData.setup1234;
      if (
        !setup ||
        setup.status !== 'CONFIRMED' ||
        (setup.stepNumber !== 3 && setup.stepNumber !== 4)
      ) {
        continue;
      }

      const side: 'BUY' | 'SELL' = setup.isBull ? 'BUY' : 'SELL';
      const didiPrice = setup.signalPriceLevel ?? livePrice;
      // Ensure Didi wasn't knocked out by >1%
      if (side === 'BUY' && livePrice < didiPrice * 0.99) continue;
      if (side === 'SELL' && livePrice > didiPrice * 1.01) continue;

      const { matchedLevels, matchedBaselines } = findHigherTimeframeSR({
        triggerTf,
        side,
        livePrice,
        refExtremePrice: didiPrice,
        timeframes,
      });
      if (matchedLevels.length === 0) continue;

      const highestHtf = matchedLevels[0].timeframe;
      const triggerRank = TIMEFRAME_RANK[triggerTf];
      const htfRank = TIMEFRAME_RANK[highestHtf];
      const rank =
        triggerRank * 100 + htfRank * 15 + Math.min(14, matchedLevels.length);

      const bbArr = tfData.bollingerBands;
      const currBB = bbArr.length >= 2 ? bbArr[bbArr.length - 1] : null;
      const prevBB = bbArr.length >= 2 ? bbArr[bbArr.length - 2] : null;
      const phase2Diverging =
        currBB !== null &&
        prevBB !== null &&
        currBB.upper > prevBB.upper &&
        currBB.lower < prevBB.lower;
      const bbExpansionPct =
        currBB && prevBB && prevBB.bandwidth > 0
          ? ((currBB.bandwidth - prevBB.bandwidth) / prevBB.bandwidth) * 100
          : 0;

      const riskToDidiPct =
        didiPrice > 0 && livePrice > 0
          ? side === 'BUY'
            ? Math.max(0, ((livePrice - didiPrice) / didiPrice) * 100)
            : Math.max(0, ((didiPrice - livePrice) / livePrice) * 100)
          : 0;

      const { score, breakdown } = computeSetupConfidenceScore({
        triggerTf,
        side,
        livePrice,
        matchedLevels,
        riskToDidiPct,
        phase2Diverging,
        bbExpansionPct,
      });

      if (
        !bestMatureMatch ||
        score > bestMatureMatch.score ||
        (score === bestMatureMatch.score && rank > bestMatureMatch.rank)
      ) {
        bestMatureMatch = {
          triggerTf,
          side,
          highestHtf,
          rank,
          score,
          scoreBreakdown: breakdown,
          matchedLevels,
          matchedBaselines,
          didiPrice,
          didiM20Price: setup.didiM20Price ?? tfData.latestSMA20?.value ?? null,
          didiToM20Pct:
            setup.didiToM20Pct ??
            (didiPrice > 0 && tfData.latestSMA20
              ? Math.round(
                  (Math.abs(tfData.latestSMA20.value - didiPrice) / didiPrice) *
                    10000
                ) / 100
              : null),
          riskToDidiPct,
          stepNumber: setup.stepNumber,
          phase2Diverging,
        };
      }
    }

    if (bestMatureMatch) {
      const matureState: AtsState =
        bestMatureMatch.stepNumber === 4
          ? 'STEP 4: TP2 (M20) HIT'
          : 'STEP 3: TP1 (M7) HIT';
      return {
        state: matureState,
        setupSide: bestMatureMatch.side,
        bbExitTimeframe: bestMatureMatch.triggerTf,
        highestHtfTimeframe: bestMatureMatch.highestHtf,
        setupHierarchyRank: bestMatureMatch.rank,
        setupConfidenceScore: bestMatureMatch.score,
        scoreBreakdown: bestMatureMatch.scoreBreakdown,
        matchedHtfLevels: bestMatureMatch.matchedLevels,
        ClusterDensityCount: bestMatureMatch.matchedLevels.length,
        RiskToDidiPercentage: bestMatureMatch.riskToDidiPct,
        RiskToDidi: bestMatureMatch.riskToDidiPct,
        didiPrice: bestMatureMatch.didiPrice,
        didiM20Price: bestMatureMatch.didiM20Price,
        didiToM20Pct: bestMatureMatch.didiToM20Pct,
        clusterLines: bestMatureMatch.matchedBaselines,
        gatekeeperChecks: {
          didNotKnockout: true,
          check1Phase2Diverging: bestMatureMatch.phase2Diverging,
          check2OuterBandPush: true,
          check3OnHtfCluster: true,
          check4Phase3HookedInward: true,
        },
      };
    }

    const dBars = timeframes.D.bars;
    const latestD = dBars.length > 0 ? dBars[dBars.length - 1] : null;
    const fallbackDidi = latestD ? latestD.low : livePrice;
    const fallbackRisk =
      fallbackDidi > 0
        ? Math.max(0, ((livePrice - fallbackDidi) / fallbackDidi) * 100)
        : 0;
    const fallbackM20 = timeframes.D.latestSMA20?.value ?? null;
    const fallbackDidiToM20Pct =
      fallbackDidi > 0 && fallbackM20 !== null && fallbackM20 > 0
        ? Math.round((Math.abs(fallbackM20 - fallbackDidi) / fallbackDidi) * 10000) /
          100
        : null;

    return {
      state: 'NO SETUP',
      setupSide: 'NONE',
      bbExitTimeframe: null,
      highestHtfTimeframe: null,
      setupHierarchyRank: 0,
      setupConfidenceScore: 0,
      scoreBreakdown: {
        timeframePts: 0,
        srCountPts: 0,
        srClosenessPts: 0,
        nearestSrDistPct: 0,
        earlinessPts: 0,
        bbDivergencePts: 0,
        bbExpansionPct: 0,
        distinctHtfCount: 0,
      },
      matchedHtfLevels: [],
      ClusterDensityCount: 0,
      RiskToDidiPercentage: fallbackRisk,
      RiskToDidi: fallbackRisk,
      didiPrice: fallbackDidi,
      didiM20Price: fallbackM20,
      didiToM20Pct: fallbackDidiToM20Pct,
      clusterLines: [],
      gatekeeperChecks: {
        didNotKnockout: true,
        check1Phase2Diverging: false,
        check2OuterBandPush: false,
        check3OnHtfCluster: false,
        check4Phase3HookedInward: false,
      },
    };
  }

  const state: AtsState = bestMatch.phase3HookedInward
    ? 'STEP 2: REVERSAL CONFIRMED'
    : 'STEP 1: THE WALL';

  return {
    state,
    setupSide: bestMatch.side,
    bbExitTimeframe: bestMatch.triggerTf,
    highestHtfTimeframe: bestMatch.highestHtf,
    setupHierarchyRank: bestMatch.rank,
    setupConfidenceScore: bestMatch.score,
    scoreBreakdown: bestMatch.scoreBreakdown,
    matchedHtfLevels: bestMatch.matchedLevels,
    ClusterDensityCount: bestMatch.matchedLevels.length,
    RiskToDidiPercentage: bestMatch.riskToDidiPct,
    RiskToDidi: bestMatch.riskToDidiPct,
    didiPrice: bestMatch.didiPrice,
    didiM20Price: bestMatch.didiM20Price,
    didiToM20Pct: bestMatch.didiToM20Pct,
    clusterLines: bestMatch.matchedBaselines,
    gatekeeperChecks: {
      didNotKnockout: true,
      check1Phase2Diverging: bestMatch.phase2Diverging,
      check2OuterBandPush: true,
      check3OnHtfCluster: true,
      check4Phase3HookedInward: bestMatch.phase3HookedInward,
    },
  };
}

/**
 * Builds the full ScreenerResult payload powered by `detectAtsSetup(assetData)`.
 */
export function evaluateATSScreener(params: {
  symbol: string;
  displaySymbol: string;
  name?: string;
  category: AssetCategory;
  livePrice: number;
  change24hPct: number;
  timeframes: Record<Timeframe, TimeframeATSData>;
  Didi: DidiTarget | null;
  downsideDidi?: DidiTarget | null;
}): ScreenerResult {
  const {
    symbol,
    displaySymbol,
    name,
    category,
    livePrice,
    change24hPct,
    timeframes,
    Didi,
    downsideDidi = null,
  } = params;

  const horizonMatrix = buildHorizonMatrix(timeframes, livePrice);
  const detection = detectAtsSetup({ livePrice, timeframes });

  const htfGreenBaselines: ATSBaseline[] = [];
  const htfRedBaselines: ATSBaseline[] = [];
  for (const tf of HIGHER_TIMEFRAMES) {
    const tfData = timeframes[tf];
    for (const line of flattenTimeframeBaselines(
      tfData.Jack,
      tfData.Oggy,
      true
    )) {
      if (line.polarity === 'GREEN' && line.price <= livePrice) {
        htfGreenBaselines.push(line);
      } else if (line.polarity === 'RED' && line.price >= livePrice) {
        htfRedBaselines.push(line);
      }
    }
  }

  const nearestGreenSupport =
    htfGreenBaselines.length > 0
      ? [...htfGreenBaselines].sort(
          (a, b) =>
            Math.abs(livePrice - a.price) - Math.abs(livePrice - b.price)
        )[0]
      : null;

  const nearestRedResistance =
    htfRedBaselines.length > 0
      ? [...htfRedBaselines].sort(
          (a, b) =>
            Math.abs(a.price - livePrice) - Math.abs(b.price - livePrice)
        )[0]
      : null;

  const isActiveSetup = isAnyStepState(detection.state);

  const direction: SetupDirection =
    detection.setupSide === 'BUY'
      ? 'LONG'
      : detection.setupSide === 'SELL'
      ? 'SHORT'
      : 'NEUTRAL';

  const signalStatus: SetupConfirmationStatus =
    detection.state === 'STEP 2: REVERSAL CONFIRMED' ||
    detection.state === 'STEP 3: TP1 (M7) HIT' ||
    detection.state === 'STEP 4: TP2 (M20) HIT'
      ? 'CONFIRMED'
      : detection.state === 'STEP 1: THE WALL'
      ? 'CANDIDATE'
      : 'WATCH';

  const isAtSupportWall = isActiveSetup && direction === 'LONG';
  const isAtResistanceWall = isActiveSetup && direction === 'SHORT';
  const isAtWall = isAtSupportWall || isAtResistanceWall;

  const primaryMatched =
    detection.matchedHtfLevels.length > 0
      ? detection.matchedHtfLevels[0]
      : null;

  const activeWallLabel = primaryMatched
    ? detection.matchedHtfLevels.length > 1
      ? `${primaryMatched.label} (+${detection.matchedHtfLevels.length - 1})`
      : primaryMatched.label
    : 'No BB Exit + HTF S/R';

  const wallPrice = primaryMatched ? primaryMatched.price : null;
  const wallProximityPct = primaryMatched ? primaryMatched.distancePct : null;

  const isShortBias = direction === 'SHORT';
  const stopLoss = detection.didiPrice;
  const riskPct = detection.RiskToDidiPercentage;
  const effectiveTargetTP1 = isShortBias ? downsideDidi : Didi;

  const m20Candidates: MacroTargetTP2[] = [];
  for (const tf of ['D', ...HIGHER_TIMEFRAMES] as Timeframe[]) {
    const m20 =
      timeframes[tf].latestSMA20?.value ?? timeframes[tf].latestBB?.mid;
    if (!m20 || m20 <= 0) continue;
    const signedPct = ((m20 - livePrice) / livePrice) * 100;
    if (!isShortBias && signedPct > 0.6) {
      m20Candidates.push({
        price: m20,
        label: `${tf}-MM20`,
        timeframe: tf,
        upsidePct: signedPct,
      });
    } else if (isShortBias && signedPct < -0.6) {
      m20Candidates.push({
        price: m20,
        label: `${tf}-MM20`,
        timeframe: tf,
        upsidePct: signedPct,
      });
    }
  }

  let macroTargetTP2: MacroTargetTP2 | null = null;
  if (m20Candidates.length > 0) {
    m20Candidates.sort(
      (a, b) => Math.abs(a.upsidePct) - Math.abs(b.upsidePct)
    );
    macroTargetTP2 = m20Candidates[0];
  }

  const riskAmount = Math.max(
    Math.abs(livePrice - stopLoss),
    livePrice * 0.002
  );
  const liveReward =
    macroTargetTP2 && Math.abs(macroTargetTP2.upsidePct) > 0.4
      ? Math.abs(macroTargetTP2.price - livePrice)
      : 0;
  const riskRewardRatio =
    liveReward > 0 && riskAmount > 0 ? liveReward / riskAmount : null;

  const volatilitySignal =
    isActiveSetup && detection.bbExitTimeframe
      ? detection.state === 'STEP 4: TP2 (M20) HIT'
        ? `${detection.bbExitTimeframe} BB Exit → TP2 (M20) Hit`
        : detection.state === 'STEP 3: TP1 (M7) HIT'
        ? `${detection.bbExitTimeframe} BB Exit → TP1 (M7) Hit`
        : detection.state === 'STEP 2: REVERSAL CONFIRMED'
        ? `${detection.bbExitTimeframe} BB Exit → Phase 3 Reversal`
        : `${detection.bbExitTimeframe} BB Exit → On ${detection.highestHtfTimeframe} Wall`
      : 'Inside Bollinger Bands / No HTF Match';

  let thesisHeadline = '';
  const reasoningBullets: string[] = [];

  if (isActiveSetup && detection.bbExitTimeframe && detection.highestHtfTimeframe) {
    const exitSideDesc =
      detection.setupSide === 'BUY' ? 'Bottom BB Exit' : 'Top BB Exit';
    const srTypeDesc =
      detection.setupSide === 'BUY' ? 'Support' : 'Resistance';
    const levelList = detection.matchedHtfLevels
      .slice(0, 4)
      .map((l) => {
        const signedPct =
          livePrice > 0 ? ((l.price - livePrice) / livePrice) * 100 : 0;
        const sign = signedPct >= 0 ? '+' : '';
        return `${l.label} (${fmtNum(l.price, category)}, ${sign}${signedPct.toFixed(1)}%)`;
      })
      .join(' + ');

    thesisHeadline = `${detection.setupSide} • ${detection.bbExitTimeframe} ${exitSideDesc} + ${detection.highestHtfTimeframe} ${srTypeDesc} [${levelList}]`;

    reasoningBullets.push(
      `Bollinger Band Exit: Price exited the ${
        detection.setupSide === 'BUY' ? 'Lower' : 'Upper'
      } Bollinger Band on the ${detection.bbExitTimeframe} timeframe.`
    );
    reasoningBullets.push(
      `Higher-Timeframe ${srTypeDesc} (${detection.ClusterDensityCount} matched level${
        detection.ClusterDensityCount > 1 ? 's' : ''
      } > ${detection.bbExitTimeframe}): ${levelList}.`
    );
    reasoningBullets.push(
      `Conviction Score: ${detection.setupConfidenceScore}/100 (Timeframes: ${detection.scoreBreakdown.timeframePts}/25 · S/R Count: ${detection.scoreBreakdown.srCountPts}/25 [${detection.ClusterDensityCount} level${
        detection.ClusterDensityCount > 1 ? 's' : ''
      } across ${detection.scoreBreakdown.distinctHtfCount} HTF${
        detection.scoreBreakdown.distinctHtfCount > 1 ? 's' : ''
      }] · S/R Closeness: ${detection.scoreBreakdown.srClosenessPts ?? 0}/20 [nearest ${(
        detection.scoreBreakdown.nearestSrDistPct ?? 0
      ).toFixed(2)}%] · Didi Earliness: ${detection.scoreBreakdown.earlinessPts}/15 · BB Divergence: ${detection.scoreBreakdown.bbDivergencePts}/15 [${
        detection.scoreBreakdown.bbExpansionPct >= 0 ? '+' : ''
      }${detection.scoreBreakdown.bbExpansionPct.toFixed(1)}% BW]).`
    );
    reasoningBullets.push(
      `Didi Stop-Loss: ${fmtNum(
        detection.didiPrice,
        category
      )} (${detection.RiskToDidiPercentage.toFixed(2)}% Risk to Didi).`
    );
  } else {
    thesisHeadline =
      'NO SETUP — Price is not exiting a Bollinger Band onto a Higher-Timeframe Support/Resistance (SAR, MM7, MM20, Jack, Oggy).';
    reasoningBullets.push(
      'Requires: (1) Price exiting Lower or Upper Bollinger Band on D, W, M, 3M, or 6M, combined with (2) an unbroken Support or Resistance (SAR, MM7, MM20, Jack, or Oggy) on a strictly higher timeframe.'
    );
  }

  const timeframeSteps: Partial<Record<Timeframe, 1 | 2 | 3 | 4>> = {};
  for (const tf of ALL_TIMEFRAMES) {
    const st = timeframes[tf]?.setup1234;
    if (st && st.status !== 'NONE' && st.stepNumber) {
      timeframeSteps[tf] = st.stepNumber;
    }
  }
  const primaryStep = getSetupStepNumber(detection.state);
  if (detection.bbExitTimeframe && primaryStep !== null) {
    timeframeSteps[detection.bbExitTimeframe] = primaryStep;
  }

  return {
    symbol,
    displaySymbol,
    name,
    sector: category === 'stocks' ? getStockSector(symbol) : null,
    category,
    livePrice,
    change24hPct,
    atsState: detection.state,
    timeframeSteps,
    setupSide: detection.setupSide,
    bbExitTimeframe: detection.bbExitTimeframe,
    highestHtfTimeframe: detection.highestHtfTimeframe,
    setupHierarchyRank: detection.setupHierarchyRank,
    setupConfidenceScore: detection.setupConfidenceScore,
    scoreBreakdown: detection.scoreBreakdown,
    matchedHtfLevels: detection.matchedHtfLevels,
    direction,
    signalStatus,
    ClusterDensityCount: detection.ClusterDensityCount,
    RiskToDidi: detection.RiskToDidi,
    RiskToDidiPercentage: detection.RiskToDidiPercentage,
    didiPrice: detection.didiPrice,
    didiM20Price: detection.didiM20Price,
    didiToM20Pct: detection.didiToM20Pct,
    gatekeeperChecks: detection.gatekeeperChecks,
    isAtWall,
    isAtSupportWall,
    isAtResistanceWall,
    activeWallLabel,
    wallPrice,
    wallProximityPct,
    confluentWallLines:
      detection.setupSide === 'BUY' ? detection.clusterLines : [],
    confluentResistanceLines:
      detection.setupSide === 'SELL' ? detection.clusterLines : [],
    nearestGreenSupport,
    nearestRedResistance,
    volatilitySignal,
    stopLoss,
    riskPct,
    Didi,
    downsideDidi,
    effectiveTargetTP1,
    macroTargetTP2,
    riskRewardRatio,
    horizonMatrix,
    thesisHeadline,
    reasoningBullets,
  };
}
