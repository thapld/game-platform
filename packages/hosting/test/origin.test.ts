import { describe, expect, test } from 'vitest';
import {
  DEFAULT_GAME_ORIGIN_PATTERN, gameIdFromOrigin, gameOriginFor, gameOriginPatternFrom, isGameOrigin,
  parseGameOriginPattern, sdkUrlFrom,
} from '../src/origin.js';

const production = 'https://g-{gameId}.demotevi.space';
const local = 'http://g-{gameId}.games.localhost:8787';

describe('GAME_ORIGIN_PATTERN parsing', () => {
  test.each([
    [production, { protocol: 'https:', prefix: 'g-', suffix: '.demotevi.space', port: '' }],
    [local, { protocol: 'http:', prefix: 'g-', suffix: '.games.localhost', port: '8787' }],
    ['https://{gameId}.games.example', { protocol: 'https:', prefix: '', suffix: '.games.example', port: '' }],
    ['https://play-{gameId}-cdn.example.com:8443', { protocol: 'https:', prefix: 'play-', suffix: '-cdn.example.com', port: '8443' }],
  ])('accepts %s', (pattern, expected) => {
    expect(parseGameOriginPattern(pattern)).toEqual(expected);
  });

  test.each([
    ['missing placeholder', 'https://g-abc.demotevi.space'],
    ['placeholder twice', 'https://g-{gameId}.{gameId}.demotevi.space'],
    ['placeholder outside the first label', 'https://games.{gameId}.demotevi.space'],
    ['bare placeholder host', 'https://{gameId}'],
    ['unsupported scheme', 'ftp://g-{gameId}.demotevi.space'],
    ['websocket scheme', 'wss://g-{gameId}.demotevi.space'],
    ['uppercase scheme', 'HTTPS://g-{gameId}.demotevi.space'],
    ['uppercase host', 'https://G-{gameId}.Demotevi.space'],
    ['IDN host', 'https://g-{gameId}.démotevi.space'],
    ['punycode-looking homograph', 'https://g-{gameId}.demotevі.space'],
    ['path', 'https://g-{gameId}.demotevi.space/'],
    ['query', 'https://g-{gameId}.demotevi.space?x=1'],
    ['credentials', 'https://user@g-{gameId}.demotevi.space'],
    ['explicit default port', 'https://g-{gameId}.demotevi.space:443'],
    ['port out of range', 'http://g-{gameId}.games.localhost:65536'],
    ['port with leading zero', 'http://g-{gameId}.games.localhost:08787'],
    ['trailing dot', 'https://g-{gameId}.demotevi.space.'],
    ['empty label', 'https://g-{gameId}..demotevi.space'],
    ['label ending in hyphen', 'https://g-{gameId}.demotevi-.space'],
    ['prefix starting with hyphen', 'https://-g{gameId}.demotevi.space'],
    ['whitespace', ' https://g-{gameId}.demotevi.space'],
  ])('rejects %s', (_name, pattern) => {
    expect(() => parseGameOriginPattern(pattern)).toThrow(/GAME_ORIGIN_PATTERN/);
    expect(() => gameOriginFor(pattern, 'abc')).toThrow();
  });
});

describe('game origin building', () => {
  test('builds prefixed origins', () => {
    expect(gameOriginFor(production, 'abc')).toBe('https://g-abc.demotevi.space');
    expect(gameOriginFor(local, 'sample')).toBe('http://g-sample.games.localhost:8787');
    expect(gameOriginFor(production, 'qa-0f6c1d2e-6b1d-4d55-8f3e-3a9f6d6f1c2b'))
      .toBe('https://g-qa-0f6c1d2e-6b1d-4d55-8f3e-3a9f6d6f1c2b.demotevi.space');
  });

  test.each(['', '-abc', 'abc-', 'ABC', 'a.b', 'a_b', 'ab c', 'àbc', 'a'.repeat(64), 'abc/x', 'abc:1'])(
    'rejects game ID %j',
    (gameId) => {
      expect(() => gameOriginFor(production, gameId)).toThrow('Invalid game ID');
    },
  );

  test('rejects IDs that overflow the 63-character DNS label once prefixed', () => {
    expect(gameOriginFor('https://{gameId}.demotevi.space', 'a'.repeat(63))).toBe(`https://${'a'.repeat(63)}.demotevi.space`);
    expect(() => gameOriginFor(production, 'a'.repeat(62))).toThrow('Invalid game ID');
    expect(gameOriginFor(production, 'a'.repeat(61))).toBe(`https://g-${'a'.repeat(61)}.demotevi.space`);
  });
});

describe('game origin matching', () => {
  test.each([
    ['https://g-abc.demotevi.space', 'abc'],
    ['https://g-sample-2.demotevi.space', 'sample-2'],
    ['https://g-g-abc.demotevi.space', 'g-abc'],
  ])('matches %s', (origin, gameId) => {
    expect(gameIdFromOrigin(production, origin)).toBe(gameId);
    expect(gameIdFromOrigin(production, new URL(`${origin}/build/index.html`))).toBe(gameId);
    expect(isGameOrigin(production, origin)).toBe(true);
  });

  test.each([
    ['suffix extended by an attacker domain', 'https://g-abc.demotevi.space.evil.com'],
    ['missing prefix', 'https://abc.demotevi.space'],
    ['empty game ID', 'https://g-.demotevi.space'],
    ['wrong scheme', 'http://g-abc.demotevi.space'],
    ['websocket scheme', 'wss://g-abc.demotevi.space'],
    ['unexpected port', 'https://g-abc.demotevi.space:8443'],
    ['explicit default port string', 'https://g-abc.demotevi.space:443'],
    ['uppercase string', 'https://G-ABC.demotevi.space'],
    ['IDN game ID', 'https://g-àbc.demotevi.space'],
    ['punycode game label', 'https://xn--g-bc-7na.demotevi.space'],
    ['Cyrillic homograph prefix', 'https://g-аbc.demotevi.space'],
    ['nested subdomain', 'https://g-a.b.demotevi.space'],
    ['subdomain in front', 'https://x.g-abc.demotevi.space'],
    ['different parent domain', 'https://g-abc.demotevi.spaces'],
    ['lookalike parent domain', 'https://g-abcdemotevi.space'],
    ['underscore', 'https://g-a_b.demotevi.space'],
    ['trailing hyphen game ID', 'https://g-abc-.demotevi.space'],
    ['trailing dot', 'https://g-abc.demotevi.space.'],
    ['path on origin string', 'https://g-abc.demotevi.space/'],
    ['credentials', 'https://u:p@g-abc.demotevi.space'],
    ['opaque null origin', 'null'],
    ['not a URL', 'g-abc.demotevi.space'],
  ])('rejects %s (%s)', (_name, origin) => {
    expect(gameIdFromOrigin(production, origin)).toBeNull();
    expect(isGameOrigin(production, origin)).toBe(false);
  });

  test('rejects URL objects outside the pattern even after normalization', () => {
    expect(gameIdFromOrigin(production, new URL('https://g-abc.demotevi.space.evil.com/'))).toBeNull();
    expect(gameIdFromOrigin(production, new URL('https://g-аbc.demotevi.space/'))).toBeNull();
    expect(gameIdFromOrigin(production, new URL('https://g-abc.demotevi.space:8443/'))).toBeNull();
    // Hostnames are case-insensitive, so a normalized URL still names the same origin.
    expect(gameIdFromOrigin(production, new URL('https://G-ABC.DEMOTEVI.SPACE/'))).toBe('abc');
  });

  test('ports must match the pattern exactly', () => {
    expect(gameIdFromOrigin(local, 'http://g-abc.games.localhost:8787')).toBe('abc');
    expect(gameIdFromOrigin(local, 'http://g-abc.games.localhost:8788')).toBeNull();
    expect(gameIdFromOrigin(local, 'http://g-abc.games.localhost')).toBeNull();
    expect(gameIdFromOrigin(local, 'https://g-abc.games.localhost:8787')).toBeNull();
  });
});

describe('environment defaults', () => {
  test('uses one default pattern', () => {
    expect(DEFAULT_GAME_ORIGIN_PATTERN).toBe('http://g-{gameId}.games.localhost:8787');
    expect(gameOriginPatternFrom({})).toBe(DEFAULT_GAME_ORIGIN_PATTERN);
    expect(gameOriginPatternFrom({ GAME_ORIGIN_PATTERN: production })).toBe(production);
    expect(() => gameOriginPatternFrom({ GAME_ORIGIN_PATTERN: 'https://{gameId}' })).toThrow(/GAME_ORIGIN_PATTERN/);
  });

  test('serves the SDK from the portal in production and from the sample game origin in development', () => {
    expect(sdkUrlFrom({ NODE_ENV: 'production', PORTAL_ORIGIN: 'https://play.demover.site' }))
      .toBe('https://play.demover.site/sdk/v1.js');
    expect(sdkUrlFrom({ NODE_ENV: 'production' })).toBe('http://localhost:3000/sdk/v1.js');
    expect(sdkUrlFrom({ NODE_ENV: 'development' })).toBe('http://g-sample.games.localhost:8787/sdk.js');
    expect(sdkUrlFrom({ GAME_ORIGIN_PATTERN: production })).toBe('https://g-sample.demotevi.space/sdk.js');
    expect(sdkUrlFrom({ NODE_ENV: 'production', SDK_URL: 'https://cdn.example/sdk.js' })).toBe('https://cdn.example/sdk.js');
  });
});
