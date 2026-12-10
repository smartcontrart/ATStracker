import { useATSStore } from '@/store/useATSStore';
import type { AssetCategory } from '@/types/ats';

const inFlightByCategory = new Set<AssetCategory>();

/**
 * Fetches lightweight batch live quotes for every symbol currently loaded in
 * `screenerResults[category]` (1–2s for 2,600+ stocks; ~50ms for 100 crypto),
 * then re-scores S/R Closeness + Didi Earliness + RiskToDidi in-memory and
 * re-ranks the screener & sidebar live.
 */
export async function refreshLiveQuotesForCategory(
  category: AssetCategory
): Promise<boolean> {
  if (inFlightByCategory.has(category)) return false;

  const state = useATSStore.getState();
  const rows = state.screenerResults[category];
  if (!rows || rows.length === 0) return false;

  const symbols = rows.map((r) => r.symbol);
  inFlightByCategory.add(category);
  state.setLiveQuotesLoading(category, true);

  try {
    const res = await fetch('/api/quotes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ category, symbols }),
    });
    if (!res.ok) return false;

    const json = (await res.json()) as {
      quotedAt?: string;
      quotes?: Record<string, [number, number]>;
    };
    if (!json?.quotes || Object.keys(json.quotes).length === 0) {
      return false;
    }

    useATSStore
      .getState()
      .applyLiveQuotes(
        category,
        json.quotes,
        json.quotedAt || new Date().toISOString()
      );
    return true;
  } catch {
    return false;
  } finally {
    inFlightByCategory.delete(category);
    useATSStore.getState().setLiveQuotesLoading(category, false);
  }
}
