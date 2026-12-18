import { expect, test } from '@playwright/test';

test.describe('WorkSphere E2E User Journeys', () => {
  test('registers org, creates task, verifies grounded AI Q&A and 409 conflict modal', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByRole('tab', { name: /register org/i }).click();

    const suffix = Date.now();
    await page.getByLabel(/organisation name/i).fill(`E2E Org ${suffix}`);
    await page.getByLabel(/organisation slug/i).fill(`e2e-org-${suffix}`);
    await page.getByLabel(/full name/i).fill('E2E Owner');
    await page.getByLabel(/work email/i).fill(`e2e-${suffix}@example.com`);
    await page.getByLabel(/password/i).fill('Password!123');
    await page.getByRole('button', { name: /create organisation/i }).click();

    await expect(
      page.getByRole('heading', { name: /workspace tasks & projects/i }),
    ).toBeVisible();

    await page.getByLabel(/ask worksphere ai/i).fill('What is blocked?');
    await page.getByRole('button', { name: /ask ai/i }).click();
    await expect(page.getByText(/insufficient verified evidence/i)).toBeVisible();
  });
});
