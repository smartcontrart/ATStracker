import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  AdminEntry,
  BotConfig,
  PendingSession,
  PersistedBotState,
  TrackedTrade,
} from './types.ts';

const REDIS_KEY = 'smartberg:tg:state:v1';
const LOCAL_STORE_PATH = path.join(process.cwd(), '.telegram-bot-store.json');
const SESSION_TTL_MS = 20 * 60 * 1000; // 20 minutes

function getRedisCredentials(): { url: string; token: string } | null {
  const url = (
    process.env.UPSTASH_REDIS_REST_URL ||
    process.env.KV_REST_API_URL ||
    ''
  ).trim();
  const token = (
    process.env.UPSTASH_REDIS_REST_TOKEN ||
    process.env.KV_REST_API_TOKEN ||
    ''
  ).trim();

  if (url && token) {
    return { url: url.replace(/\/+$/, ''), token };
  }
  return null;
}

export function getOwnerUserIds(): number[] {
  const raw = (process.env.TELEGRAM_OWNER_USER_ID || '').trim();
  if (!raw) return [];
  return raw
    .split(',')
    .map((part) => Number(part.trim()))
    .filter((id) => Number.isSafeInteger(id) && id > 0);
}

export function getEnvGroupChatId(): number | null {
  const raw = (process.env.TELEGRAM_GROUP_CHAT_ID || '').trim();
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export function getEnvTopicId(): number | null {
  const raw = (process.env.TELEGRAM_TOPIC_ID || '').trim();
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export function createDefaultState(): PersistedBotState {
  return {
    config: {
      chatId: getEnvGroupChatId(),
      topicId: getEnvTopicId(),
      reportEnabled: true,
      reportLimit: 50,
      reportSchedule: 'refresh',
      lastReportedScannedAt: null,
      lastReportSentAt: null,
      monitorIntervalMin: 5,
      admins: [],
    },
    nextTradeId: 1,
    trades: [],
    sessions: {},
  };
}

function normalizeState(raw: Partial<PersistedBotState> | null): PersistedBotState {
  const defaults = createDefaultState();
  if (!raw || typeof raw !== 'object') return defaults;

  const cfg = raw.config ?? defaults.config;
  const normalizedConfig: BotConfig = {
    chatId: cfg.chatId ?? defaults.config.chatId,
    topicId: cfg.topicId ?? defaults.config.topicId,
    reportEnabled:
      typeof cfg.reportEnabled === 'boolean' ? cfg.reportEnabled : true,
    reportLimit:
      typeof cfg.reportLimit === 'number' && cfg.reportLimit >= 5
        ? Math.min(100, Math.round(cfg.reportLimit))
        : 50,
    reportSchedule:
      typeof cfg.reportSchedule === 'string' && cfg.reportSchedule.trim()
        ? cfg.reportSchedule.trim()
        : 'refresh',
    lastReportedScannedAt: cfg.lastReportedScannedAt ?? null,
    lastReportSentAt: cfg.lastReportSentAt ?? null,
    monitorIntervalMin:
      typeof cfg.monitorIntervalMin === 'number' && cfg.monitorIntervalMin >= 1
        ? Math.round(cfg.monitorIntervalMin)
        : 5,
    admins: Array.isArray(cfg.admins) ? cfg.admins : [],
  };

  const now = Date.now();
  const prunedSessions: Record<string, PendingSession> = {};
  if (raw.sessions && typeof raw.sessions === 'object') {
    for (const [k, s] of Object.entries(raw.sessions)) {
      if (!s || typeof s !== 'object') continue;
      const age = now - new Date(s.updatedAt || 0).getTime();
      if (Number.isFinite(age) && age <= SESSION_TTL_MS) {
        prunedSessions[k] = s;
      }
    }
  }

  return {
    config: normalizedConfig,
    nextTradeId:
      typeof raw.nextTradeId === 'number' && raw.nextTradeId >= 1
        ? Math.floor(raw.nextTradeId)
        : 1,
    trades: Array.isArray(raw.trades) ? raw.trades : [],
    sessions: prunedSessions,
  };
}

export async function loadBotState(): Promise<PersistedBotState> {
  const redis = getRedisCredentials();
  if (redis) {
    const res = await fetch(`${redis.url}/get/${encodeURIComponent(REDIS_KEY)}`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${redis.token}`,
      },
      cache: 'no-store',
    });
    if (!res.ok) {
      throw new Error(`Upstash Redis GET failed (HTTP ${res.status})`);
    }
    const json = (await res.json()) as { result?: string | null };
    if (!json.result) {
      return createDefaultState();
    }
    try {
      const parsed = JSON.parse(json.result) as Partial<PersistedBotState>;
      return normalizeState(parsed);
    } catch {
      return createDefaultState();
    }
  }

  // Local file fallback (for local development & tests)
  try {
    const raw = await fs.readFile(LOCAL_STORE_PATH, 'utf8');
    return normalizeState(JSON.parse(raw) as Partial<PersistedBotState>);
  } catch {
    return createDefaultState();
  }
}

export async function saveBotState(state: PersistedBotState): Promise<void> {
  const serialized = JSON.stringify(state);
  const redis = getRedisCredentials();
  if (redis) {
    const res = await fetch(redis.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${redis.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(['SET', REDIS_KEY, serialized]),
      cache: 'no-store',
    });
    if (!res.ok) {
      throw new Error(`Upstash Redis SET failed (HTTP ${res.status})`);
    }
    return;
  }

  // Local file fallback
  await fs.writeFile(LOCAL_STORE_PATH, JSON.stringify(state, null, 2), 'utf8');
}

export function getStorageBackendName(): 'upstash-redis' | 'local-file' {
  return getRedisCredentials() ? 'upstash-redis' : 'local-file';
}

export function isOwner(userId: number): boolean {
  return getOwnerUserIds().includes(userId);
}

export function isAdmin(state: PersistedBotState, userId: number): boolean {
  if (isOwner(userId)) return true;
  return state.config.admins.some((a) => a.userId === userId);
}

export function addAdminEntry(
  state: PersistedBotState,
  entry: AdminEntry
): { added: boolean; state: PersistedBotState } {
  if (isOwner(entry.userId)) {
    return { added: false, state };
  }
  const existingIdx = state.config.admins.findIndex(
    (a) => a.userId === entry.userId
  );
  if (existingIdx >= 0) {
    state.config.admins[existingIdx] = {
      ...state.config.admins[existingIdx],
      username: entry.username ?? state.config.admins[existingIdx].username,
      firstName: entry.firstName ?? state.config.admins[existingIdx].firstName,
    };
    return { added: false, state };
  }
  state.config.admins.push(entry);
  return { added: true, state };
}

export function removeAdminEntry(
  state: PersistedBotState,
  target: { userId?: number; username?: string }
): { removed: AdminEntry | null; protectedOwner: boolean } {
  if (target.userId && isOwner(target.userId)) {
    return { removed: null, protectedOwner: true };
  }
  const cleanUser = target.username?.replace(/^@/, '').toLowerCase();
  const idx = state.config.admins.findIndex((a) => {
    if (target.userId && a.userId === target.userId) return true;
    if (cleanUser && a.username?.toLowerCase() === cleanUser) return true;
    return false;
  });
  if (idx < 0) return { removed: null, protectedOwner: false };
  const [removed] = state.config.admins.splice(idx, 1);
  return { removed, protectedOwner: false };
}

export function sessionKey(chatId: number, userId: number): string {
  return `${chatId}:${userId}`;
}

export function getSession(
  state: PersistedBotState,
  chatId: number,
  userId: number
): PendingSession | null {
  return state.sessions[sessionKey(chatId, userId)] ?? null;
}

export function setSession(
  state: PersistedBotState,
  session: PendingSession
): void {
  state.sessions[sessionKey(session.chatId, session.userId)] = {
    ...session,
    updatedAt: new Date().toISOString(),
  };
}

export function clearSession(
  state: PersistedBotState,
  chatId: number,
  userId: number
): void {
  delete state.sessions[sessionKey(chatId, userId)];
}

export function createTradeRecord(
  state: PersistedBotState,
  input: Omit<TrackedTrade, 'id'>
): TrackedTrade {
  const trade: TrackedTrade = {
    ...input,
    id: state.nextTradeId++,
  };
  state.trades.push(trade);
  return trade;
}

export function findTradeById(
  state: PersistedBotState,
  id: number
): TrackedTrade | null {
  return state.trades.find((t) => t.id === id) ?? null;
}
