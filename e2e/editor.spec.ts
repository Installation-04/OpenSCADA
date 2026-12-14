import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

// The editor works on a throw-away screen of the fixture project (second port).
const FIXTURE = `http://127.0.0.1:${process.env.OPENSCADA_E2E_FIXTURE_PORT ?? 18082}`;
const NAME = 'zz-editor-e2e';
const FILE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  'fixture/screens',
  `${NAME}.json`,
);

test.beforeEach(async () => {
  await fetch(`${FIXTURE}/api/v1/screens/${NAME}`, { method: 'DELETE' });
});
test.afterAll(async () => {
  await fetch(`${FIXTURE}/api/v1/screens/${NAME}`, { method: 'DELETE' });
});

test('build a screen in the editor: add, move, resize, bind a tag, save, reload, run it', async ({
  page,
}) => {
  await page.goto(`${FIXTURE}/`);
  await expect(page.getByTestId('link')).toHaveText(/Connected|Connecté/);
  await page.getByTestId('edit-button').click();
  await expect(page.getByTestId('editor')).toBeVisible();

  // new screen
  await page.getByTestId('new-screen').click();
  await page.getByTestId('new-screen-name').fill(NAME);
  await page.getByTestId('new-screen-create').click();
  await expect(page.getByTestId('dirty')).toBeVisible();

  // add a value widget from the palette (click) and a trend by drag and drop
  await page.getByTestId('palette-value').click();
  const w = page.getByTestId('ew-value-1');
  await expect(w).toBeVisible();
  await expect(w).toHaveAttribute('data-selected', 'true');
  await page.getByTestId('palette-indicator').dragTo(page.getByTestId('editor-screen'), {
    targetPosition: { x: 400, y: 300 },
  });
  await expect(page.getByTestId('ew-indicator-1')).toBeVisible();

  // bind the value to a tag and set its label (properties panel)
  await page.getByTestId('ew-value-1').click();
  await page.getByTestId('prop-tag').fill('Test/Level');
  await page.getByTestId('prop-tag').blur();
  await page.getByTestId('prop-label').fill('Niveau');
  await page.getByTestId('prop-label').blur();

  // an unknown tag is flagged right away
  await page.getByTestId('prop-tag').fill('Nope/Nope');
  await page.getByTestId('prop-tag').blur();
  await expect(page.locator('.field .err')).toContainText('Nope/Nope');
  await page.getByTestId('prop-tag').fill('Test/Level');
  await page.getByTestId('prop-tag').blur();
  await expect(page.locator('.field .err')).toHaveCount(0);

  // drag the widget with the mouse and check the position changed (grid 10)
  const x0 = Number(await page.getByTestId('geom-x').inputValue());
  const box = (await w.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 80, box.y + box.height / 2 + 40, { steps: 5 });
  await page.mouse.up();
  const x1 = Number(await page.getByTestId('geom-x').inputValue());
  expect(x1).toBeGreaterThan(x0);
  expect(x1 % 10).toBe(0);

  // resize with the south-east handle
  const w0 = Number(await page.getByTestId('geom-w').inputValue());
  const h = (await page.getByTestId('handle-se').boundingBox())!;
  await page.mouse.move(h.x + 5, h.y + 5);
  await page.mouse.down();
  await page.mouse.move(h.x + 5 + 60, h.y + 5 + 30, { steps: 5 });
  await page.mouse.up();
  expect(Number(await page.getByTestId('geom-w').inputValue())).toBeGreaterThan(w0);

  // undo then redo the resize (the selection survives)
  const w1 = Number(await page.getByTestId('geom-w').inputValue());
  await page.getByTestId('undo').click();
  await expect(page.getByTestId('geom-w')).toHaveValue(String(w0));
  await page.getByTestId('redo').click();
  await expect(page.getByTestId('geom-w')).toHaveValue(String(w1));

  // save → file on disk, valid JSON
  await page.getByTestId('save').click();
  await expect(page.getByTestId('editor-status')).toContainText(/Saved|Enregistré/);
  await expect(page.getByTestId('dirty')).toHaveCount(0);
  expect(existsSync(FILE)).toBe(true);
  const saved = JSON.parse(readFileSync(FILE, 'utf8'));
  expect(saved.name).toBe(NAME);
  expect(saved.widgets.map((x: { type: string }) => x.type).sort()).toEqual(['indicator', 'value']);
  const v = saved.widgets.find((x: { type: string }) => x.type === 'value');
  expect(v.props).toEqual({ tag: 'Test/Level', label: 'Niveau' });

  // reload: the edited screen is served and runs with live data
  await page.goto(`${FIXTURE}/?screen=${NAME}`);
  await expect(page.getByTestId('value-Test/Level')).toBeVisible();
  await expect(page.getByTestId('value-Test/Level')).not.toContainText('???');
});

test('JSON tab: server-side validation errors are shown and nothing is written', async ({
  page,
}) => {
  await page.goto(`${FIXTURE}/?edit=1`);
  await expect(page.getByTestId('editor')).toBeVisible();
  await page.getByTestId('new-screen').click();
  await page.getByTestId('new-screen-name').fill(NAME);
  await page.getByTestId('new-screen-create').click();
  await page.getByTestId('tab-toggle').click();
  const doc = {
    schema: 'openscada/screen/v1',
    name: NAME,
    width: 500,
    height: 300,
    widgets: [{ id: 'a', type: 'value', x: 0, y: 0, w: 100, h: 50, props: { tag: 'Unknown/Tag' } }],
  };
  await page.getByTestId('json-text').fill(JSON.stringify(doc));
  await page.getByTestId('apply-json').click();
  await page.getByTestId('save').click();
  await expect(page.getByTestId('editor-errors')).toContainText('unknown tag "Unknown/Tag"');
  expect(existsSync(FILE)).toBe(false);
});
