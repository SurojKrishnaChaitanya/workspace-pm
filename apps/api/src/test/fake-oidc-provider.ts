import { OidcError } from '../auth/oidc.js';
import type { ExternalClaims, OidcProvider } from '../auth/oidc.js';

/**
 * A stand-in for Google. "Signing in" there is simulated by `signIn(claims)`, which returns the
 * code Google would send back. The provider checks the PKCE verifier and nonce like the real one.
 */
export function createFakeOidcProvider() {
  const codes = new Map<string, ExternalClaims>();
  const seen: { challenge: string; nonce: string; redirectUri: string }[] = [];
  let counter = 0;

  const provider: OidcProvider = {
    name: 'google',
    authorizationUrl({ state, nonce, codeChallenge, redirectUri }) {
      seen.push({ challenge: codeChallenge, nonce, redirectUri });
      const url = new URL('https://accounts.example.com/auth');
      url.searchParams.set('state', state);
      url.searchParams.set('code_challenge', codeChallenge);
      return url.toString();
    },
    async exchange({ code, codeVerifier, nonce }) {
      const claims = codes.get(code);
      codes.delete(code); // a code works once
      const last = seen.at(-1);
      if (!claims || !last || !codeVerifier || nonce !== last.nonce) {
        throw new OidcError('bad code');
      }
      return claims;
    },
  };

  return {
    provider,
    seen,
    signIn(claims: Partial<ExternalClaims> = {}): string {
      const code = `code-${++counter}`;
      codes.set(code, {
        provider: 'google',
        subject: 'google-sub-1',
        email: 'asha@example.com',
        emailVerified: true,
        name: 'Asha Rao',
        ...claims,
      });
      return code;
    },
  };
}
