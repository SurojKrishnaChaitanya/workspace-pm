import { expect, test } from '@playwright/test';
import { lane, logIn, openWebsiteBoard, person } from './helpers.js';

test.describe('signing in', () => {
  test('a wrong password is refused and the right one gets in', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('Email').fill(person.member);
    await page.getByLabel('Password').fill('not-the-password');
    await page.getByRole('button', { name: 'Log in' }).click();
    await expect(page.getByText(/incorrect|invalid/i)).toBeVisible();

    await logIn(page, person.member);
    await expect(page.getByRole('link', { name: /Demo/ })).toBeVisible();
  });

  test('a signed-out visitor is sent to the login page', async ({ page }) => {
    await page.goto('/w/demo');
    await expect(page).toHaveURL(/\/login/);
  });

  test('staying signed in across a reload', async ({ page }) => {
    await logIn(page, person.member);
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Your workspaces' })).toBeVisible();
  });
});

test.describe('the board', () => {
  test('shows the demo columns, and an archived project is not in the list', async ({ page }) => {
    await logIn(page, person.member);
    await page.getByRole('link', { name: /Demo/ }).click();
    await expect(page.getByRole('link', { name: /Website/ })).toBeVisible();
    await expect(page.getByRole('link', { name: /Old prototype/ })).toHaveCount(0);

    await page.getByRole('link', { name: /Website/ }).click();
    for (const name of ['To do', 'In progress', 'Done', 'Review']) {
      await expect(lane(page, name)).toBeVisible();
    }
    await expect(page.getByText('Fix the login redirect loop')).toBeVisible();
  });

  test('a new task shows up at once and is still there after a reload', async ({ page }) => {
    await logIn(page, person.member);
    await openWebsiteBoard(page);

    const title = 'E2E: write the release notes';
    await page.getByLabel('Add a task to To do').fill(title);
    await page.getByLabel('Add a task to To do').press('Enter');
    await expect(lane(page, 'To do').getByText(title)).toBeVisible();

    await page.reload();
    await expect(lane(page, 'To do').getByText(title)).toBeVisible();
  });

  test('dragging a card to another column moves it, and the move is saved', async ({ page }) => {
    await logIn(page, person.member);
    await openWebsiteBoard(page);

    const title = 'Add keyboard shortcuts';
    const card = lane(page, 'To do').getByRole('listitem').filter({ hasText: title });
    await expect(card).toBeVisible();
    const handle = card.getByRole('button', { name: /^Drag / });

    const from = (await handle.boundingBox())!;
    const to = (await lane(page, 'Done').boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    // dnd-kit starts a drag only after the pointer has moved a few pixels
    await page.mouse.move(from.x + 20, from.y + 20, { steps: 5 });
    await page.mouse.move(to.x + to.width / 2, to.y + 120, { steps: 15 });
    await page.mouse.up();

    await expect(lane(page, 'Done').getByText(title)).toBeVisible();
    await expect(lane(page, 'To do').getByText(title)).toHaveCount(0);

    await page.reload();
    await expect(lane(page, 'Done').getByText(title)).toBeVisible();
  });

  test('the "Move to column" menu does the same without dragging', async ({ page }) => {
    await logIn(page, person.member);
    await openWebsiteBoard(page);

    const title = 'Translate the app into Hindi';
    const card = lane(page, 'To do').getByRole('listitem').filter({ hasText: title });
    await card.getByRole('combobox', { name: /^Move .* to column$/ }).selectOption('In progress');

    await expect(lane(page, 'In progress').getByText(title)).toBeVisible();
    await page.reload();
    await expect(lane(page, 'In progress').getByText(title)).toBeVisible();
  });
});

test.describe('a task', () => {
  test('opens in a panel, takes a comment, and keeps it after a reload', async ({ page }) => {
    await logIn(page, person.member);
    await openWebsiteBoard(page);

    await page.getByRole('link', { name: 'Fix the login redirect loop' }).click();
    const panel = page.getByRole('dialog', { name: /^Task WEB-/ });
    await expect(panel).toBeVisible();
    await expect(
      panel.getByText('I can reproduce it with an expired refresh cookie.'),
    ).toBeVisible();

    const comment = 'E2E: confirmed fixed in the branch';
    await panel.getByLabel('Add a comment').fill(comment);
    await panel.getByRole('button', { name: 'Comment' }).click();
    await expect(panel.getByText(comment)).toBeVisible();

    await page.reload();
    await expect(page.getByRole('dialog', { name: /^Task WEB-/ }).getByText(comment)).toBeVisible();
  });

  test('closing the panel goes back to the board', async ({ page }) => {
    await logIn(page, person.member);
    await openWebsiteBoard(page);
    await page.getByRole('link', { name: 'Add dark mode' }).click();
    await page.getByRole('link', { name: 'Close task' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(lane(page, 'In progress')).toBeVisible();
  });
});

test.describe('roles', () => {
  test('a viewer can read the board but cannot add, drag or move anything', async ({ page }) => {
    await logIn(page, person.viewer);
    await openWebsiteBoard(page);

    await expect(page.getByText('Fix the login redirect loop')).toBeVisible();
    await expect(page.getByLabel(/^Add a task to/)).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Drag / })).toHaveCount(0);
    await expect(page.getByRole('combobox', { name: /^Move .* to column$/ })).toHaveCount(0);
  });

  // test('only people who may manage the team see the settings link', async ({ page }) => {
  //   await logIn(page, person.member);
  //   await page.getByRole('link', { name: /Demo/ }).click();
  //   await expect(page.getByRole('link', { name: 'Team settings' })).toHaveCount(0);
  // });
  test('a member can see the team but gets no rename, invite or role controls', async ({
    page,
  }) => {
    await logIn(page, person.member);
    await page.getByRole('link', { name: /Demo/ }).click();
    // Wait for the workspace to load first, so "nothing there" cannot just mean "not loaded yet"
    await expect(page.getByText('Your role:')).toBeVisible();
    await page.getByRole('link', { name: 'Team settings' }).click();

    await expect(page.getByRole('heading', { name: 'Members' })).toBeVisible();
    await expect(page.getByText(person.owner)).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Workspace name' })).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Invitations' })).toHaveCount(0);
    await expect(page.getByRole('combobox', { name: /^Role of / })).toHaveCount(0);
  });
});

test.describe('team settings', () => {
  test('the owner sees all four members', async ({ page }) => {
    await logIn(page, person.owner);
    await page.getByRole('link', { name: /Demo/ }).click();
    await page.getByRole('link', { name: 'Team settings' }).click();
    for (const email of Object.values(person)) {
      await expect(page.getByText(email)).toBeVisible();
    }
  });
});
