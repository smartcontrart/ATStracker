import { getStockSector } from '../data/stockSectors.ts';
import { flattenTimeframeBaselines } from './atsIndicators.ts';
import { ALL_TIMEFRAMES, HIGHER_TIMEFRAMES } from '../types/ats.ts';
import type {
  ActiveTimeframeSetupBadge,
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
 * Computes Risk/Reward for taking `m7Weight` (default 50%) of the position at trigger-TF M7 (TP1)
 * and `1 - m7Weight` (default 50%) at trigger-TF M20 (TP2), with Stop-Loss at Didi.
 *
 * Example (BUY): livePrice = 105, Didi = 100, M7 = 115, M20 = 120, m7Weight = 0.5
 *  -> risk = 5, RR_M7 = 10/5 = 2.0, RR_M20 = 15/5 = 3.0 -> blendedRR = 2.5
 */
export function computeBlendedRiskReward(params: {
  livePrice: number;
  didiPrice: number;
  m7Price?: number | null;
  m20Price?: number | null;
  side: 'BUY' | 'SELL' | 'NONE';
  m7Weight?: number;
}): {
  riskAbs: number;
  rewardM7: number;
  rewardM20: number;
  rrTp1: number;
  rrTp2: number;
  blendedRR: number;
} {
  const { livePrice, didiPrice, m7Price, m20Price, side, m7Weight = 0.5 } =
    params;
  const w = Math.min(1, Math.max(0, m7Weight));

  if (
    !Number.isFinite(livePrice) ||
    livePrice <= 0 ||
    !Number.isFinite(didiPrice) ||
    didiPrice <= 0 ||
    side === 'NONE'
  ) {
    return {
      riskAbs: 0,
      rewardM7: 0,
      rewardM20: 0,
      rrTp1: 0,
      rrTp2: 0,
      blendedRR: 0,
    };
  }

  const rawRisk =
    side === 'BUY' ? livePrice - didiPrice : didiPrice - livePrice;
  // 0.25% floor prevents division by zero when price sits right on Didi
  const riskAbs = Math.max(rawRisk, livePrice * 0.0025);

  const rewardM7 =
    m7Price && Number.isFinite(m7Price) && m7Price > 0
      ? Math.max(0, side === 'BUY' ? m7Price - livePrice : livePrice - m7Price)
      : 0;
  const rewardM20 =
    m20Price && Number.isFinite(m20Price) && m20Price > 0
      ? Math.max(
          0,
          side === 'BUY' ? m20Price - livePrice : livePrice - m20Price
        )
      : 0;

  const rrTp1 = Math.min(99.9, rewardM7 / riskAbs);
  const rrTp2 = Math.min(99.9, rewardM20 / riskAbs);
  const blendedRR = w * rrTp1 + (1 - w) * rrTp2;

  return {
    riskAbs,
    rewardM7,
    rewardM20,
    rrTp1: Math.round(rrTp1 * 100) / 100,
    rrTp2: Math.round(rrTp2 * 100) / 100,
    blendedRR: Math.round(blendedRR * 100) / 100,
  };
}

/**
 * Piecewise-linear 0-25 score for Blended 50/50 Risk/Reward:
 * 0R -> 0 | 0.5R -> 4 | 1.0R -> 9 | 1.5R -> 13 | 2.0R -> 17 | 2.5R -> 20 | 3.0R -> 22 | 4.0R+ -> 25
 */
export function scoreBlendedRiskReward(rr: number): number {
  if (!Number.isFinite(rr) || rr <= 0) return 0;
  const knots: Array<[number, number]> = [
    [0, 0],
    [0.5, 4],
    [1.0, 9],
    [1.5, 13],
    [2.0, 17],
    [2.5, 20],
    [3.0, 22],
    [4.0, 25],
  ];
  if (rr >= 4.0) return 25;
  for (let i = 1; i < knots.length; i++) {
    const [x0, y0] = knots[i - 1];
    const [x1, y1] = knots[i];
    if (rr <= x1) {
      const t = (rr - x0) / (x1 - x0);
      return Math.round(y0 + t * (y1 - y0));
    }
  }
  return 25;
}

/**
 * 0-100 Setup Confidence Score (v2) combining 5 pillars:
 * - Pillar 1 (0-25): Timeframe Power (BB-exit Trigger TF + Highest S/R TF)
 * - Pillar 2 (0-20): Number of Higher-TF Supports/Resistances backing the setup (+ Multi-HTF bonus)
 * - Pillar 3 (0-15): S/R Closeness — price closer to Support (below for BUY) or Resistance (above for SELL)
 * - Pillar 4 (0-25): Blended 50/50 Risk/Reward (50% TP at M7 + 50% TP at M20 vs Didi SL)
 * - Pillar 5 (0-15): Step Confirmation & BB Dynamics (Step 2 opposite-BB hook = 15/15 > Step 1 = 5-10/15)
 */
export function computeSetupConfidenceScore(params: {
  triggerTf: Timeframe;
  side?: 'BUY' | 'SELL' | 'NONE';
  livePrice?: number;
  didiPrice?: number;
  m7Price?: number | null;
  m20Price?: number | null;
  stepNumber?: 1 | 2 | 3 | 4 | null;
  phase3HookedInward?: boolean;
  matchedLevels: MatchedHTFLevel[];
  riskToDidiPct: number;
  phase2Diverging: boolean;
  bbExpansionPct: number;
}): { score: number; breakdown: SetupScoreBreakdown } {
  const {
    triggerTf,
    side = 'BUY',
    livePrice,
    didiPrice,
    m7Price,
    m20Price,
    stepNumber,
    phase3HookedInward = false,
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
        rrPts: 0,
        blendedRR: 0,
        rrTp1: 0,
        rrTp2: 0,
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

  // Pillar 2: Number of Supports/Resistances + Multi-HTF Confluence (max 20)
  const count = matchedLevels.length;
  const distinctHtfCount = new Set(matchedLevels.map((l) => l.timeframe)).size;
  const baseCountPts =
    count >= 4 ? 17 : count === 3 ? 14 : count === 2 ? 10 : 5;
  const multiHtfBonus = distinctHtfCount >= 2 ? 3 : 0;
  const srCountPts = Math.min(20, baseCountPts + multiHtfBonus);

  // Pillar 3: Directional Closeness to Supports (below price for BUY) / Resistances (above price for SELL) (max 15)
  const directionalDists = matchedLevels
    .map((l) => {
      if (livePrice && livePrice > 0 && l.price > 0) {
        if (side === 'BUY') {
          return l.price <= livePrice
            ? ((livePrice - l.price) / livePrice) * 100
            : Math.min(0.4, ((l.price - livePrice) / livePrice) * 100);
        }
        if (side === 'SELL') {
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
    Math.min(15, Math.round(15 * Math.exp(-effectiveSrDistPct / 2.3)))
  );

  // Pillar 4: Blended 50/50 Risk/Reward using M7 (TP1) & M20 (TP2) vs Didi SL (max 25)
  const hasTargets =
    Boolean(livePrice && livePrice > 0 && didiPrice && didiPrice > 0) &&
    ((m7Price != null && m7Price > 0) || (m20Price != null && m20Price > 0));

  let rrPts = 0;
  let blendedRR = 0;
  let rrTp1 = 0;
  let rrTp2 = 0;

  if (hasTargets && livePrice && didiPrice) {
    const rrCalc = computeBlendedRiskReward({
      livePrice,
      didiPrice,
      m7Price,
      m20Price,
      side,
      m7Weight: 0.5,
    });
    blendedRR = rrCalc.blendedRR;
    rrTp1 = rrCalc.rrTp1;
    rrTp2 = rrCalc.rrTp2;
    rrPts = scoreBlendedRiskReward(blendedRR);
  } else {
    // Fallback for legacy cached snapshots lacking M7/M20 prices
    if (riskToDidiPct <= 0.5) rrPts = 22;
    else if (riskToDidiPct <= 1.0) rrPts = 19;
    else if (riskToDidiPct <= 2.0) rrPts = 15;
    else if (riskToDidiPct <= 3.5) rrPts = 10;
    else if (riskToDidiPct <= 5.5) rrPts = 6;
    else rrPts = 2;
  }

  // Pillar 5: Step Confirmation & BB Dynamics (max 15)
  // Step 2 (opposite BB hooked inward) outscores Step 1 (wall test) rather than being penalized.
  const effectiveStep = stepNumber ?? (phase3HookedInward ? 2 : 1);
  let bbDivergencePts = 5;
  if (effectiveStep === 2 || phase3HookedInward) {
    bbDivergencePts = 15;
  } else if (effectiveStep === 3 || effectiveStep === 4) {
    bbDivergencePts = 12;
  } else if (phase2Diverging) {
    if (bbExpansionPct >= 20) bbDivergencePts = 10;
    else if (bbExpansionPct >= 10) bbDivergencePts = 9;
    else if (bbExpansionPct >= 3) bbDivergencePts = 8;
    else bbDivergencePts = 7;
  } else if (bbExpansionPct > 0) {
    bbDivergencePts = 6;
  } else {
    bbDivergencePts = 5;
  }

  const score = Math.min(
    100,
    timeframePts + srCountPts + srClosenessPts + rrPts + bbDivergencePts
  );
  return {
    score,
    breakdown: {
      timeframePts,
      srCountPts,
      srClosenessPts,
      nearestSrDistPct: Math.round(nearestSrDistPct * 100) / 100,
      rrPts,
      blendedRR,
      rrTp1,
      rrTp2,
      earlinessPts: rrPts,
      bbDivergencePts,
      bbExpansionPct: Math.round(bbExpansionPct * 10) / 10,
      distinctHtfCount,
    },
  };
}

/**
 * Upgrades any cached snapshot ScreenerResult created with legacy scoring
 * to the v2 5-pillar score (S2 confirmation priority + 50/50 M7/M20 R/R).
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
    row.scoreBreakdown?.rrPts !== undefined
  ) {
    if (row.sector !== hydratedSector) {
      return { ...row, sector: hydratedSector };
    }
    return row;
  }

  const stepNum = getSetupStepNumber(row.atsState);
  const triggerHorizon = row.horizonMatrix?.[row.bbExitTimeframe];
  const m7Price = row.tp1M7Price ?? triggerHorizon?.m7Price ?? null;
  const m20Price = row.tp2M20Price ?? triggerHorizon?.m20Price ?? null;

  const { score, breakdown } = computeSetupConfidenceScore({
    triggerTf: row.bbExitTimeframe,
    side: row.setupSide,
    livePrice: row.livePrice,
    didiPrice: row.didiPrice,
    m7Price,
    m20Price,
    stepNumber: stepNum,
    phase3HookedInward:
      stepNum === 2 || Boolean(row.gatekeeperChecks?.check4Phase3HookedInward),
    matchedLevels: row.matchedHtfLevels,
    riskToDidiPct: row.RiskToDidi,
    phase2Diverging: row.gatekeeperChecks?.check1Phase2Diverging ?? false,
    bbExpansionPct: row.scoreBreakdown?.bbExpansionPct ?? 0,
  });

  return {
    ...row,
    sector: hydratedSector,
    tp1M7Price: m7Price,
    tp2M20Price: m20Price,
    riskRewardRatio:
      breakdown.blendedRR && breakdown.blendedRR > 0
        ? breakdown.blendedRR
        : row.riskRewardRatio,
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

  const stepNum = getSetupStepNumber(row.atsState);
  const triggerHorizon = row.horizonMatrix?.[row.bbExitTimeframe];
  const m7Price = row.tp1M7Price ?? triggerHorizon?.m7Price ?? null;
  const m20Price = row.tp2M20Price ?? triggerHorizon?.m20Price ?? null;

  const recomputed = computeSetupConfidenceScore({
    triggerTf: row.bbExitTimeframe,
    side,
    livePrice,
    didiPrice,
    m7Price,
    m20Price,
    stepNumber: stepNum,
    phase3HookedInward:
      stepNum === 2 || Boolean(row.gatekeeperChecks?.check4Phase3HookedInward),
    matchedLevels: updatedLevels,
    riskToDidiPct: roundedRisk,
    phase2Diverging: Boolean(row.gatekeeperChecks?.check1Phase2Diverging),
    bbExpansionPct: row.scoreBreakdown?.bbExpansionPct ?? 0,
  });

  // Preserve full-scan structural pillars (Pillar 1, 2, 5) when available on v2 rows
  const prev = row.scoreBreakdown;
  const isV2Prev = prev?.rrPts !== undefined;
  const timeframePts =
    isV2Prev && prev.timeframePts > 0
      ? prev.timeframePts
      : recomputed.breakdown.timeframePts;
  const srCountPts =
    isV2Prev && prev.srCountPts > 0
      ? prev.srCountPts
      : recomputed.breakdown.srCountPts;
  const distinctHtfCount =
    isV2Prev && prev.distinctHtfCount > 0
      ? prev.distinctHtfCount
      : recomputed.breakdown.distinctHtfCount;
  const bbDivergencePts =
    isV2Prev ? prev.bbDivergencePts : recomputed.breakdown.bbDivergencePts;
  const bbExpansionPct =
    prev !== undefined
      ? prev.bbExpansionPct
      : recomputed.breakdown.bbExpansionPct;

  const srClosenessPts = recomputed.breakdown.srClosenessPts ?? 0;
  const nearestSrDistPct = recomputed.breakdown.nearestSrDistPct ?? 0;
  const rrPts = recomputed.breakdown.rrPts ?? recomputed.breakdown.earlinessPts;
  const blendedRR = recomputed.breakdown.blendedRR ?? 0;
  const rrTp1 = recomputed.breakdown.rrTp1 ?? 0;
  const rrTp2 = recomputed.breakdown.rrTp2 ?? 0;

  const score = Math.min(
    100,
    timeframePts + srCountPts + srClosenessPts + rrPts + bbDivergencePts
  );

  return {
    ...row,
    livePrice,
    change24hPct: nextChange,
    tp1M7Price: m7Price,
    tp2M20Price: m20Price,
    riskRewardRatio: blendedRR > 0 ? blendedRR : row.riskRewardRatio,
    setupConfidenceScore: score,
    scoreBreakdown: {
      timeframePts,
      srCountPts,
      srClosenessPts,
      nearestSrDistPct,
      rrPts,
      blendedRR,
      rrTp1,
      rrTp2,
      earlinessPts: rrPts,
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
 * Single-Source-of-Truth Multi-Timeframe AT.S 1-2-3-4 Screener (powered by `setup1234.pine`):
 *
 * Scans trigger timeframes from HIGHEST to LOWEST (`6M -> 3M -> M -> W -> D`) using
 * `tfData.setup1234` computed by the exact `setup1234.pine` chronological engine so
 * S1, S2, S3, and S4 match the 6-pane chart 1->2->3->4 markers 100%.
 * Prefers fresh entries (S1 / S2) over mature target-hit setups (S3 / S4),
 * ranking by the v2 5-pillar Conviction Score (S2 > S1 + 50/50 M7/M20 R/R).
 */
export function detectAtsSetup(assetData: {
  livePrice: number;
  timeframes: Record<Timeframe, TimeframeATSData>;
}): AtsStateDetectionResult {
  const { livePrice, timeframes } = assetData;

  interface CandidateMatch {
    triggerTf: Timeframe;
    side: 'BUY' | 'SELL';
    stepNumber: 1 | 2 | 3 | 4;
    highestHtf: Timeframe;
    rank: number;
    score: number;
    scoreBreakdown: SetupScoreBreakdown;
    matchedLevels: MatchedHTFLevel[];
    matchedBaselines: ATSBaseline[];
    didiPrice: number;
    tp1M7Price: number | null;
    tp2M20Price: number | null;
    setupStartedAt: string | null;
    setupAgeBars: number;
    riskToDidiPct: number;
    phase3HookedInward: boolean;
    phase2Diverging: boolean;
  }

  let bestFreshMatch: CandidateMatch | null = null;
  let bestMatureMatch: CandidateMatch | null = null;
  const activeTfSetups: ActiveTimeframeSetupBadge[] = [];

  for (const triggerTf of TRIGGER_TIMEFRAMES_DESC) {
    const tfData = timeframes[triggerTf];
    const setup = tfData.setup1234;
    if (!setup || setup.status === 'NONE' || !setup.stepNumber) continue;

    const side: 'BUY' | 'SELL' = setup.isBull ? 'BUY' : 'SELL';
    const didiPrice = setup.signalPriceLevel ?? livePrice;
    const setupStartedAt = setup.signalBarTime ?? null;
    const setupAgeBars = setup.ageBars ?? 0;

    activeTfSetups.push({
      tf: triggerTf,
      step: setup.stepNumber,
      side,
      startedAt: setupStartedAt,
      ageBars: setupAgeBars,
    });

    let matchedLevels = setup.matchedLevels ?? [];
    let matchedBaselines = setup.matchedBaselines ?? [];
    if (matchedLevels.length === 0) {
      const fallback = findHigherTimeframeSR({
        triggerTf,
        side,
        livePrice,
        refExtremePrice: didiPrice,
        timeframes,
      });
      matchedLevels = fallback.matchedLevels;
      matchedBaselines = fallback.matchedBaselines;
    }
    if (matchedLevels.length === 0) continue;

    const highestHtf = matchedLevels[0].timeframe;
    const triggerRank = TIMEFRAME_RANK[triggerTf];
    const htfRank = TIMEFRAME_RANK[highestHtf];
    const rank =
      triggerRank * 100 + htfRank * 15 + Math.min(14, matchedLevels.length);

    const bbArr = tfData.bollingerBands;
    const currBB = bbArr.length >= 2 ? bbArr[bbArr.length - 1] : null;
    const prevBB = bbArr.length >= 2 ? bbArr[bbArr.length - 2] : null;
    const prev2BB = bbArr.length >= 3 ? bbArr[bbArr.length - 3] : null;

    const phase2Diverging =
      currBB !== null &&
      prevBB !== null &&
      currBB.upper > prevBB.upper &&
      currBB.lower < prevBB.lower;
    const bwExp1 =
      currBB && prevBB && prevBB.bandwidth > 0
        ? ((currBB.bandwidth - prevBB.bandwidth) / prevBB.bandwidth) * 100
        : 0;
    const bwExp2 =
      currBB && prev2BB && prev2BB.bandwidth > 0
        ? (((currBB.bandwidth - prev2BB.bandwidth) / prev2BB.bandwidth) * 100) *
          0.65
        : bwExp1;
    const bbExpansionPct = Math.max(bwExp1, bwExp2);

    const riskToDidiPct =
      didiPrice > 0 && livePrice > 0
        ? side === 'BUY'
          ? Math.max(0, ((livePrice - didiPrice) / didiPrice) * 100)
          : Math.max(0, ((didiPrice - livePrice) / livePrice) * 100)
        : 0;

    const tp1M7Price =
      tfData.latestSMA7?.value ?? setup.tp1Sma7 ?? currBB?.mid ?? null;
    const tp2M20Price =
      tfData.latestSMA20?.value ?? setup.tp2Sma20 ?? currBB?.mid ?? null;
    const stepNumber = setup.stepNumber;
    const phase3HookedInward = stepNumber >= 2;

    const { score, breakdown } = computeSetupConfidenceScore({
      triggerTf,
      side,
      livePrice,
      didiPrice,
      m7Price: tp1M7Price,
      m20Price: tp2M20Price,
      stepNumber,
      phase3HookedInward,
      matchedLevels,
      riskToDidiPct,
      phase2Diverging,
      bbExpansionPct,
    });

    const candidate: CandidateMatch = {
      triggerTf,
      side,
      stepNumber,
      highestHtf,
      rank,
      score,
      scoreBreakdown: breakdown,
      matchedLevels,
      matchedBaselines,
      didiPrice,
      tp1M7Price,
      tp2M20Price,
      setupStartedAt,
      setupAgeBars,
      riskToDidiPct,
      phase3HookedInward,
      phase2Diverging,
    };

    if (stepNumber === 1 || stepNumber === 2) {
      if (
        !bestFreshMatch ||
        candidate.score > bestFreshMatch.score ||
        (candidate.score === bestFreshMatch.score &&
          candidate.rank > bestFreshMatch.rank)
      ) {
        bestFreshMatch = candidate;
      }
    } else {
      if (
        !bestMatureMatch ||
        candidate.score > bestMatureMatch.score ||
        (candidate.score === bestMatureMatch.score &&
          candidate.rank > bestMatureMatch.rank)
      ) {
        bestMatureMatch = candidate;
      }
    }
  }

  const chosen = bestFreshMatch ?? bestMatureMatch;
  if (!chosen) {
    const dBars = timeframes.D.bars;
    const latestD = dBars.length > 0 ? dBars[dBars.length - 1] : null;
    const fallbackDidi = latestD ? latestD.low : livePrice;
    const fallbackRisk =
      fallbackDidi > 0
        ? Math.max(0, ((livePrice - fallbackDidi) / fallbackDidi) * 100)
        : 0;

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
        rrPts: 0,
        blendedRR: 0,
        rrTp1: 0,
        rrTp2: 0,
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

  const state: AtsState =
    chosen.stepNumber === 4
      ? 'STEP 4: TP2 (M20) HIT'
      : chosen.stepNumber === 3
      ? 'STEP 3: TP1 (M7) HIT'
      : chosen.stepNumber === 2
      ? 'STEP 2: REVERSAL CONFIRMED'
      : 'STEP 1: THE WALL';

  return {
    state,
    setupSide: chosen.side,
    bbExitTimeframe: chosen.triggerTf,
    highestHtfTimeframe: chosen.highestHtf,
    setupHierarchyRank: chosen.rank,
    setupConfidenceScore: chosen.score,
    scoreBreakdown: chosen.scoreBreakdown,
    matchedHtfLevels: chosen.matchedLevels,
    ClusterDensityCount: chosen.matchedLevels.length,
    RiskToDidiPercentage: chosen.riskToDidiPct,
    RiskToDidi: chosen.riskToDidiPct,
    didiPrice: chosen.didiPrice,
    tp1M7Price: chosen.tp1M7Price,
    tp2M20Price: chosen.tp2M20Price,
    setupStartedAt: chosen.setupStartedAt,
    setupAgeBars: chosen.setupAgeBars,
    activeTfSetups: [...activeTfSetups].sort(
      (a, b) => TIMEFRAME_RANK[a.tf] - TIMEFRAME_RANK[b.tf]
    ),
    clusterLines: chosen.matchedBaselines,
    gatekeeperChecks: {
      didNotKnockout: true,
      check1Phase2Diverging: chosen.phase2Diverging,
      check2OuterBandPush: true,
      check3OnHtfCluster: true,
      check4Phase3HookedInward: chosen.phase3HookedInward,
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
      `Conviction Score: ${detection.setupConfidenceScore}/100 (Timeframes: ${detection.scoreBreakdown.timeframePts}/25 · S/R Count: ${detection.scoreBreakdown.srCountPts}/20 [${detection.ClusterDensityCount} level${
        detection.ClusterDensityCount > 1 ? 's' : ''
      } across ${detection.scoreBreakdown.distinctHtfCount} HTF${
        detection.scoreBreakdown.distinctHtfCount > 1 ? 's' : ''
      }] · S/R Closeness: ${detection.scoreBreakdown.srClosenessPts ?? 0}/15 [nearest ${(
        detection.scoreBreakdown.nearestSrDistPct ?? 0
      ).toFixed(2)}%] · R/R 50/50 M7+M20: ${detection.scoreBreakdown.rrPts ?? detection.scoreBreakdown.earlinessPts}/25 [${(
        detection.scoreBreakdown.blendedRR ?? 0
      ).toFixed(2)}R] · Step & BB Signal: ${detection.scoreBreakdown.bbDivergencePts}/15).`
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

  return {
    symbol,
    displaySymbol,
    name,
    sector: category === 'stocks' ? getStockSector(symbol) : null,
    category,
    livePrice,
    change24hPct,
    atsState: detection.state,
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
    tp1M7Price: detection.tp1M7Price ?? null,
    tp2M20Price: detection.tp2M20Price ?? null,
    setupStartedAt: detection.setupStartedAt ?? null,
    setupAgeBars: detection.setupAgeBars ?? 0,
    activeTfSetups: detection.activeTfSetups ?? [],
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
    riskRewardRatio:
      detection.scoreBreakdown.blendedRR &&
      detection.scoreBreakdown.blendedRR > 0
        ? detection.scoreBreakdown.blendedRR
        : riskRewardRatio,
    horizonMatrix,
    thesisHeadline,
    reasoningBullets,
  };
}
