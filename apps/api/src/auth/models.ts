import { Schema, model } from 'mongoose';
import type { Types } from 'mongoose';
import type { AuthTokenType } from './store.js';

// These three collections are global: a user and their sessions belong to no single
// workspace. Tenant-owned collections (projects, tasks, ...) come later and get the tenantId plugin.

export interface UserDoc {
  email: string;
  name: string;
  passwordHash: string;
  emailVerified: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<UserDoc>(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    name: { type: String, required: true, trim: true },
    passwordHash: { type: String, required: true },
    emailVerified: { type: Boolean, default: false },
  },
  { timestamps: true },
);

export interface SessionDoc {
  userId: Types.ObjectId;
  tokenHash: string;
  previousTokenHash: string | null;
  expiresAt: Date;
  userAgent: string | null;
  ip: string | null;
}

const sessionSchema = new Schema<SessionDoc>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    tokenHash: { type: String, required: true, unique: true },
    previousTokenHash: { type: String, default: null, index: true },
    // MongoDB deletes the document by itself once this date has passed
    expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
    userAgent: { type: String, default: null },
    ip: { type: String, default: null },
  },
  { timestamps: true },
);

export interface AuthTokenDoc {
  userId: Types.ObjectId;
  type: AuthTokenType;
  tokenHash: string;
  expiresAt: Date;
  usedAt: Date | null;
}

const authTokenSchema = new Schema<AuthTokenDoc>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    type: { type: String, enum: ['email_verification', 'password_reset'], required: true },
    tokenHash: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
    usedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

export interface IdentityDoc {
  provider: string;
  subject: string;
  userId: Types.ObjectId;
}

const identitySchema = new Schema<IdentityDoc>(
  {
    provider: { type: String, required: true },
    subject: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  },
  { timestamps: true },
);
// One provider account belongs to exactly one user
identitySchema.index({ provider: 1, subject: 1 }, { unique: true });

export const UserModel = model<UserDoc>('User', userSchema);
export const SessionModel = model<SessionDoc>('Session', sessionSchema);
export const AuthTokenModel = model<AuthTokenDoc>('AuthToken', authTokenSchema);
export const IdentityModel = model<IdentityDoc>('Identity', identitySchema);
