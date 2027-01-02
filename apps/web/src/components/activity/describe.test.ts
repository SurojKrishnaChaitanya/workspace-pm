import { AUDIT_ACTIONS } from '@app/shared';
import type { AuditAction, AuditEvent } from '@app/shared';
import { describe, expect, it } from 'vitest';
import { ACTION_LABELS, describeEvent } from './describe';

const event = (action: AuditAction, over: Partial<AuditEvent> = {}): AuditEvent => ({
  id: '1',
  action,
  actorId: 'u1',
  actorRole: 'owner',
  target: { type: 'project', id: 'p', label: 'Website' },
  details: {},
  createdAt: '2026-01-01T00:00:00Z',
  ...over,
});
const none = () => null;

describe('describeEvent', () => {
  it('has a sentence and a filter label for every action', () => {
    expect(Object.keys(ACTION_LABELS).sort()).toEqual([...AUDIT_ACTIONS].sort());
    for (const action of AUDIT_ACTIONS) {
      expect(describeEvent(event(action), none).length, action).toBeGreaterThan(3);
    }
  });

  it('reads naturally', () => {
    expect(describeEvent(event('project.created'), none)).toBe('created the project “Website”');
    expect(
      describeEvent(
        event('workspace.renamed', { details: { from: 'Acme', to: 'Acme Inc' } }),
        none,
      ),
    ).toBe('renamed the workspace from “Acme” to “Acme Inc”');
    expect(
      describeEvent(
        event('member.role_changed', {
          target: { type: 'member', id: 'u2', label: 'Ben' },
          details: { from: 'member', to: 'admin' },
        }),
        none,
      ),
    ).toBe('changed the role of Ben from member to admin');
    expect(
      describeEvent(
        event('task.deleted', {
          target: { type: 'task', id: 't', label: 'Fix login' },
          details: { project: 'WEB', number: 7 },
        }),
        none,
      ),
    ).toBe('deleted the task WEB-7 “Fix login”');
    expect(
      describeEvent(event('project.column_removed', { details: { column: 'Review' } }), none),
    ).toBe('removed the column “Review” from “Website”');
  });

  it('names the author of a deleted comment, or says a former member', () => {
    const e = event('comment.deleted_by_other', { details: { authorId: 'u9', taskId: 't' } });
    expect(describeEvent(e, (id) => (id === 'u9' ? 'Cara' : null))).toBe(
      'deleted a comment by Cara',
    );
    expect(describeEvent(e, none)).toBe('deleted a comment by a former member');
  });

  it('copes with missing labels and details', () => {
    expect(
      describeEvent(
        event('label.deleted', { target: { type: 'label', id: 'l', label: null } }),
        none,
      ),
    ).toBe('deleted a label');
    expect(describeEvent(event('member.joined'), none)).toBe('joined as a member');
  });
});
