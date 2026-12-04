export const adProviders = ['mock', 'house', 'h5', 'disabled'] as const;
export type AdProvider = (typeof adProviders)[number];

type Env = Readonly<Record<string, string | undefined>>;

/**
 * Reads CATALOG_AD_PROVIDER. Development falls back to mock ads; production must declare the
 * provider explicitly (D18) so a missing variable never silently disables ads.
 */
export function catalogAdProvider(env: Env = process.env): AdProvider {
  const configured = env.CATALOG_AD_PROVIDER;
  if (configured === undefined || configured === '') {
    if (env.NODE_ENV === 'production') {
      throw new Error(`CATALOG_AD_PROVIDER must be set in production (one of: ${adProviders.join(', ')})`);
    }
    return env.NODE_ENV === 'development' ? 'mock' : 'disabled';
  }
  if (!(adProviders as readonly string[]).includes(configured)) {
    throw new Error(`Invalid CATALOG_AD_PROVIDER "${configured}" (expected one of: ${adProviders.join(', ')})`);
  }
  return configured as AdProvider;
}
