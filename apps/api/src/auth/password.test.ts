import { describe, expect, it } from 'vitest';
import { DEFAULT_SCRYPT_PARAMS, createPasswordHasher } from './password.js';

// Cheap settings keep the tests fast; the real defaults are checked once below
const hasher = createPasswordHasher({ N: 2 ** 10, r: 8, p: 1 });

describe('password hasher', () => {
  it('accepts the right password and rejects a wrong one', async () => {
    const stored = await hasher.hash('correct horse battery');

    expect(await hasher.verify('correct horse battery', stored)).toBe(true);
    expect(await hasher.verify('correct horse batterz', stored)).toBe(false);
    expect(await hasher.verify('', stored)).toBe(false);
  });

  it('never stores the password itself', async () => {
    const stored = await hasher.hash('correct horse battery');

    expect(stored).not.toContain('correct horse battery');
    expect(stored.startsWith('scrypt$')).toBe(true);
  });

  it('gives a different hash every time, thanks to a random salt', async () => {
    const first = await hasher.hash('same password');
    const second = await hasher.hash('same password');

    expect(first).not.toBe(second);
    expect(await hasher.verify('same password', first)).toBe(true);
    expect(await hasher.verify('same password', second)).toBe(true);
  });

  it('treats visually identical Unicode passwords as equal', async () => {
    const composed = 'caf\u00e9 au lait'; // é as one character
    const decomposed = 'cafe\u0301 au lait'; // e + combining accent

    expect(await hasher.verify(decomposed, await hasher.hash(composed))).toBe(true);
  });

  it('keeps old hashes working after the settings change', async () => {
    const stored = await hasher.hash('correct horse battery');
    const upgraded = createPasswordHasher({ N: 2 ** 11, r: 8, p: 2 });

    expect(await upgraded.verify('correct horse battery', stored)).toBe(true);
  });

  it('rejects malformed or tampered stored hashes instead of crashing', async () => {
    const stored = await hasher.hash('correct horse battery');
    const parts = stored.split('$');

    expect(await hasher.verify('x', '')).toBe(false);
    expect(await hasher.verify('x', 'not-a-hash')).toBe(false);
    expect(await hasher.verify('x', 'bcrypt$10$a$b$c$d')).toBe(false);
    // Absurd memory cost must be refused, not allocated
    expect(await hasher.verify('x', ['scrypt', 2 ** 30, 8, 1, parts[4], parts[5]].join('$'))).toBe(
      false,
    );
    expect(await hasher.verify('x', ['scrypt', 'abc', 8, 1, parts[4], parts[5]].join('$'))).toBe(
      false,
    );
  });

  it('uses the recommended settings by default', async () => {
    const stored = await createPasswordHasher().hash('correct horse battery');
    const { N, r, p } = DEFAULT_SCRYPT_PARAMS;

    expect(stored.startsWith(`scrypt$${N}$${r}$${p}$`)).toBe(true);
  });
});
