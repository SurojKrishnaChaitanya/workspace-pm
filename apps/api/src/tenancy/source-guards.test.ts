import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * Some ways of breaking isolation are easiest to catch by reading the source: they skip the
 * tenant plugin, or take the workspace from the client. This test fails if production code
 * uses them. (ESLint separately blocks importing runAsSystem.)
 */

interface Rule {
  name: string;
  pattern: RegExp;
  why: string;
}

const RULES: Rule[] = [
  {
    name: 'raw collection access',
    pattern: /\.collection\s*[.([]|\bconnection\.db\b|\bgetClient\s*\(/,
    why: 'The raw driver skips the tenant plugin. Use the Mongoose model.',
  },
  {
    name: 'workspace taken from the client',
    pattern:
      /\breq\.(?:body|query|params|headers)\s*(?:\.\s*(?:tenant|workspace)\w*|\[\s*['"`](?:tenant|workspace|x-tenant|x-workspace)[\w-]*)/i,
    why: 'The workspace comes only from the URL slug plus the membership check (resolve-tenant).',
  },
  {
    name: 'system context',
    pattern: /\brunAsSystem\b/,
    why: 'runAsSystem skips isolation: only src/jobs and src/scripts may use it.',
  },
  {
    name: 'direct request context writes',
    pattern: /\bstorage\.(?:run|enterWith)\b/,
    why: 'Only resolve-tenant may set the workspace, through runWithTenant.',
  },
];

/** Files that are allowed to break the rules above: the tenancy code itself, tests and helpers. */
// db/mongo.ts opens the connection and pings it for the health check; it reads no tenant data
const EXEMPT = [/^tenancy[\\/]/, /^test[\\/]/, /\.test\.ts$/, /^db[\\/]mongo\.ts$/];
/** Where runAsSystem may be used on purpose. */
const SYSTEM_OK = [/^jobs[\\/]/, /^scripts[\\/]/];

export interface SourceFile {
  path: string; // relative to src
  text: string;
}

export function findViolations(files: SourceFile[]): string[] {
  const violations: string[] = [];
  for (const file of files) {
    if (EXEMPT.some((pattern) => pattern.test(file.path))) continue;

    // Drop comments so a sentence like "never use .collection" does not trip the check
    const code = file.text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    for (const rule of RULES) {
      if (rule.name === 'system context' && SYSTEM_OK.some((pattern) => pattern.test(file.path)))
        continue;
      if (rule.pattern.test(code)) violations.push(`${file.path}: ${rule.name}. ${rule.why}`);
    }
  }
  return violations;
}

function sourceFiles(dir: string, root: string): SourceFile[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path, root);
    if (!entry.name.endsWith('.ts') || entry.name.endsWith('.d.ts')) return [];
    return [{ path: relative(root, path).split(sep).join('/'), text: readFileSync(path, 'utf8') }];
  });
}

describe('source guards', () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const files = sourceFiles(root, root);

  it('finds the production source (so the check below cannot pass by reading nothing)', () => {
    const paths = files.map((f) => f.path);

    expect(paths).toEqual(
      expect.arrayContaining([
        'app.ts',
        'workspaces/workspace.service.ts',
        'tenancy/tenant-plugin.ts',
      ]),
    );
  });

  it('finds no way around workspace isolation in production code', () => {
    expect(findViolations(files)).toEqual([]);
  });
});

describe('source guard rules', () => {
  const check = (path: string, text: string) => findViolations([{ path, text }]);

  it.each([
    ['Model.collection.find({})', 'raw collection access'],
    ['await mongoose.connection.db.collection("x")', 'raw collection access'],
    ['const c = mongoose.connection.getClient();', 'raw collection access'],
    ['const id = req.body.tenantId;', 'workspace taken from the client'],
    ['const id = req.headers["x-tenant-id"];', 'workspace taken from the client'],
    ['const w = req.query.workspaceId;', 'workspace taken from the client'],
    ["const w = req.params['workspace'];", 'workspace taken from the client'],
    ['runAsSystem("x", () => 1)', 'system context'],
    ['storage.run(ctx, fn)', 'direct request context writes'],
  ])('catches %s', (text, rule) => {
    expect(check('projects/project.service.ts', text).join()).toContain(rule);
  });

  it.each([
    'const slug = req.params.invitationId;',
    'const { name } = req.body as CreateWorkspaceInput;',
    '// never use Model.collection here',
    '/* runAsSystem is for jobs */ const x = 1;',
    'const collectionName = "tasks";',
  ])('leaves harmless code alone: %s', (text) => {
    expect(check('projects/project.service.ts', text)).toEqual([]);
  });

  it('allows the tenancy code, tests, and jobs/scripts (for system use only)', () => {
    expect(check('tenancy/tenant-plugin.ts', 'Model.collection.find()')).toEqual([]);
    expect(check('workspaces/x.test.ts', 'Model.collection.find()')).toEqual([]);
    expect(check('jobs/cleanup.ts', 'runAsSystem("cleanup", fn)')).toEqual([]);
    expect(check('scripts/seed.ts', 'runAsSystem("seed", fn)')).toEqual([]);
    expect(check('jobs/cleanup.ts', 'Model.collection.find()')).not.toEqual([]);
  });
});
