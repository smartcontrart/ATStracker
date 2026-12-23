import { NextRequest, NextResponse } from 'next/server';
import { handleTelegramUpdate } from '@/lib/telegram/handlers';
import type { TelegramUpdate } from '@/lib/telegram/types';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

export async function POST(request: NextRequest) {
  const expectedSecret = (process.env.TELEGRAM_WEBHOOK_SECRET || '').trim();
  if (expectedSecret) {
    const provided = (
      request.headers.get('x-telegram-bot-api-secret-token') || ''
    ).trim();
    if (provided !== expectedSecret) {
      return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
    }
  }

  let update: TelegramUpdate;
  try {
    update = (await request.json()) as TelegramUpdate;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON' }, { status: 400 });
  }

  try {
    await handleTelegramUpdate(update);
  } catch (err) {
    console.error('[telegram/webhook] Error handling update:', err);
    // Always return 200 to Telegram so it does not endlessly retry a failing update
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : 'handler_error',
      },
      { status: 200 }
    );
  }

  return NextResponse.json({ ok: true }, { status: 200 });
}

export async function GET() {
  return NextResponse.json({
    ok: true,
    service: 'SmartBerg Telegram Webhook',
    configured: Boolean(process.env.TELEGRAM_BOT_TOKEN),
  });
}
