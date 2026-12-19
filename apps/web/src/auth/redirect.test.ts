import { describe, expect, it } from 'vitest';
import { safeInternalPath } from './redirect';

describe('safeInternalPath', () => {
  it.each([['/'], ['/w/acme'], ['/accept-invitation?token=abc'], ['/w/acme?tab=members#top']])(
    'keeps the in-app path %s',
    (path) => {
      expect(safeInternalPath(path)).toBe(path);
    },
  );

  it.each([
    ['https://evil.example'],
    ['http://evil.example/path'],
    ['//evil.example'],
    ['/\\evil.example'],
    ['javascript:alert(1)'],
    ['evil.example'],
    ['/ok\nSet-Cookie: x=1'],
    [''],
    [null],
    [undefined],
    [42],
  ])('replaces the unsafe target %j with the fallback', (candidate) => {
    expect(safeInternalPath(candidate)).toBe('/');
    expect(safeInternalPath(candidate, '/home')).toBe('/home');
  });
});
