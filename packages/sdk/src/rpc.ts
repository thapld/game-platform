import { ACCOUNT_LINK_TIMEOUT_MS, AD_COMPLETION_TIMEOUT_MS, REQUEST_TIMEOUT_MS, hostMessage, type GameMessage, type GameUser, type HostMessage, type Settings } from '@gp/protocol';

type Reply = Exclude<HostMessage, { type: 'sdk.handshake' | 'settings.changed' | 'ad.started' | 'auth.changed' }>;
type ReplyPayload = { [Message in Reply as Message['type']]: Message['payload'] };

export function createRpc(port: MessagePort, timeoutMs = REQUEST_TIMEOUT_MS, onSettings?: (value: Settings) => void, onAuth?: (user: GameUser | null) => void) {
  const pending = new Map<string, {
    receive: (reply: Reply) => void;
    started?: () => void;
    reject: (error: Error) => void;
  }>();

  port.onmessage = ({ data }) => {
    const reply = hostMessage.safeParse(data).data;
    if (!reply || reply.type === 'sdk.handshake') return;
    if (reply.type === 'settings.changed') {
      onSettings?.(reply.payload);
    } else if (reply.type === 'auth.changed') {
      onAuth?.(reply.payload.user);
    } else {
      const call = pending.get(reply.id);
      if (reply.type === 'ad.started') {
        const notify = call?.started;
        if (call) call.started = undefined;
        notify?.();
      } else {
        call?.receive(reply);
      }
    }
  };

  function request<T extends Reply['type']>(outbound: GameMessage, type: T, started?: () => void): Promise<ReplyPayload[T]> {
    return new Promise((resolve, reject) => {
      function cleanup() {
        clearTimeout(timer);
        pending.delete(outbound.id);
      }
      function expire() {
        cleanup();
        reject(new Error(`SDK request timed out: ${outbound.type}`));
      }
      // The account link prompt waits for the player to answer a portal modal.
      let timer = setTimeout(expire, outbound.type === 'user.linkPrompt' ? Math.max(timeoutMs, ACCOUNT_LINK_TIMEOUT_MS) : timeoutMs);

      pending.set(outbound.id, {
        started: outbound.type === 'ad.request' ? () => {
          // Ad start acknowledges the request. Allow the video time to finish.
          clearTimeout(timer);
          timer = setTimeout(expire, AD_COMPLETION_TIMEOUT_MS);
          started?.();
        } : undefined,
        receive(reply) {
          if (reply.type === 'ad.error' && outbound.type === 'ad.request') {
            cleanup();
            reject(new AdRequestError(reply.payload.code));
          } else if (reply.type === type) {
            cleanup();
            resolve(reply.payload as ReplyPayload[T]);
          }
        },
        reject(error) {
          cleanup();
          reject(error);
        },
      });
      try {
        port.postMessage(outbound);
      } catch (error) {
        cleanup();
        reject(error);
      }
    });
  }

  return {
    request,
    close() {
      port.close();
      for (const call of pending.values()) call.reject(new Error('SDK channel closed'));
    },
  };
}

export class AdRequestError extends Error {
  constructor(readonly code: Extract<HostMessage, { type: 'ad.error' }>['payload']['code']) {
    super(code);
  }
}
