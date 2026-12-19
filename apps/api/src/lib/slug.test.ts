import { describe, expect, it } from 'vitest';
import { randomSlugSuffix, slugify } from './slug.js';

describe('slugify', () => {
  it.each([
    ['Acme Inc', 'acme-inc'],
    ['  Acme   Inc.!  ', 'acme-inc'],
    ['Café Déjà Vu', 'cafe-deja-vu'],
    ['Q4 Planning 2026', 'q4-planning-2026'],
    ['R&D / Labs', 'r-d-labs'],
    ['UPPER lower', 'upper-lower'],
  ])('turns %j into %j', (name, expected) => {
    expect(slugify(name)).toBe(expected);
  });

  it('never exceeds 40 characters or ends with a dash', () => {
    const slug = slugify('a'.repeat(30) + ' ' + 'b'.repeat(30));

    expect(slug.length).toBeLessThanOrEqual(40);
    expect(slug.endsWith('-')).toBe(false);
  });

  it('only ever contains lowercase letters, digits and single dashes', () => {
    for (const name of ['--x--', 'a  b', '!!!', 'ünïcödé', '日本語', 'a_b_c']) {
      expect(slugify(name)).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    }
  });

  it('falls back to "workspace" when nothing usable is left', () => {
    expect(slugify('!!!')).toBe('workspace');
    expect(slugify('कंपनी')).toBe('workspace');
  });

  it('pads names that are too short', () => {
    expect(slugify('AB')).toBe('ab-workspace');
  });
});

describe('randomSlugSuffix', () => {
  it('is six hex characters and varies', () => {
    const a = randomSlugSuffix();

    expect(a).toMatch(/^[0-9a-f]{6}$/);
    expect(new Set(Array.from({ length: 20 }, randomSlugSuffix)).size).toBeGreaterThan(1);
  });
});
