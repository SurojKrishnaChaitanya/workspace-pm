import { createApp } from '../app.js';
import { createAuthService } from '../auth/auth.service.js';
import type { Mail, Mailer } from '../auth/mailer.js';
import { createPasswordHasher } from '../auth/password.js';
import { silentLogger } from './helpers.js';
import { createMemoryAuthStore } from './memory-auth-store.js';
import { createWorkspaceService } from '../workspaces/workspace.service.js';
import { createMemoryWorkspaceStore } from './memory-workspace-store.js';
import { createInvitationService } from '../workspaces/invitation.service.js';
import type { MembershipRecord } from '../workspaces/store.js';
import { createMemoryInvitationStore } from './memory-invitation-store.js';
import { createMemoryProjectStore } from './memory-project-store.js';
import { createMemoryTaskStore } from './memory-task-store.js';
import { createTenantServices } from '../tenant-services.js';
import { createMemoryLabelStore } from './memory-label-store.js';
import { createMemoryCommentStore } from './memory-comment-store.js';

export const TEST_SECRET = 'test-secret-for-signing-tokens-0123456789';

export interface TestAuthOptions {
  now?: () => Date;
  nodeEnv?: 'test' | 'production';
  rateLimit?: { windowMs: number; limit: number };
  /** Replace the recording mailer, e.g. with one that always fails */
  mailer?: Mailer;
}

/**
 * A complete app wired to an in-memory store and a mailer that records what it "sent".
 * Passwords are hashed with cheap settings so tests stay fast.
 */
export function createTestAuth(options: TestAuthOptions = {}) {
  const store = createMemoryAuthStore();
  const sent: Mail[] = [];
  const mailer: Mailer = options.mailer ?? {
    send(mail) {
      sent.push(mail);
      return Promise.resolve();
    },
  };

  const env = {
    CLIENT_URL: 'http://localhost:5173',
    NODE_ENV: options.nodeEnv ?? 'test',
    JWT_ACCESS_SECRET: TEST_SECRET,
  };

  const service = createAuthService({
    store,
    hasher: createPasswordHasher({ N: 2 ** 10, r: 8, p: 1 }),
    mailer,
    logger: silentLogger,
    env,
    now: options.now,
  });

  // const workspaceStore = createMemoryWorkspaceStore();
  // const workspaces = createWorkspaceService({ store: workspaceStore });
  // Workspace and invitation stores share one membership list, like one database would
  const memberships = new Map<string, MembershipRecord>();
  const workspaceStore = createMemoryWorkspaceStore(memberships);
  const workspaces = createWorkspaceService({ store: workspaceStore, auth: service });
  const invitations = createInvitationService({
    invitations: createMemoryInvitationStore(memberships),
    workspaces: workspaceStore,
    auth: service,
    mailer,
    env,
    now: options.now,
  });

  const projectStore = createMemoryProjectStore();
  const taskStore = createMemoryTaskStore();
  const labelStore = createMemoryLabelStore();
  const commentStore = createMemoryCommentStore();
  const tenantServices = createTenantServices({
    projects: projectStore,
    tasks: taskStore,
    labels: labelStore,
    comments: commentStore,
    workspaces: workspaceStore,
  });

  const app = createApp({
    env,
    logger: silentLogger,
    checkDatabase: () => Promise.resolve(true),
    authService: service,
    // Generous by default so ordinary tests never hit it; the rate-limit test sets a small one
    authRateLimit: options.rateLimit ?? { windowMs: 60_000, limit: 10_000 },
    workspaceService: workspaces,
    invitationService: invitations,
    tenantServices,
  });

  return {
    app,
    service,
    store,
    sent,
    env,
    workspaces,
    workspaceStore,
    invitations,
    tenantServices,
    projects: tenantServices.projects,
    tasks: tenantServices.tasks,
    labels: tenantServices.labels,
    comments: tenantServices.comments,
    projectStore,
    taskStore,
    commentStore,
    labelStore,
  };
}

/** Pulls the token out of the link in an email. */
export function tokenFromMail(mail: Mail): string {
  const match = /token=([\w-]+)/.exec(mail.text);
  if (!match?.[1]) throw new Error(`No token link found in email:\n${mail.text}`);
  return match[1];
}

/** A tiny browser stand-in: remembers cookies between requests. */
export class TestClient {
  private readonly cookies = new Map<string, string>();

  constructor(private readonly baseUrl: string) {}

  cookie(name: string): string | undefined {
    return this.cookies.get(name);
  }

  setCookie(name: string, value: string): void {
    this.cookies.set(name, value);
  }

  async send(method: string, path: string, json?: unknown): Promise<Response> {
    const cookieHeader = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    const headers: Record<string, string> = {};
    if (json !== undefined) headers['Content-Type'] = 'application/json';
    if (cookieHeader) headers.Cookie = cookieHeader;

    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: json === undefined ? undefined : JSON.stringify(json),
    });
    this.storeCookies(res);
    return res;
  }

  get(path: string) {
    return this.send('GET', path);
  }

  post(path: string, json?: unknown) {
    return this.send('POST', path, json);
  }

  patch(path: string, json?: unknown) {
    return this.send('PATCH', path, json);
  }

  delete(path: string) {
    return this.send('DELETE', path);
  }

  private storeCookies(res: Response): void {
    for (const raw of res.headers.getSetCookie()) {
      const [pair = '', ...attributes] = raw.split(';').map((part) => part.trim());
      const separator = pair.indexOf('=');
      const name = pair.slice(0, separator);
      const value = pair.slice(separator + 1);
      const expired = attributes.some(
        (attr) => /^expires=/i.test(attr) && new Date(attr.slice(8)).getTime() < Date.now(),
      );

      if (value === '' || expired) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
}
