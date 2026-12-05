import { expect, test } from 'vitest';
import {
  DEFAULT_PLAYBACK_SETTINGS,
  SESSION_ERROR_PLAYBACK_SETTINGS,
  frameStageClass,
  frameViewportStyle,
  resolveFrameOrientation,
  resolveSessionPlaybackSettings,
} from '../app/[locale]/game-frame';

test('resolveSessionPlaybackSettings uses safe fallback on failure and defaults on legacy responses', () => {
  expect(resolveSessionPlaybackSettings(false)).toEqual(SESSION_ERROR_PLAYBACK_SETTINGS);
  expect(resolveSessionPlaybackSettings(false, { settings: { displayMode: 'portrait', prerollEnabled: true, rewardedEnabled: true } }))
    .toEqual(SESSION_ERROR_PLAYBACK_SETTINGS);
  expect(resolveSessionPlaybackSettings(true, {})).toEqual(DEFAULT_PLAYBACK_SETTINGS);
  expect(resolveSessionPlaybackSettings(true, {
    settings: { displayMode: 'adaptive', prerollEnabled: false, rewardedEnabled: false },
  })).toEqual({
    displayMode: 'adaptive',
    prerollEnabled: false,
    rewardedEnabled: false,
  });
});

test('resolveFrameOrientation handles landscape, portrait, and adaptive rotation', () => {
  const desktop = { width: 1280, height: 900 };
  const mobilePortrait = { width: 390, height: 844 };
  const mobileLandscape = { width: 844, height: 390 };

  expect(resolveFrameOrientation('landscape', mobilePortrait)).toBe('landscape');
  expect(resolveFrameOrientation('portrait', desktop)).toBe('portrait');
  expect(resolveFrameOrientation('adaptive', desktop)).toBe('landscape');
  expect(resolveFrameOrientation('adaptive', mobilePortrait)).toBe('portrait');
  expect(resolveFrameOrientation('adaptive', mobileLandscape)).toBe('landscape');
});

test('frameStageClass and frameViewportStyle preserve aspect ratio inline and in fullscreen', () => {
  expect(frameStageClass('landscape', false)).toContain('aspect-video');
  expect(frameStageClass('landscape', true)).toContain('max-lg:min-h-[25rem]');
  expect(frameStageClass('portrait', true)).toContain('h-[min(75dvh,42rem)]');

  expect(frameViewportStyle('landscape', false)).toBeUndefined();
  expect(frameViewportStyle('landscape', true)).toEqual({
    width: 'min(100cqw, calc(100cqh * 16 / 9))',
    height: 'min(100cqh, calc(100cqw * 9 / 16))',
  });
  expect(frameViewportStyle('portrait', false)).toEqual({
    width: 'min(100cqw, calc(100cqh * 9 / 16))',
    height: 'min(100cqh, calc(100cqw * 16 / 9))',
  });
});
