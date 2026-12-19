import { randomBytes } from 'node:crypto';

const MIN_LENGTH = 3;
const MAX_LENGTH = 40;

/**
 * Turns a name into a URL-safe address: "Acme Inc.!" becomes "acme-inc".
 * Accents are dropped ("Café" becomes "cafe"). Names with no Latin letters or digits
 * (for example only Devanagari) fall back to "workspace"; the caller adds a suffix on a clash.
 */
export function slugify(name: string): string {
  const base = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_LENGTH)
    .replace(/-+$/, '');

  if (base.length >= MIN_LENGTH) return base;
  return base === '' ? 'workspace' : `${base}-workspace`;
}

/** Six random characters to make a taken slug unique, e.g. "a1b2c3". */
export function randomSlugSuffix(): string {
  return randomBytes(3).toString('hex');
}
