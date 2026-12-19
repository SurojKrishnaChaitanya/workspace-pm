import type { RequestHandler } from 'express';
import type { ZodType } from 'zod';
import { ValidationError } from '../lib/errors.js';

interface Schemas {
  body?: ZodType;
  query?: ZodType;
  params?: ZodType;
}

const PARTS = ['params', 'query', 'body'] as const;

/**
 * Validates req.params, req.query and req.body against Zod schemas.
 * On success the parsed (trimmed, coerced, defaulted) values replace the raw ones,
 * so handlers only ever see data that passed validation.
 *
 *   router.post('/projects', validate({ body: createProjectSchema }), handler);
 */
export function validate(schemas: Schemas): RequestHandler {
  return (req, _res, next) => {
    const problems: { in: string; path: string; message: string }[] = [];

    for (const part of PARTS) {
      const schema = schemas[part];
      if (!schema) continue;

      const result = schema.safeParse(req[part]);
      if (result.success) {
        // In Express 5, req.query and req.params are getters, so define the property instead
        Object.defineProperty(req, part, {
          value: result.data,
          writable: true,
          configurable: true,
          enumerable: true,
        });
      } else {
        for (const issue of result.error.issues) {
          problems.push({ in: part, path: issue.path.join('.'), message: issue.message });
        }
      }
    }

    next(problems.length > 0 ? new ValidationError(problems) : undefined);
  };
}
