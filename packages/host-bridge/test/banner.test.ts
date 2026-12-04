import { expect, test, vi } from 'vitest';
import { gameMessage, message } from '@gp/protocol';
import { createAdController, createBannerController, createHostBridge, type BannerRenderer } from '../src/index.js';

function mockRenderer() {
  const visible = { value: true };
  const rendered = new Map<string, { id: string; width: number; height: number; x?: number; y?: number }>();
  const renderer: BannerRenderer = {
    render(banner) { rendered.set(banner.id, banner); },
    remove(id) { rendered.delete(id); },
    clear() { rendered.clear(); },
    setVisible(next) { visible.value = next; },
  };
  return { renderer, rendered, visible };
}

test('banner controller enforces standard sizes and only renders when gameplay is stopped', () => {
  const { renderer, rendered, visible } = mockRenderer();
  const controller = createBannerController({ renderer });

  // Rejects non-standard sizes
  expect(controller.request({ id: 'bad', width: 400, height: 300 })).toEqual({ shown: false, reason: 'invalidSize' });
  expect(rendered.size).toBe(0);

  // Accepts standard sizes before gameplayStart
  expect(controller.request({ id: 'b1', width: 300, height: 250, x: 10, y: 20 })).toEqual({ shown: true });
  expect(rendered.has('b1')).toBe(true);
  expect(visible.value).toBe(true);

  // gameplayStart hides existing banners and rejects new banner requests
  controller.setGameState('gameplayStart');
  expect(controller.isGameplayActive()).toBe(true);
  expect(visible.value).toBe(false);
  expect(controller.request({ id: 'b2', width: 728, height: 90 })).toEqual({ shown: false, reason: 'gameplayActive' });
  expect(rendered.has('b2')).toBe(false);

  // gameplayStop restores visibility and allows new requests
  controller.setGameState('gameplayStop');
  expect(controller.isGameplayActive()).toBe(false);
  expect(visible.value).toBe(true);
  expect(controller.request({ id: 'b2', width: 320, height: 50 })).toEqual({ shown: true });
  expect(controller.request({ id: 'b3', width: 300, height: 600 })).toEqual({ shown: true });

  // Clear single and clearAll
  controller.clear('b1');
  expect(rendered.has('b1')).toBe(false);
  expect(rendered.has('b2')).toBe(true);
  controller.clearAll();
  expect(rendered.size).toBe(0);
  expect(controller.getBanners()).toEqual([]);
});

test('host bridge integrates banner lifecycle with gameplayStart/gameplayStop and clears on close', async () => {
  const host = new EventTarget();
  const { renderer, rendered, visible } = mockRenderer();
  const banner = createBannerController({ renderer });
  let port!: MessagePort;
  const frame = {
    postMessage: vi.fn((_data: unknown, _origin: string, transfer?: Transferable[]) => {
      port = transfer?.[0] as MessagePort;
    }),
  };

  const bridge = createHostBridge({
    host,
    frame: () => frame,
    gameOrigin: 'https://game.example',
    ads: createAdController({ provider: { show: async () => undefined } }),
    systemInfo: { countryCode: 'US', locale: 'en', device: 'desktop', applicationType: 'browser' },
    banner,
  });

  const rpc = async <T extends { type: string; payload: unknown }>(outbound: ReturnType<typeof message>) => new Promise<T>((resolve) => {
    const handler = ({ data }: MessageEvent) => {
      if (data?.id === outbound.id) {
        port.removeEventListener('message', handler);
        resolve(data as T);
      }
    };
    port.addEventListener('message', handler);
    port.postMessage(outbound);
  });

  try {
    const ready = message('sdk.ready', {});
    expect(gameMessage.parse(ready)).toBeTruthy();
    host.dispatchEvent(Object.assign(new Event('message'), {
      origin: 'https://game.example', source: frame, data: ready, ports: [],
    }));
    port.start();

    await rpc(message('sdk.init', {}));

    // Request banner while stopped -> shown
    const res1 = await rpc<{ type: string; payload: { shown: boolean } }>(
      message('banner.request', { id: 'slot-1', width: 300, height: 250 }),
    );
    expect(res1.payload).toEqual({ shown: true });
    expect(rendered.has('slot-1')).toBe(true);

    // Transition to gameplayStart -> hides banner and rejects new requests
    await rpc(message('game.event', { event: 'gameplayStart' }));
    expect(visible.value).toBe(false);
    const res2 = await rpc<{ type: string; payload: { shown: boolean; reason?: string } }>(
      message('banner.request', { id: 'slot-2', width: 728, height: 90 }),
    );
    expect(res2.payload).toEqual({ shown: false, reason: 'gameplayActive' });

    // Transition to gameplayStop -> allows new banner and clear
    await rpc(message('game.event', { event: 'gameplayStop' }));
    expect(visible.value).toBe(true);
    await rpc(message('banner.clear', { id: 'slot-1' }));
    expect(rendered.size).toBe(0);

    await rpc(message('banner.request', { id: 'slot-3', width: 320, height: 50 }));
    expect(rendered.has('slot-3')).toBe(true);
  } finally {
    bridge.close();
    port?.close();
    expect(rendered.size).toBe(0);
  }
});
