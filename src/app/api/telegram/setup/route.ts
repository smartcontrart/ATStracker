import { NextRequest, NextResponse } from 'next/server';
import {
  getTelegramWebhookInfo,
  setBotCommands,
  setTelegramWebhook,
} from '@/lib/telegram/api';
import { getStorageBackendName } from '@/lib/telegram/store';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

function isAuthorized(request: NextRequest): boolean {
  const expected = (process.env.TELEGRAM_CRON_SECRET || '').trim();
  if (!expected) return true;
  const authHeader = (request.headers.get('authorization') || '').trim();
  const bearer = authHeader.startsWith('Bearer ')
    ? authHeader.slice(7).trim()
    : '';
  const alt = (request.headers.get('x-cron-secret') || '').trim();
  return bearer === expected || alt === expected;
}

export async function GET(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const webhookInfo = await getTelegramWebhookInfo();
    return NextResponse.json({
      ok: true,
      storage: getStorageBackendName(),
      webhookInfo,
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : 'setup_status_error',
      },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
  }

  const secretToken = (process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
  const origin =
    (process.env.TELEGRAM_WEBHOOK_BASE_URL || '').trim().replace(/\/+$/, '') ||
    new URL(request.url).origin;
  const webhookUrl = `${origin}/api/telegram/webhook`;

  try {
    const webhookResult = await setTelegramWebhook({
      url: webhookUrl,
      secretToken,
    });
    const commandsResult = await setBotCommands();

    return NextResponse.json({
      ok: true,
      webhookUrl,
      storage: getStorageBackendName(),
      webhookResult,
      commandsResult,
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : 'setup_error',
      },
      { status: 500 }
    );
  }
}
