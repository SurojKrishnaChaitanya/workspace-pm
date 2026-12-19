import { Router } from 'express';
import { describe, expect, it } from 'vitest';
import { listRoutes, withSampleParams } from './route-inventory.js';

describe('listRoutes', () => {
  it('finds routes, nested routers and every method', () => {
    const inner = Router();
    inner.get('/', (_req, res) => res.end());
    inner.post('/', (_req, res) => res.end());
    inner.delete('/:itemId', (_req, res) => res.end());
    const outer = Router();
    outer.use((_req, _res, next) => next()); // plain middleware is not a route
    outer.get('/', (_req, res) => res.end());
    outer.use('/items', inner);
    outer.use('/deeper', Router().use('/more', inner));

    expect(listRoutes(outer)).toEqual([
      { method: 'GET', path: '/' },
      { method: 'GET', path: '/items' },
      { method: 'POST', path: '/items' },
      { method: 'DELETE', path: '/items/:itemId' },
      { method: 'GET', path: '/deeper/more' },
      { method: 'POST', path: '/deeper/more' },
      { method: 'DELETE', path: '/deeper/more/:itemId' },
    ]);
  });

  it('fills in sample values for :params', () => {
    expect(withSampleParams('/items/:itemId/notes/:noteId')).toBe(
      '/items/sample-id/notes/sample-id',
    );
  });
});
