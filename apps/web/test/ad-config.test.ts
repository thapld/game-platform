import { expect, test } from 'vitest';
import { catalogAdProvider } from '../app/[locale]/(portal)/game/[slug]/ad-config';

test('production requires CATALOG_AD_PROVIDER to be declared', () => {
  expect(() => catalogAdProvider({ NODE_ENV: 'production' })).toThrow('CATALOG_AD_PROVIDER must be set in production');
  expect(() => catalogAdProvider({ NODE_ENV: 'production', CATALOG_AD_PROVIDER: '' })).toThrow('CATALOG_AD_PROVIDER must be set in production');
});

test.each(['mock', 'house', 'h5', 'disabled'] as const)('accepts %s in production', (provider) => {
  expect(catalogAdProvider({ NODE_ENV: 'production', CATALOG_AD_PROVIDER: provider })).toBe(provider);
});

test('development falls back to mock ads and other environments to none', () => {
  expect(catalogAdProvider({ NODE_ENV: 'development' })).toBe('mock');
  expect(catalogAdProvider({ NODE_ENV: 'test' })).toBe('disabled');
});

test('rejects unknown providers in every environment', () => {
  for (const NODE_ENV of ['production', 'development']) {
    expect(() => catalogAdProvider({ NODE_ENV, CATALOG_AD_PROVIDER: 'adsense' })).toThrow('Invalid CATALOG_AD_PROVIDER');
  }
});
