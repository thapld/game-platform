export interface PortalAccount {
  id: string;
  username: string;
  name: string;
  email: string;
  role: 'player' | 'studio' | 'qa' | 'admin';
  xp: number;
  level: number;
}

export async function readPortalAccount(signal?: AbortSignal): Promise<PortalAccount | null> {
  const response = await fetch('/api/player-auth/session', { cache: 'no-store', signal });
  if (!response.ok) throw new Error('Could not read the session');
  const { user } = await response.json() as { user: PortalAccount | null };
  return user;
}

export function signalAuthChange() {
  window.dispatchEvent(new Event('gp-auth-refresh'));
  if (typeof BroadcastChannel !== 'undefined') {
    const channel = new BroadcastChannel('gp-auth');
    channel.postMessage('refresh');
    channel.close();
  }
}

export async function postAuth(path: string, body: Record<string, unknown>) {
  const response = await fetch(`/api/auth/${path}`, {
    method: 'POST',
    cache: 'no-store',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, code: result.code as string | undefined, data: result };
}
