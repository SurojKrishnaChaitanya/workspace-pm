import type { Router } from 'express';

export interface RouteInfo {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** Path relative to the router, with :params left in, e.g. "/invitations/:invitationId" */
  path: string;
}

// The parts of Express's internals we read. Express 5 keeps its routing table in `router.stack`.
interface Layer {
  rawPath?: string;
  route?: { path: string; methods: Record<string, boolean> };
  handle?: { stack?: Layer[] };
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

/**
 * Lists every route (method + path) a router answers, including those in routers mounted
 * inside it with router.use('/prefix', subRouter). The isolation suite uses it so that a route
 * added in a later phase is covered automatically, with nobody having to remember to add it.
 */
export function listRoutes(router: Router): RouteInfo[] {
  const routes: RouteInfo[] = [];

  const walk = (stack: Layer[], prefix: string) => {
    for (const layer of stack) {
      if (layer.route) {
        for (const method of METHODS) {
          if (layer.route.methods[method]) {
            routes.push({
              method: method.toUpperCase() as RouteInfo['method'],
              path: joinPaths(prefix, layer.route.path),
            });
          }
        }
      } else if (layer.handle?.stack) {
        walk(layer.handle.stack, joinPaths(prefix, layer.rawPath ?? '/'));
      }
    }
  };

  walk((router as unknown as { stack: Layer[] }).stack, '');
  return routes;
}

function joinPaths(prefix: string, path: string): string {
  const joined = `${prefix}/${path}`.replace(/\/+/g, '/');
  return joined.length > 1 ? joined.replace(/\/$/, '') : joined;
}

/** Fills in :params with a harmless sample value so the path can be requested. */
export function withSampleParams(path: string): string {
  return path.replace(/:[A-Za-z]+/g, 'sample-id');
}
