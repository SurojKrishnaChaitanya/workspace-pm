import type {
  CommentListResponse,
  CommentResponse,
  CreateInvitationInput,
  CreateLabelInput,
  InvitationListResponse,
  InvitationResponse,
  LabelResponse,
  TaskResponse,
  UpdateTaskInput,
  WorkspaceMembership,
} from '@app/shared';
import { request } from './client';

const base = (slug: string) => `/api/w/${encodeURIComponent(slug)}`;
const enc = encodeURIComponent;

/** Changing and deleting one task (listing, creating and moving are in endpoints.ts). */
export const taskEditApi = {
  update: (slug: string, projectId: string, taskId: string, input: UpdateTaskInput) =>
    request<TaskResponse>(`${base(slug)}/projects/${enc(projectId)}/tasks/${enc(taskId)}`, {
      method: 'PATCH',
      body: input,
    }),
  remove: (slug: string, projectId: string, taskId: string) =>
    request<void>(`${base(slug)}/projects/${enc(projectId)}/tasks/${enc(taskId)}`, {
      method: 'DELETE',
    }),
};

export const COMMENT_PAGE_SIZE = 50;

export const commentApi = {
  list: (slug: string, projectId: string, taskId: string, offset: number) =>
    request<CommentListResponse>(
      `${base(slug)}/projects/${enc(projectId)}/tasks/${enc(taskId)}/comments?limit=${COMMENT_PAGE_SIZE}&offset=${offset}`,
    ),
  create: (slug: string, projectId: string, taskId: string, body: string) =>
    request<CommentResponse>(
      `${base(slug)}/projects/${enc(projectId)}/tasks/${enc(taskId)}/comments`,
      { method: 'POST', body: { body } },
    ),
  update: (slug: string, projectId: string, taskId: string, commentId: string, body: string) =>
    request<CommentResponse>(
      `${base(slug)}/projects/${enc(projectId)}/tasks/${enc(taskId)}/comments/${enc(commentId)}`,
      { method: 'PATCH', body: { body } },
    ),
  remove: (slug: string, projectId: string, taskId: string, commentId: string) =>
    request<void>(
      `${base(slug)}/projects/${enc(projectId)}/tasks/${enc(taskId)}/comments/${enc(commentId)}`,
      { method: 'DELETE' },
    ),
};

export const labelAdminApi = {
  create: (slug: string, input: CreateLabelInput) =>
    request<LabelResponse>(`${base(slug)}/labels`, { method: 'POST', body: input }),
  remove: (slug: string, labelId: string) =>
    request<void>(`${base(slug)}/labels/${enc(labelId)}`, { method: 'DELETE' }),
};

/** Workspace settings: its name, its people, and the invitations that are still open. */
export const teamApi = {
  rename: (slug: string, name: string) =>
    request<WorkspaceMembership>(base(slug), { method: 'PATCH', body: { name } }),
  setRole: (slug: string, userId: string, role: string) =>
    request<void>(`${base(slug)}/members/${enc(userId)}`, { method: 'PATCH', body: { role } }),
  removeMember: (slug: string, userId: string) =>
    request<void>(`${base(slug)}/members/${enc(userId)}`, { method: 'DELETE' }),
  invitations: (slug: string) => request<InvitationListResponse>(`${base(slug)}/invitations`),
  invite: (slug: string, input: CreateInvitationInput) =>
    request<InvitationResponse>(`${base(slug)}/invitations`, { method: 'POST', body: input }),
  revokeInvitation: (slug: string, invitationId: string) =>
    request<void>(`${base(slug)}/invitations/${enc(invitationId)}`, { method: 'DELETE' }),
};
