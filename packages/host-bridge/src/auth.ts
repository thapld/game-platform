import { gameUser, message, type AccountLinkResponse, type GameMessage, type GameUser, type HostMessage } from '@gp/protocol';
import * as z from 'zod/mini';

type UserRequest = Extract<GameMessage, { type: 'user.get' | 'user.prompt' | 'user.token' | 'user.linkPrompt' }>;

export interface BridgeAuth {
  getUser: () => Promise<GameUser | null>;
  getUserToken: () => Promise<string | null>;
  showAuthPrompt: () => boolean;
  subscribe: (change: (user: GameUser | null) => void) => () => void;
  /** Shows the portal modal asking a signed-in player to link their studio account. */
  showAccountLinkPrompt?: () => Promise<AccountLinkResponse>;
}

async function respondToLinkPrompt(auth: BridgeAuth | undefined): Promise<AccountLinkResponse> {
  if (!auth?.showAccountLinkPrompt) return 'no';
  const user = await auth.getUser().catch(() => null);
  if (!user) return 'no';
  return auth.showAccountLinkPrompt().catch(() => 'no' as const);
}

export async function respondToAuth(request: UserRequest, auth: BridgeAuth | undefined): Promise<HostMessage> {
  switch (request.type) {
    case 'user.get': return message('user.current', { user: await auth?.getUser().catch(() => null) ?? null }, request.id);
    case 'user.prompt': return message('user.prompted', { opened: auth?.showAuthPrompt() ?? false }, request.id);
    case 'user.token': return message('user.issued', { token: await auth?.getUserToken().catch(() => null) ?? null }, request.id);
    case 'user.linkPrompt': return message('user.linkResult', { response: await respondToLinkPrompt(auth) }, request.id);
  }
}

const session = z.object({ user: z.nullable(z.object(gameUser.shape)) });
const token = z.object({ token: z.string().check(z.minLength(1), z.maxLength(4096)) });

export function createPortalAuth(
  gameId: string, open: () => boolean, showAccountLinkPrompt?: () => Promise<AccountLinkResponse>,
): BridgeAuth {
  async function getUser() {
    const response = await fetch('/api/player-auth/session', { cache: 'no-store', signal: AbortSignal.timeout(5_000) });
    if (!response.ok) throw new Error('Could not retrieve the portal session');
    return session.parse(await response.json()).user;
  }

  return {
    getUser,
    showAuthPrompt: open,
    showAccountLinkPrompt,
    async getUserToken() {
      const response = await fetch('/api/player-auth/game-token', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ gameId }),
        cache: 'no-store', signal: AbortSignal.timeout(5_000),
      });
      return response.ok ? token.parse(await response.json()).token : null;
    },
    subscribe(change) {
      const channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel('gp-auth');
      let request = 0;
      const refresh = () => {
        const sequence = ++request;
        void getUser().then((user) => { if (sequence === request) change(user); }).catch(() => undefined);
      };
      channel?.addEventListener('message', refresh);
      window.addEventListener('focus', refresh);
      return () => {
        request++;
        channel?.close();
        window.removeEventListener('focus', refresh);
      };
    },
  };
}
