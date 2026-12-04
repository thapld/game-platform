import { notFound } from 'next/navigation';
import { DevPlayer } from './player';

export const dynamic = 'force-dynamic';

export default function DevPlayerPage() {
  if (process.env.NODE_ENV === 'production' && process.env.ENABLE_DEV_PLAYER !== 'true') notFound();

  const pattern = process.env.GAME_ORIGIN_PATTERN ?? 'http://{gameId}.games.localhost:8787';
  const game = new URL('/demo/', pattern.replace('{gameId}', 'sample'));
  return <DevPlayer gameUrl={game.href} />;
}
