import type {
  AuthResponse,
  CreateProjectInput,
  CreateTaskInput,
  ForgotPasswordInput,
  LabelListResponse,
  LoginInput,
  MemberListResponse,
  MessageResponse,
  MoveTaskInput,
  ProjectListResponse,
  ProjectResponse,
  ResetPasswordInput,
  SignupInput,
  Task,
  TaskListResponse,
  TaskResponse,
  Workspace,
  WorkspaceListResponse,
  WorkspaceMembership,
} from '@app/shared';
import { request } from './client';

export const authApi = {
  signup: (input: SignupInput) =>
    request<AuthResponse>('/api/auth/signup', { method: 'POST', body: input }),
  login: (input: LoginInput) =>
    request<AuthResponse>('/api/auth/login', { method: 'POST', body: input }),
  /** Which outside logins this server offers (the login page shows buttons for them) */
  providers: () => request<{ google: boolean }>('/api/auth/sso/providers'),
  logout: () => request<void>('/api/auth/logout', { method: 'POST' }),
  me: () => request<AuthResponse>('/api/auth/me'),
  verifyEmail: (token: string) =>
    request<MessageResponse>('/api/auth/verify-email', { method: 'POST', body: { token } }),
  resendVerification: () =>
    request<MessageResponse>('/api/auth/resend-verification', { method: 'POST' }),
  forgotPassword: (input: ForgotPasswordInput) =>
    request<MessageResponse>('/api/auth/forgot-password', { method: 'POST', body: input }),
  resetPassword: (input: ResetPasswordInput) =>
    request<MessageResponse>('/api/auth/reset-password', { method: 'POST', body: input }),
};

export const workspaceApi = {
  list: () => request<WorkspaceListResponse>('/api/workspaces'),
  create: (name: string) =>
    request<WorkspaceMembership>('/api/workspaces', { method: 'POST', body: { name } }),
  get: (slug: string) => request<WorkspaceMembership>(`/api/w/${encodeURIComponent(slug)}`),
};

export const invitationApi = {
  accept: (token: string) =>
    request<WorkspaceMembership>('/api/invitations/accept', { method: 'POST', body: { token } }),
};

const base = (slug: string) => `/api/w/${encodeURIComponent(slug)}`;

export const projectApi = {
  list: (slug: string) => request<ProjectListResponse>(`${base(slug)}/projects`),
  get: (slug: string, projectId: string) =>
    request<ProjectResponse>(`${base(slug)}/projects/${encodeURIComponent(projectId)}`),
  create: (slug: string, input: CreateProjectInput) =>
    request<ProjectResponse>(`${base(slug)}/projects`, { method: 'POST', body: input }),
};

/** One page is at most this many tasks; the board keeps asking until the server says "that was all". */
const TASK_PAGE_SIZE = 200;
/** A safety stop (5,000 tasks on one board), so a misbehaving server cannot loop us forever. */
const MAX_TASK_PAGES = 25;

export const taskApi = {
  /** Every task of the project, following the paging cursor. */
  async listAll(slug: string, projectId: string): Promise<Task[]> {
    const url = `${base(slug)}/projects/${encodeURIComponent(projectId)}/tasks`;
    const tasks: Task[] = [];
    let after: number | null = null;
    for (let page = 0; page < MAX_TASK_PAGES; page++) {
      const query: string = `?limit=${TASK_PAGE_SIZE}${after === null ? '' : `&after=${after}`}`;
      const result: TaskListResponse = await request<TaskListResponse>(`${url}${query}`);
      tasks.push(...result.tasks);
      if (result.nextCursor === null) break;
      after = result.nextCursor;
    }
    return tasks;
  },
  create: (slug: string, projectId: string, input: Partial<CreateTaskInput>) =>
    request<TaskResponse>(`${base(slug)}/projects/${encodeURIComponent(projectId)}/tasks`, {
      method: 'POST',
      body: input,
    }),
  move: (slug: string, projectId: string, taskId: string, input: MoveTaskInput) =>
    request<TaskResponse>(
      `${base(slug)}/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/move`,
      { method: 'POST', body: input },
    ),
};

export const labelApi = {
  list: (slug: string) => request<LabelListResponse>(`${base(slug)}/labels`),
};

export const memberApi = {
  list: (slug: string) => request<MemberListResponse>(`${base(slug)}/members`),
};

export type { Workspace };
