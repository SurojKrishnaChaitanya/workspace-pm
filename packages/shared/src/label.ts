import { z } from 'zod';

export const LABEL_NAME_MAX_LENGTH = 30;
/** A workspace with more labels than this is unusable; also stops a runaway client. */
export const MAX_LABELS_PER_WORKSPACE = 100;
export const MAX_LABELS_PER_TASK = 10;

const labelNameSchema = z
  .string()
  .trim()
  .min(1, 'Name is required')
  .max(LABEL_NAME_MAX_LENGTH, `Name must be at most ${LABEL_NAME_MAX_LENGTH} characters`);

/** "#RRGGBB", kept in lower case so the same colour is always written the same way. */
const labelColorSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^#[0-9a-f]{6}$/, 'Use a colour like #3b82f6');

export const createLabelSchema = z.object({
  name: labelNameSchema,
  color: labelColorSchema.default('#6b7280'),
});
export type CreateLabelInput = z.infer<typeof createLabelSchema>;

export const updateLabelSchema = z
  .object({
    name: labelNameSchema.optional(),
    color: labelColorSchema.optional(),
  })
  .refine((value) => value.name !== undefined || value.color !== undefined, {
    message: 'Nothing to update',
  });
export type UpdateLabelInput = z.infer<typeof updateLabelSchema>;

export interface Label {
  id: string;
  name: string;
  color: string;
  createdAt: string;
}

export interface LabelResponse {
  label: Label;
}

export interface LabelListResponse {
  labels: Label[];
}
