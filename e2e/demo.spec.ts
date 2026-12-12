import { expect, test } from '@playwright/test';

test('demo screen connects and shows live values', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto('/');
  await expect(page.getByTestId('link')).toHaveText(/Connected|Connecté/);
  await expect(page.getByTestId('screen')).toBeVisible();

  const level = page.getByTestId('value-Tank1/Level');
  await expect(level).toContainText(/\d/);
  await expect(level).not.toContainText('???');
  await expect(level).toContainText('%'); // unit comes from the tag configuration

  // The counter ticks every 2 s: the displayed value must change.
  const count = page.getByTestId('value-Conveyor1/Count');
  const first = await count.innerText();
  await expect.poll(async () => count.innerText(), { timeout: 8000 }).not.toBe(first);

  await expect(page.getByTestId('indicator-Pump1/Running')).toBeVisible();
  await expect(page.getByTestId('trend').first()).toBeVisible();
  expect(errors).toEqual([]);
});

test('kiosk mode hides the header; theme can be forced', async ({ page }) => {
  await page.goto('/?kiosk=1&theme=dark');
  await expect(page.getByTestId('screen')).toBeVisible();
  await expect(page.locator('header')).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
});

test('data turns bad on link loss and recovers after reconnection', async ({ page }) => {
  let allow = true;
  let first: { close(): void } | undefined;
  await page.routeWebSocket(/\/ws\/v1$/, (ws) => {
    if (!allow) {
      ws.close();
      return;
    }
    const server = ws.connectToServer();
    first ??= { close: () => ws.close() };
    void server;
  });
  await page.goto('/');
  const level = page.getByTestId('value-Tank1/Level');
  await expect(level).toContainText(/\d/);

  allow = false; // refuse new connections, then drop the live one
  first?.close();
  await expect(page.getByTestId('link')).toHaveText(/Disconnected|Déconnecté/);
  await expect(level).toContainText('???'); // never keep showing a possibly outdated number

  allow = true;
  await expect(page.getByTestId('link')).toHaveText(/Connected|Connecté/, { timeout: 15_000 });
  await expect(level).toContainText(/\d/);
  await expect(level).not.toContainText('???');
});

test('demo shows scaled and calculated values and an alarm table', async ({ page }) => {
  await page.goto('/');
  // scaled: raw 900–1500 mm/s shown as 0.9–1.5 m/s
  const speed = page.getByTestId('value-Conveyor1/Speed');
  await expect(speed).toContainText('m/s');
  const n = Number((await speed.innerText()).split(/\s/)[0]);
  expect(n).toBeGreaterThan(0.5);
  expect(n).toBeLessThan(2);
  // calculated: volume = level / 2
  await expect(page.getByTestId('value-Tank1/Volume')).toContainText('m3');
  await expect(page.getByTestId('alarm-table')).toBeVisible();
});

test('history is recorded in SQLite and served over REST', async ({ request }) => {
  // Tank1/Level is sampled every 2 s and flushed every second.
  await expect
    .poll(
      async () => {
        const r = await request.get('/api/v1/history?tag=Tank1/Level&from=-3600000');
        if (!r.ok()) return 0;
        return ((await r.json()) as { points: unknown[] }).points.length;
      },
      { timeout: 15_000 },
    )
    .toBeGreaterThanOrEqual(2);
  const st = (await (await request.get('/api/v1/storage')).json()) as {
    driver: string;
    sizeBytes: number;
  };
  expect(st.driver).toBe('sqlite');
  expect(st.sizeBytes).toBeGreaterThan(0);
});

test('diagnostics page shows the connection and its counters', async ({ page }) => {
  await page.goto('/');
  await page.getByTestId('menu-diagnostics').click();
  const row = page.getByTestId('diag-connections').locator('tbody tr').first();
  await expect(row).toHaveAttribute('data-state', 'connected');
  await expect(row).toContainText('simulator');
  await expect(page.getByTestId('diag-integrations')).toBeVisible();
  await page.getByRole('button', { name: /Back|Retour/ }).click();
  await expect(page.getByTestId('screen')).toBeVisible();
});
