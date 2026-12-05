import type { GameDisplayMode, GamePlaybackSettings } from '@gp/db/catalog';
import type { CSSProperties } from 'react';

export type { GameDisplayMode, GamePlaybackSettings };
export type FrameOrientation = 'landscape' | 'portrait';

export const DEFAULT_PLAYBACK_SETTINGS: GamePlaybackSettings = {
  displayMode: 'landscape',
  prerollEnabled: true,
  rewardedEnabled: true,
};

export const SESSION_ERROR_PLAYBACK_SETTINGS: GamePlaybackSettings = {
  displayMode: 'landscape',
  prerollEnabled: false,
  rewardedEnabled: false,
};

const VALID_MODES = new Set<GameDisplayMode>(['landscape', 'portrait', 'adaptive']);

export function normalizePlaybackSettings(value: unknown): GamePlaybackSettings {
  if (!value || typeof value !== 'object') return DEFAULT_PLAYBACK_SETTINGS;
  const candidate = value as Record<string, unknown>;
  const displayMode = typeof candidate.displayMode === 'string' && VALID_MODES.has(candidate.displayMode as GameDisplayMode)
    ? (candidate.displayMode as GameDisplayMode)
    : DEFAULT_PLAYBACK_SETTINGS.displayMode;
  return {
    displayMode,
    prerollEnabled: typeof candidate.prerollEnabled === 'boolean' ? candidate.prerollEnabled : DEFAULT_PLAYBACK_SETTINGS.prerollEnabled,
    rewardedEnabled: typeof candidate.rewardedEnabled === 'boolean' ? candidate.rewardedEnabled : DEFAULT_PLAYBACK_SETTINGS.rewardedEnabled,
  };
}

export function resolveSessionPlaybackSettings(
  ok: boolean,
  payload?: { settings?: unknown } | null,
): GamePlaybackSettings {
  if (!ok) return SESSION_ERROR_PLAYBACK_SETTINGS;
  if (!payload || payload.settings === undefined) return DEFAULT_PLAYBACK_SETTINGS;
  return normalizePlaybackSettings(payload.settings);
}

export function resolveFrameOrientation(
  displayMode: GameDisplayMode,
  viewport: { width: number; height: number },
): FrameOrientation {
  if (displayMode === 'portrait') return 'portrait';
  if (displayMode === 'landscape') return 'landscape';
  return viewport.width <= 767 && viewport.height > viewport.width ? 'portrait' : 'landscape';
}

export function frameStageClass(orientation: FrameOrientation, mounted: boolean): string {
  if (orientation === 'portrait') {
    return 'relative flex h-[min(75dvh,42rem)] w-full items-center justify-center overflow-hidden bg-dark-surface [&:fullscreen]:h-dvh [&:fullscreen]:max-h-none';
  }
  return `relative flex aspect-video w-full items-center justify-center overflow-hidden bg-dark-surface ${mounted ? 'max-lg:min-h-[25rem]' : ''} [&:fullscreen]:aspect-auto [&:fullscreen]:h-dvh [&:fullscreen]:min-h-0`;
}

export function frameViewportStyle(
  orientation: FrameOrientation,
  isFullscreen: boolean,
): CSSProperties | undefined {
  if (orientation === 'portrait') {
    return {
      width: 'min(100cqw, calc(100cqh * 9 / 16))',
      height: 'min(100cqh, calc(100cqw * 16 / 9))',
    };
  }
  if (isFullscreen) {
    return {
      width: 'min(100cqw, calc(100cqh * 16 / 9))',
      height: 'min(100cqh, calc(100cqw * 9 / 16))',
    };
  }
  return undefined;
}
