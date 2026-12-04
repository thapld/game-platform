import { gameOriginFor, gameOriginPatternFrom } from '@gp/hosting/origin';
import { notFound } from 'next/navigation';
import { DevPlayer } from './player';

export const dynamic = 'force-dynamic';

export default function DevPlayerPage() {
  if (process.env.NODE_ENV === 'production' && process.env.ENABLE_DEV_PLAYER !== 'true') notFound();

  const game = new URL('/demo/', gameOriginFor(gameOriginPatternFrom(process.env), 'sample'));
  return <DevPlayer gameUrl={game.href} />;
}
