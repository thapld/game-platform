import { createSdk } from './index.js';

declare const PORTAL_ORIGIN: string;

let debug: HTMLDetailsElement | undefined;

function report(event: string) {
  if (!debug) {
    debug = document.createElement('details');
    Object.assign(debug.style, {
      position: 'fixed',
      inset: 'auto 0.5rem 0.5rem auto',
      maxHeight: '35vh',
      maxWidth: 'min(22rem, 85vw)',
      overflow: 'auto',
      zIndex: '10000',
      padding: '0.5rem 0.75rem',
      background: '#111412',
      color: '#e1e3e0',
      font: '12px/1.5 monospace',
    });
    const summary = document.createElement('summary');
    summary.textContent = 'GPSDK local events';
    debug.append(summary);
    (document.body ?? document.documentElement).append(debug);
  }
  const line = document.createElement('div');
  line.textContent = event;
  debug.append(line);
  if (debug.children.length > 21) debug.children[1].remove();
}

export const GPSDK = createSdk({
  url: new URL(window.location.href),
  locale: navigator.language,
  portalOrigin: PORTAL_ORIGIN,
  host: window,
  parent: window.parent === window ? undefined : window.parent,
  report,
});

declare global {
  interface Window {
    GPSDK: typeof GPSDK;
  }
}

window.GPSDK = GPSDK;
