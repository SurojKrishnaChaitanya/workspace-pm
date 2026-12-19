import mongoose from 'mongoose';
import type { Logger } from '../lib/logger.js';

export async function connectMongo(uri: string, logger: Logger): Promise<void> {
  mongoose.connection.on('disconnected', () => logger.warn('MongoDB disconnected'));
  mongoose.connection.on('reconnected', () => logger.info('MongoDB reconnected'));

  // Fail within 10 seconds (instead of the default 30) if the database cannot be reached
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10_000 });

  logger.info({ database: mongoose.connection.name }, 'MongoDB connected');
}

export async function disconnectMongo(): Promise<void> {
  await mongoose.disconnect();
}

/** True only if the connection is open and the server answers a ping. */
export async function pingMongo(): Promise<boolean> {
  try {
    if (mongoose.connection.readyState !== mongoose.ConnectionStates.connected) return false;
    await mongoose.connection.db?.admin().ping();
    return true;
  } catch {
    return false;
  }
}
