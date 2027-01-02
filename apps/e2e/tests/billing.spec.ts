import { expect, test } from '@playwright/test';
import { logIn, person } from './helpers.js';

// The demo workspace is on the Free plan and its 3 projects (one archived) fill the project limit.
test.describe('plans and billing', () => {
  test('the owner sees the Free plan and what is used', async ({ page }) => {
    await logIn(page, person.owner);
    await page.getByRole('link', { name: /Demo/ }).click();
    await page.getByRole('link', { name: 'Plan and billing' }).click();

    await expect(page.getByRole('heading', { name: 'Plan and billing' })).toBeVisible();
    await expect(page.getByText('Free', { exact: true })).toBeVisible();
    await expect(page.getByText(/Projects:/)).toContainText('3 of 3');
    await expect(page.getByText(/Projects:/)).toContainText('limit reached');
  });

  test('a fourth project is refused with a message about upgrading', async ({ page }) => {
    await logIn(page, person.owner);
    await page.getByRole('link', { name: /Demo/ }).click();
    await page.getByLabel('Project name').fill('Fourth');
    await page.getByLabel('Key').fill('FOUR');
    await page.getByRole('button', { name: 'Create project' }).click();

    await expect(page.getByRole('alert')).toContainText(/Free plan allows up to 3 projects/);
    await expect(page.getByRole('link', { name: 'See plans' })).toBeVisible();
  });

  test('a member has no billing link and is told so at the address', async ({ page }) => {
    await logIn(page, person.member);
    await page.getByRole('link', { name: /Demo/ }).click();
    await expect(page.getByRole('link', { name: 'Plan and billing' })).toHaveCount(0);
    await page.goto(page.url() + '/billing');
    await expect(page.getByText('Only owners and admins can see billing.')).toBeVisible();
  });
});
