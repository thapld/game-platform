// Fail fast on deployment misconfiguration when the server starts, not on the first game page view.
// Next.js only logs errors thrown here and keeps serving, so a bad configuration exits the process.
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  const [{ gameOriginPatternFrom }, { catalogAdProvider }] = await Promise.all([
    import('@gp/hosting/origin'),
    import('./app/[locale]/(portal)/game/[slug]/ad-config'),
  ]);
  try {
    gameOriginPatternFrom(process.env);
    catalogAdProvider(process.env);
  } catch (error) {
    console.error(`Invalid portal configuration: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
