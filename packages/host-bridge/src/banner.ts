import { bannerRequest, isAllowedBannerSize, type BannerRequest, type GameEvent } from '@gp/protocol';

export interface BannerRenderer {
  render(banner: BannerRequest): void;
  remove(id: string): void;
  clear(): void;
  setVisible(visible: boolean): void;
}

export type BannerRequestResult =
  | { shown: true }
  | { shown: false; reason: 'gameplayActive' | 'invalidSize' | 'unavailable' };

const noopRenderer: BannerRenderer = {
  render() {},
  remove() {},
  clear() {},
  setVisible() {},
};

export function createDomBannerRenderer(
  container: HTMLElement,
  { label = 'Advertisement', renderContent }: {
    label?: string;
    renderContent?: (slot: HTMLElement, banner: BannerRequest) => void;
  } = {},
): BannerRenderer {
  const slots = new Map<string, HTMLElement>();
  const doc = container.ownerDocument;

  function render(banner: BannerRequest) {
    let slot = slots.get(banner.id);
    if (!slot) {
      slot = doc.createElement('div');
      slot.dataset.gpBannerId = banner.id;
      slot.setAttribute('role', 'region');
      slot.setAttribute('aria-label', label);
      container.appendChild(slot);
      slots.set(banner.id, slot);
    }
    slot.style.width = `${banner.width}px`;
    slot.style.height = `${banner.height}px`;
    slot.style.position = banner.x !== undefined || banner.y !== undefined ? 'absolute' : 'relative';
    if (banner.x !== undefined) slot.style.left = `${banner.x}px`;
    if (banner.y !== undefined) slot.style.top = `${banner.y}px`;
    slot.dataset.bannerSize = `${banner.width}x${banner.height}`;
    if (renderContent) {
      renderContent(slot, banner);
    } else if (!slot.firstChild) {
      const tag = doc.createElement('span');
      tag.textContent = label;
      slot.appendChild(tag);
    }
  }

  function remove(id: string) {
    const slot = slots.get(id);
    if (!slot) return;
    slot.remove();
    slots.delete(id);
  }

  function clear() {
    for (const slot of slots.values()) {
      slot.remove();
    }
    slots.clear();
  }

  function setVisible(visible: boolean) {
    container.hidden = !visible;
    container.style.display = visible ? '' : 'none';
  }

  return { render, remove, clear, setVisible };
}

export function createBannerController({
  renderer,
  container,
  label,
  renderContent,
}: {
  renderer?: BannerRenderer;
  container?: HTMLElement;
  label?: string;
  renderContent?: (slot: HTMLElement, banner: BannerRequest) => void;
} = {}) {
  const activeRenderer = renderer ?? (container ? createDomBannerRenderer(container, { label, renderContent }) : noopRenderer);
  const banners = new Map<string, BannerRequest>();
  let gameplayActive = false;

  function setGameState(event: GameEvent | 'init') {
    if (event === 'gameplayStart') {
      gameplayActive = true;
      activeRenderer.setVisible(false);
    } else if (event === 'gameplayStop') {
      gameplayActive = false;
      activeRenderer.setVisible(true);
    }
  }

  function request(spec: BannerRequest): BannerRequestResult {
    const parsed = bannerRequest.safeParse(spec);
    if (!parsed.success || !isAllowedBannerSize(parsed.data.width, parsed.data.height)) {
      return { shown: false, reason: 'invalidSize' };
    }
    if (gameplayActive) {
      return { shown: false, reason: 'gameplayActive' };
    }
    banners.set(parsed.data.id, parsed.data);
    activeRenderer.render(parsed.data);
    activeRenderer.setVisible(true);
    return { shown: true };
  }

  function clear(id: string) {
    banners.delete(id);
    activeRenderer.remove(id);
  }

  function clearAll() {
    banners.clear();
    activeRenderer.clear();
  }

  return {
    setGameState,
    request,
    clear,
    clearAll,
    getBanners: () => Array.from(banners.values()),
    isGameplayActive: () => gameplayActive,
  };
}
