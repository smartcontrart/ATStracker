import type { InlineKeyboardMarkup } from './types.ts';

const TELEGRAM_API_BASE = 'https://api.telegram.org';
const MAX_MESSAGE_LEN = 3950;

function getBotToken(): string {
  const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  if (!token) {
    throw new Error('TELEGRAM_BOT_TOKEN is not configured');
  }
  return token;
}

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

async function callTelegramApi<T = unknown>(
  method: string,
  payload: Record<string, unknown>
): Promise<T> {
  const token = getBotToken();
  const res = await fetch(`${TELEGRAM_API_BASE}/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    cache: 'no-store',
  });

  const json = (await res.json()) as {
    ok?: boolean;
    result?: T;
    description?: string;
    error_code?: number;
  };

  if (!res.ok || !json.ok) {
    throw new Error(
      `Telegram API ${method} failed (${json.error_code ?? res.status}): ${
        json.description || 'Unknown error'
      }`
    );
  }
  return json.result as T;
}

function splitLongHtmlMessage(text: string): string[] {
  if (text.length <= MAX_MESSAGE_LEN) return [text];

  const lines = text.split('\n');
  const chunks: string[] = [];
  let current = '';

  for (const line of lines) {
    const candidate = current ? `${current}\n${line}` : line;
    if (candidate.length > MAX_MESSAGE_LEN) {
      if (current) chunks.push(current);
      current = line.slice(0, MAX_MESSAGE_LEN);
    } else {
      current = candidate;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}

export async function sendMessage(params: {
  chatId: number;
  text: string;
  topicId?: number | null;
  replyToMessageId?: number;
  replyMarkup?: InlineKeyboardMarkup;
  disableWebPagePreview?: boolean;
}): Promise<{ message_id: number }> {
  const chunks = splitLongHtmlMessage(params.text);
  let lastResult: { message_id: number } = { message_id: 0 };

  for (let i = 0; i < chunks.length; i++) {
    const isLast = i === chunks.length - 1;
    const body: Record<string, unknown> = {
      chat_id: params.chatId,
      text: chunks[i],
      parse_mode: 'HTML',
      disable_web_page_preview: params.disableWebPagePreview ?? true,
    };
    if (params.topicId && params.topicId > 0) {
      body.message_thread_id = params.topicId;
    }
    if (i === 0 && params.replyToMessageId) {
      body.reply_to_message_id = params.replyToMessageId;
    }
    if (isLast && params.replyMarkup) {
      body.reply_markup = params.replyMarkup;
    }
    lastResult = await callTelegramApi<{ message_id: number }>(
      'sendMessage',
      body
    );
  }

  return lastResult;
}

export async function editMessageText(params: {
  chatId: number;
  messageId: number;
  text: string;
  replyMarkup?: InlineKeyboardMarkup;
}): Promise<void> {
  const body: Record<string, unknown> = {
    chat_id: params.chatId,
    message_id: params.messageId,
    text: params.text.slice(0, MAX_MESSAGE_LEN),
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  };
  if (params.replyMarkup) {
    body.reply_markup = params.replyMarkup;
  }
  try {
    await callTelegramApi('editMessageText', body);
  } catch (err) {
    // Ignore "message is not modified" harmless Telegram error
    const msg = err instanceof Error ? err.message : '';
    if (!msg.includes('message is not modified')) {
      throw err;
    }
  }
}

export async function answerCallbackQuery(params: {
  callbackQueryId: string;
  text?: string;
  showAlert?: boolean;
}): Promise<void> {
  try {
    await callTelegramApi('answerCallbackQuery', {
      callback_query_id: params.callbackQueryId,
      text: params.text,
      show_alert: params.showAlert ?? false,
    });
  } catch {
    // Non-fatal if callback expired
  }
}

export async function setTelegramWebhook(params: {
  url: string;
  secretToken: string;
}): Promise<unknown> {
  return callTelegramApi('setWebhook', {
    url: params.url,
    secret_token: params.secretToken,
    allowed_updates: ['message', 'callback_query'],
    drop_pending_updates: false,
  });
}

export async function getTelegramWebhookInfo(): Promise<unknown> {
  return callTelegramApi('getWebhookInfo', {});
}

export async function setBotCommands(): Promise<unknown> {
  return callTelegramApi('setMyCommands', {
    commands: [
      { command: 'top', description: 'Top 50 Stocks by confidence score' },
      { command: 'crypto', description: 'Top 10 Crypto by confidence score' },
      { command: 'forex', description: 'Top 10 Forex by confidence score' },
      { command: 'rank', description: 'Lookup ticker AT.S score, Didi, M7, M20' },
      { command: 'log', description: 'Log a trade with Didi S/L, M7 & M20' },
      { command: 'mytrades', description: 'Manage your open trades' },
      { command: 'open', description: 'View all ongoing group trades' },
      { command: 'edit', description: 'Edit one of your open trades' },
      { command: 'close', description: 'Close one of your open trades' },
      { command: 'stats', description: 'Group & personal trade P&L stats' },
      { command: 'config', description: 'View bot report & alert settings' },
      { command: 'admins', description: 'List bot admins' },
      { command: 'whoami', description: 'Show your User ID & Group Chat ID' },
      { command: 'help', description: 'Show all commands' },
    ],
  });
}
