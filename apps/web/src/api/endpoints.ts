import type {
  AuthResponse,
  ForgotPasswordInput,
  LoginInput,
  MessageResponse,
  ResetPasswordInput,
  SignupInput,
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

export type { Workspace };
