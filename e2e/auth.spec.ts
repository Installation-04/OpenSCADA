import { expect, test, type Page } from '@playwright/test';

// Fixture project with `auth.mode: local` (third server, see playwright.config.ts).
const URL = `http://127.0.0.1:${process.env.OPENSCADA_E2E_AUTH_PORT ?? 18083}`;
const PW = 'e2e user password';
const ADMIN = { username: 'root', password: 'e2e admin password' };

async function adminCookie(): Promise<string> {
  const r = await fetch(`${URL}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(ADMIN),
  });
  expect(r.status).toBe(200);
  return r.headers.getSetCookie()[0]!.split(';')[0]!;
}

test.beforeAll(async () => {
  const cookie = await adminCookie();
  for (const [name, role] of [
    ['vera', 'viewer'],
    ['olga', 'operator'],
    ['enzo', 'engineer'],
  ]) {
    // 422 when the user already exists (reused server): fine
    await fetch(`${URL}/api/v1/users`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ name, password: PW, role }),
    });
    await fetch(`${URL}/api/v1/users/${name}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ role, disabled: false }),
    });
  }
});

async function login(page: Page, user: string, password = PW) {
  await page.goto(`${URL}/`);
  await page.getByTestId('login-user').fill(user);
  await page.getByTestId('login-password').fill(password);
  await page.getByTestId('login-submit').click();
}

test('the login is shown first; wrong passwords are refused; sign out returns to it', async ({
  page,
}) => {
  await page.goto(`${URL}/`);
  await expect(page.getByTestId('login-user')).toBeVisible();
  await expect(page.getByTestId('screen')).toHaveCount(0); // nothing of the project is shown

  await login(page, 'olga', 'not the password!');
  await expect(page.getByTestId('login-error')).toBeVisible();
  await expect(page.getByTestId('screen')).toHaveCount(0);

  await login(page, 'olga');
  await expect(page.getByTestId('whoami')).toContainText(/olga/);
  await expect(page.getByTestId('screen')).toBeVisible();
  await expect(page.getByTestId('link')).toHaveText(/Connected|Connecté/);

  // the session survives a reload (HttpOnly cookie), and ends on sign out
  await page.reload();
  await expect(page.getByTestId('whoami')).toBeVisible();
  await page.getByTestId('logout').click();
  await expect(page.getByTestId('login-user')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('login-user')).toBeVisible();
});

test('a viewer can look but not act', async ({ page }) => {
  await login(page, 'vera');
  await expect(page.getByTestId('screen')).toBeVisible();
  await expect(page.getByTestId('setpoint-write-Test/Level')).toBeDisabled();
  await expect(page.getByTestId('setpoint-input-Test/Level')).toBeDisabled();
  await expect(page.getByTestId('button-Test/Critical-true').locator('button')).toBeDisabled();
  await expect(page.getByTestId('edit-button')).toHaveCount(0);
  await expect(page.getByTestId('menu-users')).toHaveCount(0);
  // the server enforces it even if someone bypasses the UI
  const cookie = (await page.context().cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
  const r = await fetch(`${URL}/api/v1/write`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ tag: 'Test/Level', value: 10 }),
  });
  expect(r.status).toBe(403);
});

test('an operator writes a setpoint; engineer-only tags stay locked; critical commands need confirmation', async ({
  page,
}) => {
  await login(page, 'olga');
  await expect(page.getByTestId('screen')).toBeVisible();
  await expect(page.getByTestId('edit-button')).toHaveCount(0);

  // plain setpoint → alarm appears, operator can acknowledge it
  await page.getByTestId('setpoint-input-Test/Level').fill('60');
  await page.getByTestId('setpoint-write-Test/Level').click();
  await expect(page.getByTestId('value-Test/Level')).toContainText('60');
  const alarm = page.getByTestId('alarm-Test.High');
  await expect(alarm).toBeVisible();
  await page.getByTestId('ack-Test.High').click();
  await expect(alarm).toHaveAttribute('data-state', 'active_ack');

  // out of range is refused by the server and the reason is shown
  await page.getByTestId('setpoint-input-Test/Level').fill('500');
  await page.getByTestId('setpoint-write-Test/Level').click();
  await expect(page.getByRole('alert').first()).toContainText(/maximum/i);
  await page.getByTestId('setpoint-input-Test/Level').fill('0');
  await page.getByTestId('setpoint-write-Test/Level').click();

  // engineer-only tag: locked for an operator
  await expect(page.getByTestId('setpoint-write-Test/EngOnly')).toBeDisabled();

  // critical command: dismissing the confirmation does nothing, accepting executes it
  const crit = page.getByTestId('indicator-Test/Critical');
  await expect(crit).toHaveAttribute('data-on', 'false');
  page.once('dialog', (d) => void d.dismiss());
  await page.getByTestId('button-Test/Critical-true').locator('button').click();
  await page.waitForTimeout(300);
  await expect(crit).toHaveAttribute('data-on', 'false');
  let asked = '';
  page.once('dialog', (d) => {
    asked = d.message();
    void d.accept();
  });
  await page.getByTestId('button-Test/Critical-true').locator('button').click();
  await expect(crit).toHaveAttribute('data-on', 'true');
  expect(asked).toContain('start the critical process');
});

test('an engineer gets the editor and the engineer-only setpoint, not the administration', async ({
  page,
}) => {
  await login(page, 'enzo');
  await expect(page.getByTestId('edit-button')).toBeVisible();
  await page.getByTestId('setpoint-input-Test/EngOnly').fill('7');
  await page.getByTestId('setpoint-write-Test/EngOnly').click();
  await expect(page.getByTestId('setpoint-reading-Test/EngOnly')).toContainText('7');
  await expect(page.getByTestId('menu-users')).toHaveCount(0);
  await expect(page.getByTestId('menu-audit')).toHaveCount(0);
});

test('an administrator manages users and reads the audit trail; a disabled user is signed out', async ({
  page,
  browser,
}) => {
  // a second browser signed in as a user who will be disabled
  const ctx = await browser.newContext();
  const victim = await ctx.newPage();
  await login(victim, 'olga');
  await expect(victim.getByTestId('screen')).toBeVisible();

  await login(page, ADMIN.username, ADMIN.password);
  await page.getByTestId('menu-users').click();
  await expect(page.getByTestId('user-olga')).toBeVisible();

  // add a user from the UI, with a policy check
  await page.getByTestId('new-user-name').fill('newbie');
  await page.getByTestId('new-user-password').fill('short');
  await page.getByTestId('new-user-add').click();
  await expect(page.getByTestId('users-error')).toContainText(/at least 10/);
  await page.getByTestId('new-user-password').fill('a long enough pass');
  await page.getByTestId('new-user-add').click();
  await expect(page.getByTestId('user-newbie')).toBeVisible();

  // disable olga: her open session ends at her next action
  await page
    .getByTestId('user-olga')
    .getByRole('button', { name: /Disable|Désactiver/ })
    .click();
  await victim.getByTestId('setpoint-input-Test/Level').fill('5');
  await victim.getByTestId('setpoint-write-Test/Level').click();
  await expect(victim.getByTestId('login-user')).toBeVisible({ timeout: 15_000 });
  await page
    .getByTestId('user-olga')
    .getByRole('button', { name: /Enable|Activer/ })
    .click();
  await ctx.close();

  // audit trail
  await page.getByRole('button', { name: /Back|Retour/ }).click();
  await page.getByTestId('menu-audit').click();
  const table = page.getByTestId('audit-table');
  await expect(table.locator('tr[data-action="login"]').first()).toBeVisible();
  await expect(table.locator('tr[data-action="write"]').first()).toBeVisible();
  await expect(table.locator('tr[data-action="login_failed"]').first()).toBeVisible();
  await expect(table.locator('tr[data-action="user_add"]').first()).toBeVisible();
  await expect(table).not.toContainText('a long enough pass');
});

test('the password can be changed from the UI', async ({ page }) => {
  await login(page, 'vera');
  await page.getByTestId('menu-password').click();
  await page.getByTestId('pw-current').fill(PW);
  await page.getByTestId('pw-new').fill('a different long pass');
  await page.getByTestId('pw-again').fill('a different long pass');
  await page
    .getByRole('button', { name: /Change password|Changer le mot de passe/ })
    .last()
    .click();
  await expect(page.getByTestId('pw-msg')).toContainText(/changed|modifié/);
  // restore it for the other tests
  await page.getByTestId('pw-current').fill('a different long pass');
  await page.getByTestId('pw-new').fill(PW);
  await page.getByTestId('pw-again').fill(PW);
  await page
    .getByRole('button', { name: /Change password|Changer le mot de passe/ })
    .last()
    .click();
  await expect(page.getByTestId('pw-msg')).toContainText(/changed|modifié/);
});
