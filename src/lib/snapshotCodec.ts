import { getStockSector } from '../data/stockSectors.ts';
import {
  ALL_TIMEFRAMES,
  type ActiveTimeframeSetupBadge,
  type AssetCategory,
  type AtsState,
  type HTFLevelKind,
  type MatchedHTFLevel,
  type ScreenerResult,
  type SetupConfirmationStatus,
  type SetupDirection,
  type SetupScoreBreakdown,
  type SetupTransition,
  type Timeframe,
  type TimeframeHorizonSummary,
} from '../types/ats.ts';

const TRANSITIONS: readonly SetupTransition[] = [
  'ONGOING',
  'NEW_S1',
  'UP_S2',
  'UP_S3',
  'UP_S4',
] as const;

const STATES: readonly AtsState[] = [
  'NO SETUP',
  'INVALIDATED',
  'STEP 1: THE WALL',
  'STEP 2: REVERSAL CONFIRMED',
  'STEP 3: TP1 (M7) HIT',
  'STEP 4: TP2 (M20) HIT',
] as const;

const SAR_STATES: readonly TimeframeHorizonSummary['sarState'][] = [
  'NA',
  'BULL',
  'BEAR',
  'BULL_FLIP',
  'BEAR_FLIP',
] as const;

const BB_STATES: readonly TimeframeHorizonSummary['bbState'][] = [
  'NA',
  'EXPANDING',
  'COMPRESSING',
  'CURVING_IN',
] as const;

const LEVEL_KINDS: readonly HTFLevelKind[] = [
  'BB',
  'SAR',
  'MM7',
  'MM20',
  'Jack',
  'Oggy',
] as const;

const round2 = (n: number) => Math.round(n * 100) / 100;
const round4 = (n: number) => Math.round(n * 10000) / 10000;

/**
 * Compact tuple encoding for a single ScreenerResult so 3,000+ scanned stocks
 * (even with 1,500+ active S1–S4 setups) serialize to ~1.0–1.5 MB uncompressed
 * — safely well below Vercel's 4.5 MB serverless response payload limit.
 */
export interface CompactSnapshotWireRow {
  /** symbol */
  s: string;
  /** displaySymbol (omitted if identical to symbol) */
  ds?: string;
  /** company/asset name */
  n?: string;
  /** canonical GICS sector (stocks only) */
  sec?: string | null;
  /** livePrice */
  p: number;
  /** change24hPct */
  c: number;
  /** atsState index into STATES */
  st: number;
  /** setupSide: 1=BUY, -1=SELL, 0=NONE */
  sd: 1 | -1 | 0;
  /** bbExitTimeframe index into ALL_TIMEFRAMES (or -1) */
  bt: number;
  /** highestHtfTimeframe index into ALL_TIMEFRAMES (or -1) */
  ht: number;
  /** setupHierarchyRank */
  rk: number;
  /** setupConfidenceScore */
  sc: number;
  /**
   * scoreBreakdown tuple:
   * [tf, sr, close, nearDist, earlyOrRrPts, bbDiv, bbExp, distinctHtf, rrPts?, blendedRR?, rrTp1?, rrTp2?]
   */
  sb?: number[];
  /** matchedHtfLevels tuples: [label, tfIdx, kindIdx, price, distPct] */
  ml?: Array<[string, number, number, number, number]>;
  /** ClusterDensityCount */
  cd: number;
  /** RiskToDidi */
  rd: number;
  /** didiPrice */
  dp: number;
  /** trigger-TF M7 price (TP1) */
  m7?: number;
  /** trigger-TF M20 price (TP2) */
  m20?: number;
  /** setupStartedAt (ISO date YYYY-MM-DD of original Step 1 bar) */
  sa?: string;
  /** setupAgeBars (bars elapsed since Step 1 on trigger TF) */
  ag?: number;
  /** setupTransition index into TRANSITIONS */
  tr?: number;
  /** activeTfSetups compact tuples: [tfIdx, step, sideCode (1=BUY,-1=SELL), ageBars] */
  at?: Array<[number, 1 | 2 | 3 | 4, 1 | -1, number]>;
  /** check1Phase2Diverging */
  p2?: 1;
  /** activeWallLabel (active rows only) */
  wl?: string;
  /** volatilitySignal (active rows only) */
  vs?: string;
  /** thesisHeadline (active rows only) */
  th?: string;
  /**
   * horizonMatrix tuples in ALL_TIMEFRAMES order (D, W, M, 3M, 6M, 12M):
   * [greenCount, redCount, oggyCount, sarCode, bbCode, touchCode]
   * touchCode: 0=none, 1=GREEN Jack, 2=RED Jack, 3=GREEN Oggy, 4=RED Oggy
   */
  hm: Array<[number, number, number, number, number, number]>;
}

export interface CompactSnapshotPayload {
  v: 2;
  category: AssetCategory;
  scannedAt: string;
  totalAttempted?: number;
  totalScanned?: number;
  activeSetupCount?: number;
  failedCount?: number;
  universes: Record<string, string[]>;
  rows: CompactSnapshotWireRow[];
}

export interface DecodedSnapshotPayload {
  category: AssetCategory;
  scannedAt: string;
  totalAttempted?: number;
  totalScanned?: number;
  activeSetupCount?: number;
  failedCount?: number;
  universes: Record<string, string[]>;
  results: ScreenerResult[];
}

export function isCompactSnapshotPayload(
  raw: unknown
): raw is CompactSnapshotPayload {
  return (
    Boolean(raw) &&
    typeof raw === 'object' &&
    (raw as { v?: unknown }).v === 2 &&
    Array.isArray((raw as { rows?: unknown }).rows)
  );
}

export function encodeCompactSnapshot(input: {
  category: AssetCategory;
  scannedAt: string;
  totalAttempted?: number;
  totalScanned?: number;
  activeSetupCount?: number;
  failedCount?: number;
  universes?: Record<string, string[]>;
  results: ScreenerResult[];
}): CompactSnapshotPayload {
  const rows: CompactSnapshotWireRow[] = input.results.map((r) => {
    const stIdx = Math.max(0, STATES.indexOf(r.atsState));
    const isActive = stIdx >= 2;
    const sd: 1 | -1 | 0 =
      r.setupSide === 'BUY' ? 1 : r.setupSide === 'SELL' ? -1 : 0;
    const bt = r.bbExitTimeframe
      ? ALL_TIMEFRAMES.indexOf(r.bbExitTimeframe)
      : -1;
    const ht = r.highestHtfTimeframe
      ? ALL_TIMEFRAMES.indexOf(r.highestHtfTimeframe)
      : -1;

    const hm: Array<[number, number, number, number, number, number]> =
      ALL_TIMEFRAMES.map((tf) => {
        const h = r.horizonMatrix?.[tf];
        if (!h) return [0, 0, 0, 0, 0, 0];
        const sarCode = Math.max(0, SAR_STATES.indexOf(h.sarState));
        const bbCode = Math.max(0, BB_STATES.indexOf(h.bbState));
        let touchCode = 0;
        if (h.wallTouches && h.wallTouches.length > 0) {
          const hasOggy = h.wallTouches.some((w) => w.family === 'Oggy');
          const isGreen = h.wallTouches[0]?.polarity === 'GREEN';
          touchCode = hasOggy ? (isGreen ? 3 : 4) : isGreen ? 1 : 2;
        }
        return [
          h.greenCount || 0,
          h.redCount || 0,
          h.oggyCount || 0,
          sarCode,
          bbCode,
          touchCode,
        ];
      });

    const wire: CompactSnapshotWireRow = {
      s: r.symbol,
      p: round4(r.livePrice || 0),
      c: round2(r.change24hPct || 0),
      st: stIdx,
      sd,
      bt,
      ht,
      rk: r.setupHierarchyRank || 0,
      sc: r.setupConfidenceScore || 0,
      cd: r.ClusterDensityCount || 0,
      rd: round2(r.RiskToDidi || 0),
      dp: round4(r.didiPrice || 0),
      hm,
    };

    if (r.displaySymbol && r.displaySymbol !== r.symbol) {
      wire.ds = r.displaySymbol;
    }
    if (r.name) {
      wire.n = r.name.length > 36 ? r.name.slice(0, 36) : r.name;
    }
    if (input.category === 'stocks') {
      const sec = getStockSector(r.symbol, r.sector);
      if (sec) wire.sec = sec;
    }

    if (isActive) {
      if (r.tp1M7Price && r.tp1M7Price > 0) wire.m7 = round4(r.tp1M7Price);
      if (r.tp2M20Price && r.tp2M20Price > 0) wire.m20 = round4(r.tp2M20Price);
      if (r.setupStartedAt) wire.sa = r.setupStartedAt;
      if (typeof r.setupAgeBars === 'number' && r.setupAgeBars > 0) {
        wire.ag = r.setupAgeBars;
      }
      if (r.setupTransition) {
        const trIdx = TRANSITIONS.indexOf(r.setupTransition);
        if (trIdx >= 0) wire.tr = trIdx;
      }
      if (r.activeTfSetups && r.activeTfSetups.length > 0) {
        wire.at = r.activeTfSetups.map((item) => [
          Math.max(0, ALL_TIMEFRAMES.indexOf(item.tf)),
          item.step,
          item.side === 'SELL' ? -1 : 1,
          item.ageBars || 0,
        ]);
      }
      if (r.scoreBreakdown) {
        const b = r.scoreBreakdown;
        wire.sb = [
          b.timeframePts || 0,
          b.srCountPts || 0,
          b.srClosenessPts ?? -1,
          round2(b.nearestSrDistPct ?? 0),
          b.earlinessPts || 0,
          b.bbDivergencePts || 0,
          round2(b.bbExpansionPct || 0),
          b.distinctHtfCount || 0,
          ...(b.rrPts !== undefined
            ? [
                b.rrPts,
                round2(b.blendedRR ?? 0),
                round2(b.rrTp1 ?? 0),
                round2(b.rrTp2 ?? 0),
              ]
            : []),
        ];
      }
      if (r.matchedHtfLevels && r.matchedHtfLevels.length > 0) {
        wire.ml = r.matchedHtfLevels.map((l) => [
          l.label,
          Math.max(0, ALL_TIMEFRAMES.indexOf(l.timeframe)),
          Math.max(0, LEVEL_KINDS.indexOf(l.kind)),
          round4(l.price),
          round2(l.distancePct),
        ]);
      }
      if (r.gatekeeperChecks?.check1Phase2Diverging) {
        wire.p2 = 1;
      }
      if (r.activeWallLabel) wire.wl = r.activeWallLabel;
      if (r.volatilitySignal) wire.vs = r.volatilitySignal;
      if (r.thesisHeadline) wire.th = r.thesisHeadline;
    }

    return wire;
  });

  return {
    v: 2,
    category: input.category,
    scannedAt: input.scannedAt,
    totalAttempted: input.totalAttempted,
    totalScanned: input.totalScanned ?? rows.length,
    activeSetupCount: input.activeSetupCount,
    failedCount: input.failedCount,
    universes: input.universes || {},
    rows,
  };
}

function buildCompactReasoningBullets(params: {
  atsState: AtsState;
  setupSide: 'BUY' | 'SELL' | 'NONE';
  bbExitTimeframe: Timeframe | null;
  highestHtfTimeframe: Timeframe | null;
  matchedHtfLevels: MatchedHTFLevel[];
  setupConfidenceScore: number;
  scoreBreakdown: SetupScoreBreakdown;
  didiPrice: number;
  riskToDidi: number;
}): string[] {
  const {
    atsState,
    setupSide,
    bbExitTimeframe,
    highestHtfTimeframe,
    matchedHtfLevels,
    setupConfidenceScore,
    scoreBreakdown,
    didiPrice,
    riskToDidi,
  } = params;

  if (
    atsState === 'NO SETUP' ||
    atsState === 'INVALIDATED' ||
    !bbExitTimeframe ||
    !highestHtfTimeframe
  ) {
    return [];
  }

  const srType = setupSide === 'SELL' ? 'Resistance' : 'Support';
  const lvlSummary = matchedHtfLevels
    .slice(0, 4)
    .map((l) => `${l.label} (${l.price})`)
    .join(' + ');

  return [
    `Bollinger Band Exit: Price exited the ${
      setupSide === 'SELL' ? 'Upper' : 'Lower'
    } Bollinger Band on the ${bbExitTimeframe} timeframe.`,
    `Higher-Timeframe ${srType} (${matchedHtfLevels.length} matched > ${bbExitTimeframe}): ${lvlSummary}.`,
    `Conviction Score: ${setupConfidenceScore}/100 (TF ${scoreBreakdown.timeframePts}/25 · S/R ${scoreBreakdown.srCountPts}/25 · Closeness ${scoreBreakdown.srClosenessPts ?? 0}/20 · Didi ${scoreBreakdown.earlinessPts}/15 · BB Div ${scoreBreakdown.bbDivergencePts}/15).`,
    `Didi Stop-Loss: ${didiPrice} (${riskToDidi.toFixed(2)}% Risk to Didi).`,
  ];
}

export function decodeCompactSnapshot(
  raw: CompactSnapshotPayload | DecodedSnapshotPayload
): DecodedSnapshotPayload {
  if (!isCompactSnapshotPayload(raw)) {
    return {
      category: raw.category,
      scannedAt: raw.scannedAt,
      totalAttempted: raw.totalAttempted,
      totalScanned: raw.totalScanned,
      activeSetupCount: raw.activeSetupCount,
      failedCount: raw.failedCount,
      universes: raw.universes || {},
      results: Array.isArray(raw.results) ? raw.results : [],
    };
  }

  const category = raw.category;
  const results: ScreenerResult[] = raw.rows.map((w) => {
    const atsState = STATES[w.st] ?? 'NO SETUP';
    const isActive = w.st >= 2;
    const setupSide: 'BUY' | 'SELL' | 'NONE' =
      w.sd === 1 ? 'BUY' : w.sd === -1 ? 'SELL' : 'NONE';
    const direction: SetupDirection =
      setupSide === 'BUY'
        ? 'LONG'
        : setupSide === 'SELL'
        ? 'SHORT'
        : 'NEUTRAL';
    const signalStatus: SetupConfirmationStatus =
      w.st >= 3 ? 'CONFIRMED' : w.st === 2 ? 'CANDIDATE' : 'WATCH';
    const bbExitTimeframe =
      w.bt >= 0 && w.bt < ALL_TIMEFRAMES.length ? ALL_TIMEFRAMES[w.bt] : null;
    const highestHtfTimeframe =
      w.ht >= 0 && w.ht < ALL_TIMEFRAMES.length ? ALL_TIMEFRAMES[w.ht] : null;

    const matchedHtfLevels: MatchedHTFLevel[] = (w.ml || []).map((m) => ({
      label: m[0],
      timeframe: ALL_TIMEFRAMES[m[1]] ?? 'W',
      kind: LEVEL_KINDS[m[2]] ?? 'Jack',
      price: m[3],
      distancePct: m[4],
    }));

    const scoreBreakdown: SetupScoreBreakdown = w.sb
      ? {
          timeframePts: w.sb[0] ?? 0,
          srCountPts: w.sb[1] ?? 0,
          ...(w.sb[2] !== undefined && w.sb[2] >= 0
            ? { srClosenessPts: w.sb[2] }
            : {}),
          nearestSrDistPct: w.sb[3] ?? 0,
          earlinessPts: w.sb[4] ?? 0,
          bbDivergencePts: w.sb[5] ?? 0,
          bbExpansionPct: w.sb[6] ?? 0,
          distinctHtfCount: w.sb[7] ?? 0,
          ...(w.sb[8] !== undefined
            ? {
                rrPts: w.sb[8],
                blendedRR: w.sb[9] ?? 0,
                rrTp1: w.sb[10] ?? 0,
                rrTp2: w.sb[11] ?? 0,
              }
            : {}),
        }
      : {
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
        };

    const horizonMatrix = {} as Record<Timeframe, TimeframeHorizonSummary>;
    ALL_TIMEFRAMES.forEach((tf, idx) => {
      const tuple = w.hm?.[idx];
      const greenCount = tuple?.[0] ?? 0;
      const redCount = tuple?.[1] ?? 0;
      const oggyCount = tuple?.[2] ?? 0;
      const sarState = SAR_STATES[tuple?.[3] ?? 0] ?? 'NA';
      const bbState = BB_STATES[tuple?.[4] ?? 0] ?? 'NA';
      const touchCode = tuple?.[5] ?? 0;

      const wallTouches: TimeframeHorizonSummary['wallTouches'] =
        touchCode > 0
          ? [
              {
                shortName: touchCode >= 3 ? 'Oggy' : 'Jack',
                label: `${tf}-${touchCode >= 3 ? 'Oggy' : 'Jack'}`,
                family: touchCode >= 3 ? 'Oggy' : 'Jack',
                polarity:
                  touchCode === 1 || touchCode === 3 ? 'GREEN' : 'RED',
                price: w.p,
                absDistancePct: 0,
              },
            ]
          : [];

      horizonMatrix[tf] = {
        timeframe: tf,
        greenCount,
        redCount,
        oggyCount,
        piercedCount: 0,
        greenLines: [],
        redLines: [],
        wallTouches,
        bbState,
        sarState,
        m7Price: null,
        m20Price: null,
      };
    });

    const reasoningBullets = buildCompactReasoningBullets({
      atsState,
      setupSide,
      bbExitTimeframe,
      highestHtfTimeframe,
      matchedHtfLevels,
      setupConfidenceScore: w.sc,
      scoreBreakdown,
      didiPrice: w.dp,
      riskToDidi: w.rd,
    });

    return {
      symbol: w.s,
      displaySymbol: w.ds ?? w.s,
      name: w.n,
      sector: category === 'stocks' ? getStockSector(w.s, w.sec) : null,
      category,
      livePrice: w.p,
      change24hPct: w.c,
      atsState,
      setupSide,
      bbExitTimeframe,
      highestHtfTimeframe,
      setupHierarchyRank: w.rk,
      setupConfidenceScore: w.sc,
      scoreBreakdown,
      matchedHtfLevels,
      direction,
      signalStatus,
      ClusterDensityCount: w.cd,
      RiskToDidi: w.rd,
      RiskToDidiPercentage: w.rd,
      didiPrice: w.dp,
      tp1M7Price: w.m7 ?? null,
      tp2M20Price: w.m20 ?? null,
      setupStartedAt: w.sa ?? null,
      setupAgeBars: w.ag ?? 0,
      setupTransition:
        w.tr !== undefined ? (TRANSITIONS[w.tr] ?? null) : null,
      activeTfSetups: (w.at || []).map(
        (t): ActiveTimeframeSetupBadge => ({
          tf: ALL_TIMEFRAMES[t[0]] ?? 'D',
          step: t[1],
          side: t[2] === -1 ? 'SELL' : 'BUY',
          startedAt: null,
          ageBars: t[3] ?? 0,
        })
      ),
      gatekeeperChecks: {
        didNotKnockout: atsState !== 'INVALIDATED',
        check1Phase2Diverging: Boolean(w.p2),
        check2OuterBandPush: isActive,
        check3OnHtfCluster: isActive,
        check4Phase3HookedInward: w.st >= 3,
      },
      isAtWall: isActive,
      isAtSupportWall: isActive && setupSide === 'BUY',
      isAtResistanceWall: isActive && setupSide === 'SELL',
      activeWallLabel: w.wl ?? (isActive ? `${highestHtfTimeframe ?? ''} Wall` : 'None'),
      wallPrice: matchedHtfLevels[0]?.price ?? null,
      wallProximityPct: matchedHtfLevels[0]?.distancePct ?? null,
      confluentWallLines: [],
      confluentResistanceLines: [],
      nearestGreenSupport: null,
      nearestRedResistance: null,
      volatilitySignal: w.vs ?? 'Inside Bollinger Bands / No HTF Match',
      stopLoss: w.dp,
      riskPct: w.rd,
      Didi: null,
      downsideDidi: null,
      effectiveTargetTP1: null,
      macroTargetTP2: null,
      riskRewardRatio:
        scoreBreakdown.blendedRR && scoreBreakdown.blendedRR > 0
          ? scoreBreakdown.blendedRR
          : null,
      horizonMatrix,
      thesisHeadline: w.th ?? (isActive ? atsState : 'NO SETUP'),
      reasoningBullets,
    };
  });

  return {
    category,
    scannedAt: raw.scannedAt,
    totalAttempted: raw.totalAttempted,
    totalScanned: raw.totalScanned ?? results.length,
    activeSetupCount: raw.activeSetupCount,
    failedCount: raw.failedCount,
    universes: raw.universes || {},
    results,
  };
}
