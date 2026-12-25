import type { Role } from '@app/shared';
import type { AuthService } from '../auth/auth.service.js';
import type { Mail, Mailer } from '../auth/mailer.js';
import { runWithTenant } from '../tenancy/context.js';
import type { TenantServices } from '../tenant-services.js';
import type { Actor } from '../workspaces/actor.js';
import type { InvitationService } from '../workspaces/invitation.service.js';
import type { WorkspaceService } from '../workspaces/workspace.service.js';

/**
 * Local demo data. These accounts exist only to click around in development: the password is
 * public (it is in this file), so NEVER run the seed against a database real people use.
 */
export const DEMO_PASSWORD = 'demo-password-123';
export const DEMO_WORKSPACE_NAME = 'Demo';
export const DEMO_WORKSPACE_SLUG = 'demo';

export const DEMO_PEOPLE: ReadonlyArray<{ name: string; email: string; role: Role }> = [
  { name: 'Olivia Owner', email: 'demo-owner@example.com', role: 'owner' },
  { name: 'Adam Admin', email: 'demo-admin@example.com', role: 'admin' },
  { name: 'Maya Member', email: 'demo-member@example.com', role: 'member' },
  { name: 'Victor Viewer', email: 'demo-viewer@example.com', role: 'viewer' },
];

/** A mailer that keeps what it "sends", so the seed can read the links out of the emails. */
export function createCapturingMailer(): Mailer & { sent: Mail[] } {
  const sent: Mail[] = [];
  return {
    sent,
    send(mail) {
      sent.push(mail);
      return Promise.resolve();
    },
  };
}

export interface SeedDeps {
  auth: AuthService;
  workspaces: WorkspaceService;
  invitations: InvitationService;
  services: TenantServices;
  /** The mailer given to `auth` and `invitations`. */
  mailer: Mailer & { sent: Mail[] };
  now?: () => Date;
}

export interface SeedResult {
  workspaceId: string;
  slug: string;
  projects: number;
  tasks: number;
  comments: number;
  labels: number;
}

function tokenFrom(mailer: { sent: Mail[] }, to: string, subject: string): string {
  const mail = mailer.sent.findLast((m) => m.to === to && m.subject.includes(subject));
  const token = mail && /token=([\w-]+)/.exec(mail.text)?.[1];
  if (!token) throw new Error(`Seed could not find the "${subject}" email for ${to}`);
  return token;
}

/** A calendar day offset from today, as YYYY-MM-DD. */
function day(now: Date, offset: number): string {
  return new Date(now.getTime() + offset * 86_400_000).toISOString().slice(0, 10);
}

interface TaskSpec {
  title: string;
  description?: string;
  column: 'To do' | 'In progress' | 'Done' | 'Review';
  assignee?: 'admin' | 'member' | 'owner';
  priority?: 'none' | 'low' | 'medium' | 'high' | 'urgent';
  due?: number;
  labels?: string[];
  comments?: Array<{ by: 'owner' | 'admin' | 'member'; body: string }>;
}

const WEB_TASKS: TaskSpec[] = [
  {
    title: 'Design the landing page',
    column: 'Done',
    assignee: 'member',
    priority: 'medium',
    labels: ['Design'],
  },
  {
    title: 'Set up the CI pipeline',
    column: 'Done',
    assignee: 'admin',
    priority: 'high',
    labels: ['DevOps'],
  },
  {
    title: 'Fix the login redirect loop',
    description: 'After signing in, some users bounce between /login and /dashboard.',
    column: 'In progress',
    assignee: 'member',
    priority: 'urgent',
    due: 1,
    labels: ['Bug'],
    comments: [
      { by: 'admin', body: 'I can reproduce it with an expired refresh cookie.' },
      { by: 'member', body: 'Found it: the redirect runs before the session check finishes.' },
    ],
  },
  {
    title: 'Add dark mode',
    column: 'In progress',
    assignee: 'member',
    priority: 'low',
    labels: ['Feature', 'Design'],
  },
  {
    title: 'Review the onboarding copy',
    column: 'Review',
    assignee: 'owner',
    priority: 'medium',
    due: 3,
  },
  { title: 'Write the user guide', column: 'To do', priority: 'low', due: 14, labels: ['Docs'] },
  {
    title: 'Add keyboard shortcuts',
    column: 'To do',
    assignee: 'member',
    priority: 'low',
    labels: ['Feature'],
  },
  {
    title: 'Speed up the board on large projects',
    column: 'To do',
    assignee: 'admin',
    priority: 'high',
    labels: ['Feature'],
  },
  {
    title: 'Fix the overdue badge colour',
    column: 'To do',
    priority: 'medium',
    due: -2,
    labels: ['Bug', 'Design'],
  },
  { title: 'Plan the next sprint', column: 'To do', assignee: 'owner', priority: 'none', due: 7 },
  { title: 'Translate the app into Hindi', column: 'To do', priority: 'none', labels: ['Feature'] },
  {
    title: 'Audit third-party packages',
    column: 'To do',
    assignee: 'admin',
    priority: 'high',
    due: 10,
    labels: ['DevOps'],
  },
];

const API_TASKS: TaskSpec[] = [
  { title: 'Design the data model', column: 'Done', assignee: 'admin', priority: 'high' },
  {
    title: 'Build the sign-up endpoint',
    column: 'Done',
    assignee: 'member',
    priority: 'high',
    labels: ['Feature'],
  },
  {
    title: 'Add rate limiting to login',
    column: 'Done',
    assignee: 'admin',
    priority: 'medium',
    labels: ['DevOps'],
  },
  {
    title: 'Return 404 instead of 403 for other workspaces',
    column: 'Done',
    assignee: 'admin',
    priority: 'urgent',
    labels: ['Bug'],
    comments: [{ by: 'owner', body: 'Thanks, this keeps workspace names private.' }],
  },
  {
    title: 'Paginate the task list',
    column: 'In progress',
    assignee: 'member',
    priority: 'medium',
    due: 5,
    labels: ['Feature'],
  },
  {
    title: 'Document every endpoint',
    column: 'In progress',
    assignee: 'admin',
    priority: 'low',
    labels: ['Docs'],
  },
  { title: 'Send real emails', column: 'To do', priority: 'high', due: 21, labels: ['Feature'] },
  {
    title: 'Add a nightly clean-up job',
    column: 'To do',
    assignee: 'admin',
    priority: 'low',
    labels: ['DevOps'],
  },
  { title: 'Export a project to CSV', column: 'To do', assignee: 'member', priority: 'none' },
];

const LABELS = [
  { name: 'Bug', color: '#ef4444' },
  { name: 'Feature', color: '#3b82f6' },
  { name: 'Design', color: '#a855f7' },
  { name: 'Docs', color: '#10b981' },
  { name: 'DevOps', color: '#f59e0b' },
];

/**
 * Fills an empty database with a demo workspace: four people (one per role), five labels, two
 * projects (one archived), a couple of dozen tasks and some comments. Everything goes through
 * the same services the API uses, so the data obeys the same rules as data made in the app.
 */
export async function seedDemoWorkspace(deps: SeedDeps): Promise<SeedResult> {
  const { auth, workspaces, invitations, services, mailer } = deps;
  const now = (deps.now ?? (() => new Date()))();

  // 1. People: sign up and verify, like a real person following the email link
  const ids = new Map<Role, string>();
  for (const person of DEMO_PEOPLE) {
    const session = await auth.signup(
      { name: person.name, email: person.email, password: DEMO_PASSWORD },
      {},
    );
    await auth.verifyEmail(tokenFrom(mailer, person.email, 'Verify'));
    ids.set(person.role, session.user.id);
  }
  const id = (role: Role) => {
    const found = ids.get(role);
    if (!found) throw new Error(`No demo user with role ${role}`);
    return found;
  };

  // 2. The workspace, and the others joining through invitations
  const created = await workspaces.create(id('owner'), DEMO_WORKSPACE_NAME);
  const workspace = created.workspace;
  const actor = (role: Role): Actor => ({
    userId: id(role),
    role,
    workspace: { id: workspace.id, name: workspace.name },
  });
  const as = <T>(role: Role, fn: () => T): T =>
    runWithTenant({ tenantId: workspace.id, userId: id(role), role }, fn);

  for (const person of DEMO_PEOPLE.filter((p) => p.role !== 'owner')) {
    await as('owner', () =>
      invitations.invite(actor('owner'), {
        email: person.email,
        role: person.role as Exclude<Role, 'owner'>,
      }),
    );
    await invitations.accept(id(person.role), tokenFrom(mailer, person.email, 'invited you'));
  }

  // 3. Labels
  const labelIds = new Map<string, string>();
  for (const label of LABELS) {
    const made = await as('owner', () => services.labels.create(actor('owner'), label));
    labelIds.set(label.name, made.id);
  }

  // 4. Projects, tasks and comments
  let tasks = 0;
  let comments = 0;

  async function fillProject(
    name: string,
    key: string,
    description: string,
    specs: TaskSpec[],
    extraColumn?: string,
  ): Promise<string> {
    const project = await as('owner', () =>
      services.projects.create(actor('owner'), { name, key, description }),
    );
    let columns = project.columns;
    if (extraColumn) {
      const updated = await as('owner', () =>
        services.projects.addColumn(actor('owner'), project.id, { name: extraColumn }),
      );
      columns = updated.columns;
    }
    for (const spec of specs) {
      const column = columns.find((c) => c.name === spec.column);
      if (!column) throw new Error(`Seed: no "${spec.column}" column in ${name}`);
      const task = await as('admin', () =>
        services.tasks.create(actor('admin'), project.id, {
          title: spec.title,
          description: spec.description ?? '',
          columnId: column.id,
          assigneeId: spec.assignee ? id(spec.assignee) : null,
          priority: spec.priority ?? 'none',
          dueDate: spec.due === undefined ? null : day(now, spec.due),
          labelIds: (spec.labels ?? []).map((l) => {
            const labelId = labelIds.get(l);
            if (!labelId) throw new Error(`Seed: unknown label ${l}`);
            return labelId;
          }),
        }),
      );
      tasks += 1;
      for (const comment of spec.comments ?? []) {
        await as(comment.by, () =>
          services.comments.create(actor(comment.by), project.id, task.id, comment.body),
        );
        comments += 1;
      }
    }
    return project.id;
  }

  await fillProject('Website', 'WEB', 'The public website and web app.', WEB_TASKS, 'Review');
  const apiId = await fillProject('API', 'API', 'The backend service.', API_TASKS);
  // An old, finished project: shows the archived list
  await as('owner', () => services.projects.archive(actor('owner'), apiId));

  const legacy = await as('owner', () =>
    services.projects.create(actor('owner'), {
      name: 'Old prototype',
      key: 'OLD',
      description: 'Kept for reference.',
    }),
  );
  await as('owner', () => services.projects.archive(actor('owner'), legacy.id));

  return {
    workspaceId: workspace.id,
    slug: workspace.slug,
    projects: 3,
    tasks,
    comments,
    labels: LABELS.length,
  };
}
