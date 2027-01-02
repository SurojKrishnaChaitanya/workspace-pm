import type { Plan } from '@app/shared';
import type { Redis } from 'ioredis';
import { createApp } from '../app.js';
import type { OidcProvider } from '../auth/oidc.js';
import type { BillingProvider } from '../billing/provider.js';
import { createBillingService } from '../billing/service.js';
import { createMemoryBillingStore } from './memory-billing-store.js';
import { createAuthService } from '../auth/auth.service.js';
import type { Mail, Mailer } from '../auth/mailer.js';
import { createPasswordHasher } from '../auth/password.js';
import { DEFAULT_RATE_LIMITS, createLimiters } from '../ratelimit/limiters.js';
import type { LimiterName, RateLimitSettings } from '../ratelimit/limiters.js';
import { createInvitationService } from '../workspaces/invitation.service.js';
import { createAuditService } from '../audit/service.js';
import { createMemoryBus } from '../realtime/bus.js';
import type { RealtimeBus } from '../realtime/bus.js';
import { createRealtime } from '../realtime/index.js';
import type { StreamOptions } from '../realtime/stream.js';
import { createTenantServices } from '../tenant-services.js';
import { createMemoryCommentStore } from './memory-comment-store.js';
import { createMemoryLabelStore } from './memory-label-store.js';
import { createMemoryProjectStore } from './memory-project-store.js';
import { createMemoryTaskStore } from './memory-task-store.js';
import { createMemoryAuditStore } from './memory-audit-store.js';
import { createWorkspaceService } from '../workspaces/workspace.service.js';
import { silentLogger } from './helpers.js';
import type { MembershipRecord } from '../workspaces/store.js';
import { createMemoryAuthStore } from './memory-auth-store.js';
import { createMemoryInvitationStore } from './memory-invitation-store.js';
import { createMemoryWorkspaceStore } from './memory-workspace-store.js';

export const TEST_SECRET = 'test-secret-for-signing-tokens-0123456789';

export interface TestAuthOptions {
  now?: () => Date;
  nodeEnv?: 'test' | 'production';
  /** Shortcut: the per-IP limit on signup, login and friends */
  rateLimit?: { windowMs: number; limit: number };
  /** Set small limits for the limiters a test wants to hit; the others stay out of the way */
  rateLimits?: Partial<Record<LimiterName, RateLimitSettings>>;
  /** Share rate-limit counters through Redis (two apps with the same Redis act like two servers) */
  redis?: Redis;
  /** Private key prefix for the Redis counters (tests clean up only their own keys) */
  redisKeyPrefix?: string;
  /** How many proxies to trust for the visitor's IP address (see TRUST_PROXY) */
  trustProxy?: number;
  /** Replace the recording mailer, e.g. with one that always fails */
  mailer?: Mailer;
  /** Share live updates between apps (two apps with one bus act like two servers) */
  realtimeBus?: RealtimeBus;
  /** Faster timers and smaller limits for the live-update stream */
  streamOptions?: Partial<StreamOptions>;
  /**
   * The plan new workspaces start on. Tests default to 'pro' so the many tests that create lots of
   * projects and members are not stopped by Free limits; plan tests ask for 'free'.
   */
  startPlan?: Plan;
  /** A stand-in payment provider. Without one, billing is off (like a server with no Stripe keys). */
  billingProvider?: BillingProvider | null;
  /** A stand-in for Google. Without one, "Continue with Google" is off. */
  oidcProvider?: OidcProvider | null;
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
    TRUST_PROXY: options.trustProxy ?? 0,
  };

  const service = createAuthService({
    store,
    hasher: createPasswordHasher({ N: 2 ** 10, r: 8, p: 1 }),
    mailer,
    logger: silentLogger,
    env,
    now: options.now,
  });

  // Workspace and invitation stores share one membership list, like one database would
  const memberships = new Map<string, MembershipRecord>();
  const workspaceStore = createMemoryWorkspaceStore(memberships, options.startPlan ?? 'pro');
  const auditStore = createMemoryAuditStore();
  const audit = createAuditService({ store: auditStore, logger: silentLogger });
  const workspaces = createWorkspaceService({ store: workspaceStore, auth: service, audit });
  const invitationStore = createMemoryInvitationStore(memberships);
  const invitations = createInvitationService({
    invitations: invitationStore,
    workspaces: workspaceStore,
    auth: service,
    mailer,
    audit,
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
    audit,
    workspaces: workspaceStore,
  });

  const realtime = createRealtime({
    bus: options.realtimeBus ?? createMemoryBus(),
    auth: service,
    workspaces,
    options: options.streamOptions,
  });

  const billingStore = createMemoryBillingStore();
  const billingService = createBillingService({
    store: billingStore,
    provider: options.billingProvider ?? null,
    workspaces: workspaceStore,
    projects: projectStore,
    invitations: invitationStore,
    auth: service,
    bus: realtime.bus,
    logger: silentLogger,
    env,
  });

  const app = createApp({
    env,
    logger: silentLogger,
    checkDatabase: () => Promise.resolve(true),
    authService: service,
    workspaceService: workspaces,
    invitationService: invitations,
    tenantServices,
    realtime,
    billingService,
    sso: { provider: options.oidcProvider ?? null, secret: env.JWT_ACCESS_SECRET },
    // Generous by default so ordinary tests never hit a limit; rate-limit tests set small ones
    limiters: createLimiters({
      logger: silentLogger,
      redis: options.redis,
      keyPrefix: options.redisKeyPrefix,
      settings: {
        ...Object.fromEntries(
          (Object.keys(DEFAULT_RATE_LIMITS) as LimiterName[]).map((name) => [
            name,
            { windowMs: 60_000, limit: 100_000 },
          ]),
        ),
        ...(options.rateLimit ? { auth: options.rateLimit } : {}),
        ...options.rateLimits,
      },
    }),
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
    labelStore,
    commentStore,
    auditStore,
    audit,
    realtime,
    billingStore,
    billingService,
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
