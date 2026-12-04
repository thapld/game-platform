// Fail fast on deployment misconfiguration when the server starts, not on the first game page view.
// The check lives in a Node-only module so the Edge bundle never sees `process.exit`.
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { assertPortalConfiguration } = await import('./instrumentation-node');
    assertPortalConfiguration();
  }
}
