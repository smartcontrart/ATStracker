/**
 * One-time / refreshable generator for `src/data/stockSectors.ts`.
 * Resolves the canonical GICS sector (11 standard sectors) for every stock in
 * MASTER_STOCKS_UNIVERSE (S&P 500 + STOXX 600 + Russell 2000 + Thematic lists)
 * using official public index CSVs (S&P 500, iShares IWM, iShares EXSA, STOXX 600, Russell 2000)
 * plus Yahoo Finance lookup for any remaining symbols.
 */

import fs from 'node:fs';
import path from 'node:path';
import YahooFinance from 'yahoo-finance2';
import { MASTER_STOCKS_UNIVERSE } from '../src/lib/assetUniverses.ts';

const yahooFinance = new YahooFinance({
  suppressNotices: ['yahooSurvey'],
});

export type CanonicalSector =
  | 'Technology'
  | 'Financials'
  | 'Health Care'
  | 'Industrials'
  | 'Consumer Discretionary'
  | 'Consumer Staples'
  | 'Energy'
  | 'Communication Services'
  | 'Materials'
  | 'Utilities'
  | 'Real Estate';

const CANONICAL_SECTORS: CanonicalSector[] = [
  'Technology',
  'Financials',
  'Health Care',
  'Industrials',
  'Consumer Discretionary',
  'Consumer Staples',
  'Energy',
  'Communication Services',
  'Materials',
  'Utilities',
  'Real Estate',
];

const FETCH_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  Accept: 'text/csv,text/plain,text/html,*/*',
};

function normalizeSectorName(raw: string | null | undefined): CanonicalSector | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (!s || s === '-' || s === 'n/a' || s === 'other' || s === 'cash and/or derivatives') {
    return null;
  }

  // Information Technology / Tech
  if (
    s.includes('tech') ||
    s === 'it' ||
    s === 'informationstechnologie' ||
    s.includes('software') ||
    s.includes('semiconductor')
  ) {
    return 'Technology';
  }

  // Health Care
  if (
    s.includes('health') ||
    s.includes('gesundheit') ||
    s.includes('pharma') ||
    s.includes('biotech') ||
    s.includes('medical')
  ) {
    return 'Health Care';
  }

  // Real Estate (check before Financials because ICB used to group them)
  if (
    s.includes('real estate') ||
    s.includes('immobilien') ||
    s.includes('reit')
  ) {
    return 'Real Estate';
  }

  // Financials
  if (
    s.includes('financ') ||
    s.includes('finanz') ||
    s.includes('bank') ||
    s.includes('insur') ||
    s.includes('versicherung')
  ) {
    return 'Financials';
  }

  // Communication Services / Telecom / Media
  if (
    s.includes('communic') ||
    s.includes('kommunik') ||
    s.includes('telecom') ||
    s.includes('telekom') ||
    s.includes('media') ||
    s.includes('medien')
  ) {
    return 'Communication Services';
  }

  // Consumer Staples / Defensive (check BEFORE discretionary because of "Nicht-Basiskonsumgüter")
  if (
    s.includes('nicht-basiskonsum') ||
    s.includes('zyklische') ||
    s.includes('discretionary') ||
    s.includes('cyclical') ||
    s.includes('retail') ||
    s.includes('automob') ||
    s.includes('travel & leisure') ||
    s.includes('personal & household') ||
    s.includes('consumer products')
  ) {
    return 'Consumer Discretionary';
  }

  if (
    s.includes('staple') ||
    s.includes('defensive') ||
    s.includes('basiskonsum') ||
    s.includes('food') ||
    s.includes('beverage') ||
    s.includes('tobacco') ||
    s.includes('personal care')
  ) {
    return 'Consumer Staples';
  }

  // Energy
  if (
    s.includes('energy') ||
    s.includes('energie') ||
    s.includes('oil') ||
    s.includes('gas')
  ) {
    return 'Energy';
  }

  // Utilities
  if (
    s.includes('utilit') ||
    s.includes('versorg')
  ) {
    return 'Utilities';
  }

  // Materials / Basic Resources / Chemicals
  if (
    s.includes('material') ||
    s.includes('basic resource') ||
    s.includes('rohstoff') ||
    s.includes('chem') ||
    s.includes('mining') ||
    s.includes('metals')
  ) {
    return 'Materials';
  }

  // Industrials
  if (
    s.includes('industr') ||
    s.includes('construction') ||
    s.includes('aerospace') ||
    s.includes('defense') ||
    s.includes('transport') ||
    s.includes('capital goods')
  ) {
    return 'Industrials';
  }

  return null;
}

function parseCSVLine(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

function parseTableCSV(csvText: string): Array<Record<string, string>> {
  const clean = csvText.replace(/^\uFEFF/, '');
  const lines = clean.split(/\r?\n/);
  let headerIdx = -1;
  let headers: string[] = [];

  for (let i = 0; i < Math.min(lines.length, 30); i++) {
    const cols = parseCSVLine(lines[i]);
    const lower = cols.map((c) => c.toLowerCase());
    if (
      lower.some(
        (c) =>
          c === 'symbol' ||
          c === 'ticker' ||
          c === 'emittententicker' ||
          c === 'yahoo_ticker' ||
          c === 'yahoo ticker'
      )
    ) {
      headerIdx = i;
      headers = cols;
      break;
    }
  }
  if (headerIdx < 0) return [];

  const rows: Array<Record<string, string>> = [];
  for (let i = headerIdx + 1; i < lines.length; i++) {
    const ln = lines[i].trim();
    if (!ln) continue;
    const cols = parseCSVLine(ln);
    if (cols.length < 2) continue;
    const rec: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      rec[headers[c]] = cols[c] ?? '';
    }
    rows.push(rec);
  }
  return rows;
}

function getField(rec: Record<string, string>, keys: string[]): string {
  for (const k of keys) {
    if (rec[k]) return rec[k];
  }
  const entries = Object.entries(rec);
  for (const k of keys) {
    const found = entries.find(([ek]) => ek.toLowerCase() === k.toLowerCase());
    if (found?.[1]) return found[1];
  }
  return '';
}

async function fetchText(url: string, timeoutMs = 20_000): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: FETCH_HEADERS,
      redirect: 'follow',
      signal: controller.signal,
    });
    if (!res.ok) {
      console.warn(`[fetch] HTTP ${res.status} for ${url}`);
      return null;
    }
    return await res.text();
  } catch (err) {
    console.warn(`[fetch] Failed ${url}:`, err instanceof Error ? err.message : String(err));
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function normalizeSym(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/^([A-Z0-9]+)\.([AB])$/, '$1-$2');
}

async function main() {
  const universeSet = new Set(MASTER_STOCKS_UNIVERSE);
  // Also map base ticker without exchange suffix to full European ticker(s)
  const baseToFull = new Map<string, string[]>();
  for (const sym of MASTER_STOCKS_UNIVERSE) {
    const base = sym.replace(/\.[A-Z]{1,3}$/, '').replace(/-[A-Z0-9]+$/, '');
    const arr = baseToFull.get(base) || [];
    arr.push(sym);
    baseToFull.set(base, arr);
  }

  const sectorMap = new Map<string, CanonicalSector>();

  const recordSector = (rawTicker: string, rawSector: string, allowBaseMatch = false) => {
    const sector = normalizeSectorName(rawSector);
    if (!sector) return;
    const norm = normalizeSym(rawTicker);
    if (universeSet.has(norm)) {
      sectorMap.set(norm, sector);
      return;
    }
    if (allowBaseMatch) {
      const base = norm.replace(/\.$/, '').replace(/\.[A-Z]{1,3}$/, '').replace(/\s+/g, '-');
      const matches = baseToFull.get(base);
      if (matches && matches.length === 1 && !sectorMap.has(matches[0])) {
        sectorMap.set(matches[0], sector);
      }
    }
  };

  // 1. Fetch public CSVs in parallel
  console.log(`Resolving sectors for ${MASTER_STOCKS_UNIVERSE.length} stocks...`);
  const csvSources: Array<{ name: string; url: string; allowBase?: boolean }> = [
    {
      name: 'S&P 500 (datasets)',
      url: 'https://raw.githubusercontent.com/datasets/s-and-p-500-companies/main/data/constituents.csv',
    },
    {
      name: 'STOXX 600 (chinobing)',
      url: 'https://raw.githubusercontent.com/chinobing/historical_sxxp_constituents/main/stoxx_europe_600_constituents.csv',
    },
    {
      name: 'Russell 2000 (quanthero)',
      url: 'https://raw.githubusercontent.com/quanthero/US_Indices_Constituents/main/Russell2000.csv',
    },
    {
      name: 'iShares IWM (Russell 2000)',
      url: 'https://www.ishares.com/us/products/239710/ishares-russell-2000-etf/1467271812596.ajax?fileType=csv&fileName=IWM_holdings&dataType=fund',
    },
    {
      name: 'iShares IVV (S&P 500)',
      url: 'https://www.ishares.com/us/products/239726/ishares-core-sp-500-etf/1467271812596.ajax?fileType=csv&fileName=IVV_holdings&dataType=fund',
    },
    {
      name: 'iShares EXSA (STOXX 600)',
      url: 'https://www.ishares.com/de/privatanleger/de/produkte/251931/ishares-stoxx-europe-600-ucits-etf-de-fund/1478358465952.ajax?fileType=csv&fileName=EXSA_holdings&dataType=fund',
      allowBase: true,
    },
  ];

  const csvResults = await Promise.all(
    csvSources.map(async (src) => ({
      ...src,
      text: await fetchText(src.url),
    }))
  );

  for (const src of csvResults) {
    if (!src.text) continue;
    const rows = parseTableCSV(src.text);
    const before = sectorMap.size;
    if (rows.length > 0) {
      console.log(`[csv] ${src.name}: ${rows.length} rows | cols: ${Object.keys(rows[0]).slice(0, 8).join(', ')}`);
    }
    for (const row of rows) {
      const sym = getField(row, [
        'Symbol',
        'Ticker',
        'Emittententicker',
        'yahoo_ticker',
        'Yahoo_Ticker',
        'Yahoo Ticker',
      ]);
      const sec = getField(row, [
        'GICS Sector',
        'Sector',
        'Sektor',
        'sector',
        'ICB Sector',
        'ICB Supersector',
        'Supersector',
        'Industry',
      ]);
      if (sym && sec) {
        recordSector(sym, sec, Boolean(src.allowBase));
      }
    }
    console.log(`[csv] ${src.name}: +${sectorMap.size - before} mapped (total=${sectorMap.size})`);
  }

  if (sectorMap.size === 0) {
    console.error('All CSV sector sources failed (offline or blocked). Aborting.');
    process.exit(1);
  }

  // 2. Look up remaining unmapped stocks via Yahoo Finance search/quoteSummary
  const missing = MASTER_STOCKS_UNIVERSE.filter(
    (s) => !sectorMap.has(s) && !s.startsWith('^')
  );
  console.log(`\nRemaining unmapped after CSVs: ${missing.length}. Querying Yahoo Finance...`);

  let cursor = 0;
  let yahooMapped = 0;
  const concurrency = 10;

  async function worker() {
    while (cursor < missing.length) {
      const idx = cursor++;
      const sym = missing[idx];
      try {
        // Prefer yahooFinance.search first (returns sectorDisp / sector cleanly without crumb overhead),
        // fallback to quoteSummary assetProfile if needed
        let rawSector: string | null = null;
        try {
          const searchRes = await yahooFinance.search(sym, { quotesCount: 5, newsCount: 0 }, { validateResult: false });
          const quotes = Array.isArray(searchRes?.quotes) ? searchRes.quotes : [];
          const exact = quotes.find(
            (q: Record<string, unknown>) =>
              typeof q?.symbol === 'string' && q.symbol.toUpperCase() === sym.toUpperCase()
          ) as Record<string, unknown> | undefined;
          if (exact) {
            rawSector =
              (typeof exact.sectorDisp === 'string' && exact.sectorDisp) ||
              (typeof exact.sector === 'string' && exact.sector) ||
              null;
          }
        } catch {
          // Fallback below
        }

        if (!rawSector) {
          try {
            const qs = (await yahooFinance.quoteSummary(
              sym,
              { modules: ['assetProfile'] },
              { validateResult: false }
            )) as { assetProfile?: { sector?: string; sectorDisp?: string } };
            rawSector = qs?.assetProfile?.sectorDisp || qs?.assetProfile?.sector || null;
          } catch {
            // Unavailable/delisted symbol
          }
        }

        const canon = normalizeSectorName(rawSector);
        if (canon) {
          sectorMap.set(sym, canon);
          yahooMapped++;
        }
      } catch {
        // Non-fatal
      }

      if ((idx + 1) % 100 === 0 || idx + 1 === missing.length) {
        console.log(`[yahoo] ${idx + 1}/${missing.length} checked | +${yahooMapped} mapped | total=${sectorMap.size}/${MASTER_STOCKS_UNIVERSE.length}`);
      }
      await new Promise((r) => setTimeout(r, 40));
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(concurrency, missing.length) }, () => worker())
  );

  // Group by canonical sector
  const bySector: Record<CanonicalSector, string[]> = {
    Technology: [],
    Financials: [],
    'Health Care': [],
    Industrials: [],
    'Consumer Discretionary': [],
    'Consumer Staples': [],
    Energy: [],
    'Communication Services': [],
    Materials: [],
    Utilities: [],
    'Real Estate': [],
  };

  for (const [sym, sec] of sectorMap.entries()) {
    bySector[sec].push(sym);
  }
  for (const sec of CANONICAL_SECTORS) {
    bySector[sec].sort();
  }

  const outPath = path.resolve(import.meta.dirname, '../src/data/stockSectors.ts');
  const lines: string[] = [
    '// Auto-generated GICS sector classification for MASTER_STOCKS_UNIVERSE',
    `// Generated: ${new Date().toISOString()} (${sectorMap.size}/${MASTER_STOCKS_UNIVERSE.length} stocks mapped)`,
    '',
    'export type StockSector =',
    ...CANONICAL_SECTORS.map((s) => `  | '${s}'`),
    ';',
    '',
    'export const ALL_STOCK_SECTORS: readonly StockSector[] = [',
    ...CANONICAL_SECTORS.map((s) => `  '${s}',`),
    '] as const;',
    '',
    'export const SECTOR_TICKERS: Record<StockSector, readonly string[]> = {',
  ];

  for (const sec of CANONICAL_SECTORS) {
    lines.push(`  '${sec}': ${JSON.stringify(bySector[sec])},`);
  }

  lines.push(
    '};',
    '',
    'const SYMBOL_TO_SECTOR_MAP: Map<string, StockSector> = (() => {',
    '  const map = new Map<string, StockSector>();',
    '  for (const sector of ALL_STOCK_SECTORS) {',
    '    for (const sym of SECTOR_TICKERS[sector]) {',
    '      map.set(sym, sector);',
    '    }',
    '  }',
    '  return map;',
    '})();',
    '',
    'export function normalizeStockSector(raw: string | null | undefined): StockSector | null {',
    '  if (!raw) return null;',
    '  const s = raw.trim().toLowerCase();',
    '  if (!s) return null;',
    "  if (s.includes('tech') || s === 'it' || s.includes('semiconductor') || s.includes('software')) return 'Technology';",
    "  if (s.includes('health') || s.includes('pharma') || s.includes('biotech')) return 'Health Care';",
    "  if (s.includes('real estate') || s.includes('reit') || s.includes('immobil')) return 'Real Estate';",
    "  if (s.includes('financ') || s.includes('bank') || s.includes('insur')) return 'Financials';",
    "  if (s.includes('communic') || s.includes('telecom') || s.includes('media')) return 'Communication Services';",
    "  if (s.includes('discretionary') || s.includes('cyclical') || s.includes('nicht-basiskonsum')) return 'Consumer Discretionary';",
    "  if (s.includes('staple') || s.includes('defensive') || s.includes('basiskonsum')) return 'Consumer Staples';",
    "  if (s.includes('energy') || s.includes('energie') || s.includes('oil')) return 'Energy';",
    "  if (s.includes('utilit') || s.includes('versorg')) return 'Utilities';",
    "  if (s.includes('material') || s.includes('basic resource') || s.includes('chem') || s.includes('mining')) return 'Materials';",
    "  if (s.includes('industr') || s.includes('aerospace') || s.includes('defense') || s.includes('construction')) return 'Industrials';",
    '  return null;',
    '}',
    '',
    'export function getStockSector(',
    '  symbol: string,',
    '  explicitSector?: string | null',
    '): StockSector | null {',
    '  if (explicitSector) {',
    '    const norm = normalizeStockSector(explicitSector);',
    '    if (norm) return norm;',
    '  }',
    '  const clean = symbol.trim().toUpperCase();',
    '  return SYMBOL_TO_SECTOR_MAP.get(clean) ?? null;',
    '}',
    ''
  );

  fs.writeFileSync(outPath, lines.join('\n'), 'utf8');
  console.log(`\nWrote ${outPath} (${sectorMap.size}/${MASTER_STOCKS_UNIVERSE.length} mapped)`);
  for (const sec of CANONICAL_SECTORS) {
    console.log(`  ${sec.padEnd(24)} ${bySector[sec].length}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
