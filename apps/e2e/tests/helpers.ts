import { expect } from '@playwright/test';
import type { Page } from '@playwright/test';

/** The demo accounts made by the seed (apps/api/src/scripts/seed-data.ts). */
export const DEMO_PASSWORD = 'demo-password-123';
export const person = {
  owner: 'demo-owner@example.com',
  admin: 'demo-admin@example.com',
  member: 'demo-member@example.com',
  viewer: 'demo-viewer@example.com',
} as const;

/** Logs in through the real form, like a person would. */
export async function logIn(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(DEMO_PASSWORD);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('heading', { name: 'Your workspaces' })).toBeVisible();
}

/** From the workspace list to the Website project's board. */
export async function openWebsiteBoard(page: Page) {
  await page.getByRole('link', { name: /Demo/ }).click();
  await page.getByRole('link', { name: /Website/ }).click();
  await expect(page.getByRole('region', { name: 'To do' })).toBeVisible();
}

export const lane = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
