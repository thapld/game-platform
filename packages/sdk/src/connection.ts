import { exactHttpOrigin, hostMessage, message, type MessageTarget, type WindowMessage } from '@gp/protocol';

export function acceptHandshake(event: WindowMessage, origin: string, parent: MessageTarget, id: string) {
  if (event.origin === 'null' || event.origin !== origin || event.source !== parent || event.ports.length !== 1) return undefined;
  const parsed = hostMessage.safeParse(event.data).data;
  if (parsed?.type === 'sdk.handshake' && parsed.id === id) return event.ports[0];
  return undefined;
}

export function connect(
  host: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>,
  parent: MessageTarget,
  portalOrigin: string,
  timeoutMs = 1_500,
): Promise<MessagePort | undefined> {
  const origin = exactHttpOrigin(portalOrigin);
  const ready = message('sdk.ready', {});
  return new Promise((resolve, reject) => {
    function cleanup() {
      clearTimeout(timeout);
      host.removeEventListener('message', listener);
    }
    function listener(raw: Event) {
      const port = acceptHandshake(raw as MessageEvent, origin, parent, ready.id);
      if (port) {
        cleanup();
        resolve(port);
      }
    }
    const timeout = setTimeout(() => {
      cleanup();
      resolve(undefined);
    }, timeoutMs);
    host.addEventListener('message', listener);
    try {
      parent.postMessage(ready, origin);
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}
