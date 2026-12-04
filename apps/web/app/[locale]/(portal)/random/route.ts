import { NextResponse, type NextRequest } from 'next/server';
import { localizedPath, randomGame } from '../catalog';

export async function GET(request: NextRequest, { params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  const game = await randomGame();
  const path = localizedPath(locale, game ? `/game/${encodeURIComponent(game.slug)}` : '/browse');
  return NextResponse.redirect(new URL(path, request.url), { headers: { 'Cache-Control': 'no-store' } });
}
