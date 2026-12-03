import { NextResponse } from 'next/server';
import { createLogoutCookieHeader } from '@/lib/runtime/auth-session';

export const dynamic = 'force-dynamic';

export async function POST() {
  return NextResponse.json(
    { ok: true },
    {
      status: 200,
      headers: {
        'Set-Cookie': createLogoutCookieHeader(),
        'Cache-Control': 'private, no-store',
      },
    },
  );
}
