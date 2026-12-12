import { expect, test } from '@playwright/test';

// Uses the fixture project served on a second port (see playwright.config.ts).
const FIXTURE = `http://127.0.0.1:${process.env.OPENSCADA_E2E_FIXTURE_PORT ?? 18082}`;

const write = (tag: string, value: unknown) =>
  fetch(`${FIXTURE}/api/v1/write`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tag, value }),
  });

test('alarm appears, is shown with priority, can be acknowledged by the operator and clears', async ({
  page,
}) => {
  await page.goto(`${FIXTURE}/`);
  await expect(page.getByTestId('link')).toHaveText(/Connected|Connecté/);
  await expect(page.getByTestId('alarm-table')).toContainText(
    /No active alarms|Aucune alarme active/,
  );

  await write('Test/Level', 60);
  const row = page.getByTestId('alarm-Test.High');
  await expect(row).toBeVisible();
  await expect(row).toHaveAttribute('data-state', 'active_unack');
  await expect(row).toContainText('Level high');
  await expect(row).toContainText(/High|Haute/); // priority is also written, not only coloured
  await expect(row).toContainText(/First out|Première alarme/);
  await expect(page.getByTestId('alarm-banner')).toContainText('1');
  await expect(page.getByTestId('alarm-badge-Test/Level')).toBeVisible();
  await expect(page.getByTestId('value-Test/Double')).toContainText('120'); // calculated tag

  await page.getByTestId('ack-Test.High').click();
  await expect(row).toHaveAttribute('data-state', 'active_ack');
  await expect(page.getByTestId('ack-Test.High')).toHaveCount(0);

  await write('Test/Level', 0);
  await expect(row).toHaveCount(0); // acknowledged + returned to normal
  await expect(page.getByTestId('alarm-table')).toContainText(
    /No active alarms|Aucune alarme active/,
  );
});

test('an alarm that returns before acknowledgement stays visible until acknowledged', async ({
  page,
}) => {
  await page.goto(`${FIXTURE}/`);
  await expect(page.getByTestId('link')).toHaveText(/Connected|Connecté/);
  await write('Test/Level', 95);
  await expect(page.getByTestId('alarm-Test.Critical')).toHaveAttribute(
    'data-state',
    'active_unack',
  );
  await write('Test/Level', 0);
  await expect(page.getByTestId('alarm-Test.Critical')).toHaveAttribute('data-state', 'rtn_unack');
  await page.getByTestId('ack-all').click();
  await expect(page.getByTestId('alarm-table')).toContainText(
    /No active alarms|Aucune alarme active/,
  );
});
