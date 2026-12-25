export interface LabelRecord {
  id: string;
  tenantId: string;
  name: string;
  /** #rrggbb */
  color: string;
  createdBy: string;
  createdAt: Date;
}

/** Another label in this workspace already has that name (capital letters do not matter). */
export class LabelNameTakenError extends Error {
  constructor() {
    super('Label name already in use');
    this.name = 'LabelNameTakenError';
  }
}

/**
 * Where labels are kept. Labels belong to a workspace and are shared by all its projects.
 * Like the other tenant-owned stores, no method takes a workspace id: it comes from the
 * request context, and with none in scope every method throws.
 */
export interface LabelStore {
  /** Throws LabelNameTakenError. */
  create(input: { name: string; color: string; createdBy: string }): Promise<LabelRecord>;

  /** Every label of the workspace, oldest first. */
  list(): Promise<LabelRecord[]>;

  count(): Promise<number>;

  findById(id: string): Promise<LabelRecord | null>;

  /** The labels that exist among these ids (unknown, malformed and foreign ids are left out). */
  findByIds(ids: string[]): Promise<LabelRecord[]>;

  /** Throws LabelNameTakenError. Null if there is no such label. */
  update(id: string, changes: { name?: string; color?: string }): Promise<LabelRecord | null>;

  /** True if a label was deleted. */
  delete(id: string): Promise<boolean>;
}
