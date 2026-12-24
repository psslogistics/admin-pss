import { NextResponse } from 'next/server';

// Compatibility for an older cached login client. Shared sessions never
// automatically cross to a unique hostname or carry their cookies there.
export async function GET() {
  return NextResponse.json({ ok: true, redirect_to: null }, { headers: { 'Cache-Control': 'private, no-store' } });
}
