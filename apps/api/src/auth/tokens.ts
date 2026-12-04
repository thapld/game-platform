import { createPrivateKey, createPublicKey, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { calculateJwkThumbprint, SignJWT } from 'jose';

let developmentKey: KeyObject | undefined;

export function createGameTokens(issuer: string) {
  const configured = process.env.GAME_JWT_PRIVATE_KEY;
  if (!configured && process.env.NODE_ENV === 'production') {
    throw new Error('Set the shared RSA GAME_JWT_PRIVATE_KEY for production');
  }
  const privateKey = configured
    ? createPrivateKey(configured.replaceAll('\\n', '\n'))
    : (developmentKey ??= generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey);
  if (privateKey.asymmetricKeyType !== 'rsa' || (privateKey.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) {
    throw new Error('GAME_JWT_PRIVATE_KEY must be an RSA key with at least 2048 bits');
  }

  const publicKey = createPublicKey(privateKey).export({ format: 'jwk' });
  const kid = calculateJwkThumbprint(publicKey);

  return {
    async jwks() {
      return { keys: [{ ...publicKey, kid: await kid, alg: 'RS256', use: 'sig' }] };
    },
    async issue(userId: string, gameId: string) {
      const issuedAt = Math.floor(Date.now() / 1000);
      return new SignJWT({})
        .setProtectedHeader({ alg: 'RS256', kid: await kid, typ: 'gp-game+jwt' })
        .setIssuer(issuer)
        .setSubject(userId)
        .setAudience(gameId)
        .setIssuedAt(issuedAt)
        .setExpirationTime(issuedAt + 3600)
        .sign(privateKey);
    },
  };
}
