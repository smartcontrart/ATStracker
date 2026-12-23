import { NextRequest, NextResponse } from 'next/server';
import { runScheduledReport } from '@/lib/telegram/monitor';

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

  const { searchParams } = new URL(request.url);
  const force = searchParams.get('force') === '1';

  try {
    const result = await runScheduledReport({ force });
    return NextResponse.json({ ok: true, ...result }, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : 'report_error',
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
