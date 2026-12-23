import { NextRequest, NextResponse } from 'next/server';
import { runScheduledReport, runTradeMonitor } from '@/lib/telegram/monitor';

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

async function handle(request: NextRequest) {
  if (!isAuthorized(request)) {
    return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const monitor = await runTradeMonitor();
    // Also check if a time-based / interval-based / refresh report is due
    const report = await runScheduledReport({ force: false });

    return NextResponse.json(
      {
        ok: true,
        monitor,
        report,
      },
      { status: 200 }
    );
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : 'monitor_error',
      },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  return handle(request);
}

export async function GET(request: NextRequest) {
  return handle(request);
}
