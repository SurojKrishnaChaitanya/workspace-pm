import { expect, test } from '@playwright/test';
import { lane, logIn, openWebsiteBoard, person } from './helpers.js';

test.describe('live updates', () => {
  test('a task added by one person appears on another person’s open board, with no reload', async ({
    browser,
  }) => {
    // Two people, two separate browsers, the same board
    const ownerPage = await (await browser.newContext()).newPage();
    const memberPage = await (await browser.newContext()).newPage();
    await logIn(ownerPage, person.owner);
    await openWebsiteBoard(ownerPage);
    await logIn(memberPage, person.member);
    await openWebsiteBoard(memberPage);

    const title = `E2E live: ${Date.now()}`;
    await memberPage.getByLabel('Add a task to To do').fill(title);
    await memberPage.getByLabel('Add a task to To do').press('Enter');
    await expect(lane(memberPage, 'To do').getByText(title)).toBeVisible();

    // The owner did nothing: no click, no reload
    await expect(lane(ownerPage, 'To do').getByText(title)).toBeVisible({ timeout: 10_000 });

    await ownerPage.context().close();
    await memberPage.context().close();
  });

  test('a comment appears live in a task someone else has open', async ({ browser }) => {
    const ownerPage = await (await browser.newContext()).newPage();
    const memberPage = await (await browser.newContext()).newPage();
    for (const [page, who] of [
      [ownerPage, person.owner],
      [memberPage, person.member],
    ] as const) {
      await logIn(page, who);
      await openWebsiteBoard(page);
      await page.getByRole('link', { name: 'Fix the login redirect loop' }).click();
      await expect(page.getByRole('dialog', { name: /^Task WEB-/ })).toBeVisible();
    }

    const comment = `E2E live comment: ${Date.now()}`;
    const memberPanel = memberPage.getByRole('dialog', { name: /^Task WEB-/ });
    await memberPanel.getByLabel('Add a comment').fill(comment);
    await memberPanel.getByRole('button', { name: 'Comment' }).click();

    await expect(
      ownerPage.getByRole('dialog', { name: /^Task WEB-/ }).getByText(comment),
    ).toBeVisible({ timeout: 10_000 });

    await ownerPage.context().close();
    await memberPage.context().close();
  });
});
