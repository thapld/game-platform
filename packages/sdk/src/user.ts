import { message, type AccountLinkResponse, type GameUser } from '@gp/protocol';
import type { createRpc } from './rpc.js';

const simulatedUser = { id: 'local-player', username: 'local-player' };

export function createUserModule({ url, assertEnabled, connection }: {
  url: URL; assertEnabled: () => void; connection: () => ReturnType<typeof createRpc> | undefined;
}) {
  let available = false;
  let current: GameUser | null = null;
  const listeners = new Set<(user: GameUser | null) => void>();

  function update(user: GameUser | null) {
    if (current?.id === user?.id && current?.username === user?.username) return;
    current = user;
    for (const listener of listeners) listener(user ? { ...user } : null);
  }

  return {
    update,
    setAvailable(value: boolean) { available = value; },
    useLocal() {
      available = url.searchParams.get('user_account_available') !== 'false';
      if (available && url.searchParams.get('user_signed_in') === 'true') current = simulatedUser;
    },
    api: {
      get isUserAccountAvailable() {
        assertEnabled();
        return available;
      },
      async getUser() {
        assertEnabled();
        if (!available) return null;
        const rpc = connection();
        const user = rpc ? (await rpc.request(message('user.get', {}), 'user.current')).user : current;
        return user ? { ...user } : null;
      },
      async showAuthPrompt() {
        assertEnabled();
        if (!available) return false;
        const rpc = connection();
        if (rpc) return (await rpc.request(message('user.prompt', {}), 'user.prompted')).opened;
        if (url.searchParams.get('show_auth_prompt_response') === 'user_cancelled') return false;
        update(simulatedUser);
        return true;
      },
      async getUserToken() {
        assertEnabled();
        if (!available) return null;
        const rpc = connection();
        if (rpc) return (await rpc.request(message('user.token', {}), 'user.issued')).token;
        if (!current || url.searchParams.get('token_response') === 'expired_token') return null;
        return 'local-user-token';
      },
      async showAccountLinkPrompt(): Promise<{ response: AccountLinkResponse }> {
        assertEnabled();
        if (!available) return { response: 'no' };
        const rpc = connection();
        if (rpc) return { response: (await rpc.request(message('user.linkPrompt', {}), 'user.linkResult')).response };
        return { response: current && url.searchParams.get('link_account_response') !== 'no' ? 'yes' : 'no' };
      },
      addAuthListener(listener: (user: GameUser | null) => void) {
        assertEnabled();
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      removeAuthListener(listener: (user: GameUser | null) => void) {
        assertEnabled();
        listeners.delete(listener);
      },
    },
  };
}
