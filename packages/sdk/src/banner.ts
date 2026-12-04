import { bannerRequest, message, type BannerRequest } from '@gp/protocol';
import type { createRpc } from './rpc.js';

export function createBannerModule({
  assertEnabled,
  connection,
  isGameplayActive,
  report,
}: {
  assertEnabled: () => void;
  connection: () => ReturnType<typeof createRpc> | undefined;
  isGameplayActive: () => boolean;
  report?: (event: string) => void;
}) {
  const localBanners = new Map<string, BannerRequest>();

  return {
    async requestBanner(options: BannerRequest): Promise<void> {
      assertEnabled();
      const parsed = bannerRequest.safeParse(options);
      if (!parsed.success) {
        throw new Error('Unsupported banner request: allowed sizes are 300x250, 728x90, 320x50, 300x600');
      }
      const spec = parsed.data;
      if (isGameplayActive()) {
        throw new Error('Banners can only be displayed when gameplay is stopped');
      }

      const rpc = connection();
      if (rpc) {
        const reply = await rpc.request(message('banner.request', spec), 'banner.result');
        if (!reply.shown) {
          if (reply.reason === 'gameplayActive') {
            throw new Error('Banners can only be displayed when gameplay is stopped');
          }
          if (reply.reason === 'invalidSize') {
            throw new Error('Unsupported banner size');
          }
          throw new Error('Banner could not be displayed');
        }
        return;
      }

      localBanners.set(spec.id, spec);
      report?.(`banner.request (${spec.id} ${spec.width}x${spec.height})`);
    },

    async clearBanner(id: string): Promise<void> {
      assertEnabled();
      if (typeof id !== 'string' || id.length === 0 || id.length > 64) {
        throw new Error('Invalid banner ID');
      }

      const rpc = connection();
      if (rpc) {
        await rpc.request(message('banner.clear', { id }), 'banner.cleared');
        return;
      }

      localBanners.delete(id);
      report?.(`banner.clear (${id})`);
    },

    async clearAllBanners(): Promise<void> {
      assertEnabled();
      const rpc = connection();
      if (rpc) {
        await rpc.request(message('banner.clearAll', {}), 'banner.cleared');
        return;
      }

      localBanners.clear();
      report?.('banner.clearAll');
    },
  };
}
