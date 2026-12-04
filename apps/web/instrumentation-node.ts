import { gameOriginPatternFrom } from '@gp/hosting/origin';
import { catalogAdProvider } from './app/[locale]/(portal)/game/[slug]/ad-config';

// Node-only: Next.js only logs errors thrown from register() and keeps serving,
// so a bad configuration exits the process.
export function assertPortalConfiguration() {
  try {
    gameOriginPatternFrom(process.env);
    catalogAdProvider(process.env);
  } catch (error) {
    console.error(`Invalid portal configuration: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
