// Playwright case for C-series chat (Requirements 11.12, 11.13, 19.3).
// C7-UI: an <img onerror> message posted through the UI as a signed-up fan renders as literal text.
// The throwaway user is created through the sign-up screen; remove it (and its chat messages) afterwards.
import { test, expect } from '@playwright/test';

const PAYLOAD = '<img src=x onerror=alert(1)>';

test('C7 an <img src=x onerror> chat message posted by a fan renders as literal text, not HTML', async ({ page, request }) => {
  const stamp = Date.now();
  const email = `e2e-chat-${stamp}@example.test`;
  const dialogs = [];
  page.on('dialog', (d) => {
    dialogs.push(d.message());
    d.dismiss().catch(() => {});
  });

  const matches = await (await request.get('/api/matches')).json();
  const id = String(matches.matches[0].id ?? matches.matches[0]._id);

  await page.goto('/signup');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel(/^Password/).fill('E2e-chat-pass-123');
  await page.getByLabel(/^Display name/).fill(`e2e${stamp}`);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page).toHaveURL(/\/$/);

  await page.goto(`/matches/${encodeURIComponent(id)}`);
  await page.getByRole('tab', { name: 'Chat' }).click();
  await page.getByLabel('Message').fill(PAYLOAD);
  await page.getByRole('button', { name: 'Send' }).click();

  const list = page.getByTestId('chat-list');
  await expect(list).toContainText(PAYLOAD);
  await expect(list.locator('img')).toHaveCount(0);
  await expect(page.locator('img[src="x"]')).toHaveCount(0);
  // Give a broken-image onerror handler time to fire if the text had been parsed as HTML.
  await page.waitForTimeout(500);
  expect(dialogs).toEqual([]);
});
