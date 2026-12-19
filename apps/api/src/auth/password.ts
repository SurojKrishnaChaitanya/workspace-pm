import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { ScryptOptions } from 'node:crypto';

export interface ScryptParams {
  N: number; // CPU/memory cost, a power of two
  r: number; // block size
  p: number; // parallelism
}

// One of the combinations recommended by OWASP (about 32 MB of memory per hash)
export const DEFAULT_SCRYPT_PARAMS: ScryptParams = { N: 2 ** 15, r: 8, p: 3 };

const KEY_LENGTH = 64;
const SALT_LENGTH = 16;
// Refuse absurd settings read from a damaged hash instead of allocating gigabytes
const MAX_N = 2 ** 20;

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  verify(password: string, stored: string): Promise<boolean>;
}

function derive(password: string, salt: Buffer, params: ScryptParams): Promise<Buffer> {
  const options: ScryptOptions = {
    N: params.N,
    r: params.r,
    p: params.p,
    maxmem: 256 * params.N * params.r,
  };
  return new Promise((resolve, reject) => {
    // NFKC makes visually identical Unicode passwords hash the same way
    scrypt(password.normalize('NFKC'), salt, KEY_LENGTH, options, (err, key) => {
      if (err) reject(err);
      else resolve(key);
    });
  });
}

/**
 * Hashes passwords with scrypt, which ships with Node (no native add-on to install).
 * The stored string carries its own settings, so they can be raised later without
 * breaking existing accounts:  scrypt$N$r$p$salt$hash
 */
export function createPasswordHasher(params: ScryptParams = DEFAULT_SCRYPT_PARAMS): PasswordHasher {
  return {
    async hash(password) {
      const salt = randomBytes(SALT_LENGTH);
      const key = await derive(password, salt, params);
      return [
        'scrypt',
        params.N,
        params.r,
        params.p,
        salt.toString('base64url'),
        key.toString('base64url'),
      ].join('$');
    },

    async verify(password, stored) {
      const parts = stored.split('$');
      if (parts.length !== 6 || parts[0] !== 'scrypt') return false;

      const [, n, r, p, saltText, keyText] = parts;
      const stateParams = { N: Number(n), r: Number(r), p: Number(p) };
      if (
        !Number.isInteger(stateParams.N) ||
        !Number.isInteger(stateParams.r) ||
        !Number.isInteger(stateParams.p) ||
        stateParams.N < 2 ||
        stateParams.N > MAX_N ||
        stateParams.r < 1 ||
        stateParams.p < 1
      ) {
        return false;
      }

      try {
        const expected = Buffer.from(keyText ?? '', 'base64url');
        const actual = await derive(
          password,
          Buffer.from(saltText ?? '', 'base64url'),
          stateParams,
        );
        return expected.length === actual.length && timingSafeEqual(expected, actual);
      } catch {
        return false;
      }
    },
  };
}
