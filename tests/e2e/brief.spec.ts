import { expect, test } from '@playwright/test';

test('sample brief blocks the merge and names the finance dashboard', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Try the sample' }).click();
  await expect(page.getByText('BLOCK MERGE', { exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: /Renamed amount -> order_total/ }).first()).toBeVisible();
  await expect(page.getByRole('cell', { name: 'finance_dashboard' }).first()).toBeVisible();
});

test('before and after DDL reports a breaking type change', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('tab', { name: 'Before / After' }).click();
  await page.locator('#before-text').fill('CREATE TABLE orders (\n  customer_id BIGINT NOT NULL\n);');
  await page.locator('#after-text').fill('CREATE TABLE orders (\n  customer_id INT NOT NULL\n);');
  await page.getByRole('button', { name: 'Generate brief' }).click();
  await expect(page.getByText('BLOCK MERGE', { exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: /Type narrowed from bigint to int/ })).toBeVisible();
});

test('copy as markdown produces text', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => undefined);
  await page.goto('/');
  await page.getByRole('button', { name: 'Try the sample' }).click();
  await page.getByRole('button', { name: 'Copy as Markdown' }).click();
  const markdown = await page.locator('#markdown-output').inputValue();
  expect(markdown.length).toBeGreaterThan(40);
  expect(markdown).toContain('# Diff Brief');
  expect(markdown).toContain('BLOCK MERGE');
  const status = page.locator('#copy-status');
  await expect(status).toContainText(/Copied markdown|Clipboard blocked/);
});

test('empty input explains what to paste', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Generate brief' }).click();
  await expect(page.getByRole('status')).toContainText(/Paste a schema diff/);
});

test('sample downstream table has one row per affected node', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Try the sample' }).click();
  const table = page.getByRole('table', { name: 'Downstream nodes affected by the change' });
  const rows = table.locator('tbody tr');
  await expect(rows).toHaveCount(6);
  for (const id of ['fct_orders', 'revenue_mart', 'orders_nightly', 'finance_dashboard', 'warehouse_orders_export', 'churn_model']) {
    await expect(table.getByRole('cell', { name: id, exact: true })).toHaveCount(1);
  }
});

test('mobile width does not scroll sideways', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto('/');
  await page.getByRole('button', { name: 'Try the sample' }).click();
  await expect(page.getByText('BLOCK MERGE', { exact: true })).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});
