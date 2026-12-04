import { expect, test, vi } from 'vitest';
import { createSdk } from '../src/index.js';

test('local signup simulates an auth change without issuing a real game token', async () => {
  const sdk = createSdk({ url: new URL('http://localhost'), locale: 'en', host: new EventTarget() });
  await sdk.init();
  const changed = vi.fn();
  sdk.user.addAuthListener(changed);
  expect(sdk.user.isUserAccountAvailable).toBe(true);
  expect(await sdk.user.getUser()).toBeNull();
  expect(await sdk.user.showAuthPrompt()).toBe(true);
  expect(changed).toHaveBeenCalledWith({ id: 'local-player', username: 'local-player' });
  expect(await sdk.user.getUserToken()).toBe('local-user-token');
});

test('disabled SDK cannot request a token', async () => {
  const sdk = createSdk({ url: new URL('https://game.example'), locale: 'en', host: new EventTarget() });
  await expect(sdk.user.getUserToken()).rejects.toThrow('disabled');
});
