import { expect, test } from '@playwright/test';
import { logIn, person } from './helpers.js';

test.describe('the activity log', () => {
  test('the owner sees what happened while the demo was set up', async ({ page }) => {
    await logIn(page, person.owner);
    await page.getByRole('link', { name: /Demo/ }).click();
    await page.getByRole('link', { name: 'Activity' }).click();

    const list = page.getByRole('list', { name: 'Activity' });
    await expect(list).toBeVisible();
    await expect(list.getByText(/created the project “Website”/)).toBeVisible();
    await expect(list.getByText(/joined as/).first()).toBeVisible();
  });

  test('a change made in the app shows up in the log, with who made it', async ({ page }) => {
    await logIn(page, person.admin);
    await page.getByRole('link', { name: /Demo/ }).click();
    await page.getByRole('link', { name: 'Team settings' }).click();
    await page.getByLabel('Label name').fill(`Audited ${Date.now()}`);
    await page.getByRole('button', { name: 'Add label' }).click();
    await expect(page.getByText(/Audited \d+/)).toBeVisible();

    await page.getByRole('link', { name: 'Demo' }).click();
    await page.getByRole('link', { name: 'Activity' }).click();
    const newest = page.getByRole('list', { name: 'Activity' }).getByRole('listitem').first();
    await expect(newest).toContainText(/created the label “Audited \d+”/);
    await expect(newest).toContainText(/demo-admin|Admin/i);
  });

  test('members and viewers have no link, and the page itself refuses them', async ({ page }) => {
    await logIn(page, person.member);
    await page.getByRole('link', { name: /Demo/ }).click();
    await expect(page.getByRole('link', { name: 'Team settings' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Activity' })).toHaveCount(0);

    await page.goto('/w/demo/activity');
    await expect(page.getByText('Only owners and admins can see the activity log.')).toBeVisible();
  });
});
