const { test, expect } = require('@playwright/test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const fixture = readFileSync(join(__dirname, 'fixture.html'), 'utf8');
const script = readFileSync(join(__dirname, '../duocards-auto-import.user.js'), 'utf8');
const panel = '#ihoru-duocards-auto-import';

async function start(page, query = '', path = '/library/edit') {
  await page.route('https://app.duocards.com/**', route => route.fulfill({ contentType:'text/html', body:fixture }));
  await page.goto('https://app.duocards.com' + path + query);
  await page.addScriptTag({ content: script });
}

test('existing set imports start after client-side navigation', async ({ page }) => {
  await start(page, '?single&ln=ru', '/library/en');
  await expect(page.locator(panel)).toBeHidden();
  await page.evaluate(() => history.pushState({}, '', '/library/s/example-set?ln=ru'));
  await expect(page.locator(panel)).toContainText('Import finished', { timeout: 4000 });
  await expect(page.locator(panel)).toContainText('1/1 Added: calm - peaceful');
  await expect(page.locator('#events')).toHaveText('{"saves":1,"resets":0,"skips":0}');
  const link = await page.getByRole('link', { name: 'Report a bug' }).getAttribute('href');
  expect(new URL(link).searchParams.get('page')).toBe('app.duocards.com/library/s/[set omitted]');
  expect(link).not.toContain('example-set');
});

test('existing set imports skip cards already in the set', async ({ page }) => {
  const dialogs = [];
  page.on('dialog', async dialog => { dialogs.push(dialog.message()); await dialog.dismiss(); });
  await start(page, '?single&existing&ln=ru', '/library/s/example-set/');
  await expect(page.locator(panel)).toContainText('Import finished');
  await expect(page.locator(panel)).toContainText('1/1 Already in set: calm');
  await expect(page.locator('#events')).toHaveText('{"saves":1,"resets":0,"skips":1}');
  expect(dialogs).toEqual([]);
});

test('ordinary card editing in an existing set stays manual', async ({ page }) => {
  await start(page, '?single&edit-card', '/library/s/example-set');
  await expect(page.locator(panel)).toContainText('Idle — no import');
  await expect(page.locator('#events')).toHaveText('{"saves":0,"resets":0,"skips":0}');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.locator('#events')).toHaveText('{"saves":1,"resets":0,"skips":0}');
});

test('delayed picture/example, normal save and final duplicate with brief toast', async ({ page }) => {
  await start(page, '?delay');
  await expect(page.locator(panel)).toContainText('Waiting for picture and example');
  await expect(page.locator(panel)).toContainText('Waiting for example');
  await expect(page.locator(panel)).toContainText('Import finished', { timeout:12000 });
  await expect(page.locator(panel)).toContainText('1/2 Added: calm - peaceful');
  await expect(page.locator(panel)).toContainText('2/2 Progress reset: steady');
  await expect(page.locator(panel)).toContainText('1 added · 1 progress resets');
  await expect(page.locator('#events')).toHaveText('{"saves":1,"resets":1,"skips":1}');
});

test('manual Skip during a pending save never logs Added', async ({ page }) => {
  await start(page, '?hold');
  await expect(page.locator('#events')).toContainText('"saves":1');
  await page.getByRole('button', { name:'Skip', exact:true }).click();
  await expect(page.locator(panel)).toContainText('Paused — manual interaction');
  await expect(page.locator(panel)).not.toContainText('Added:');
  await expect(page.locator(panel)).toContainText('0 added · 0 progress resets');
  await expect(page.locator('#events')).toHaveText('{"saves":1,"resets":0,"skips":1}');
});

test('manual field edits invalidate pending confirmation', async ({ page }) => {
  await start(page, '?hold');
  await expect(page.locator('#events')).toContainText('"saves":1');
  await page.getByLabel('Word', { exact:true }).fill('edited word');
  await expect(page.locator(panel)).toContainText('Paused — manual interaction');
  await expect(page.locator(panel)).not.toContainText('Added:');
});

test('final normal save, version display, collapse, copy and clear', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await start(page, '?single');
  await expect(page.locator(panel)).toContainText('v1.1.3');
  await expect(page.locator(panel)).toContainText('Import finished');
  await expect(page.locator(panel)).toContainText('1/1 Added: calm - peaceful');
  await page.getByRole('button', { name:'Collapse log' }).click();
  await expect(page.locator(panel + ' [role="log"]')).toBeHidden();
  await page.getByRole('button', { name:'Copy log' }).click();
  await expect(page.locator(panel)).toContainText('Log copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('1/1 Added: calm - peaceful');
  await page.getByRole('button', { name:'Expand log' }).click();
  await page.getByRole('button', { name:'Clear log' }).click();
  await expect(page.locator(panel + ' [role="log"]')).toBeEmpty();
  await expect(page.locator(panel)).toContainText('1 added · 0 progress resets');
});

test('real errors pause and never report a successful save', async ({ page }) => {
  await start(page, '?single&error');
  await expect(page.locator(panel)).toContainText('Network error');
  await expect(page.locator(panel)).not.toContainText('Added:');
  await expect(page.locator('#events')).toHaveText('{"saves":1,"resets":0,"skips":0}');
});


test('panel report link prefills the template without page query data', async ({ page }) => {
  await page.addInitScript(() => { window.GM_info = { scriptHandler: 'Tampermonkey', version: '5.5' }; });
  await start(page, '?hold&private=secret');
  const link = page.getByRole('link', { name: 'Report a bug' });
  await expect(link).toBeVisible();
  const url = new URL(await link.getAttribute('href'));
  expect(url.pathname).toBe('/ihoru/userscripts/issues/new');
  expect(url.searchParams.get('template')).toBe('bug_report.yml');
  expect(url.searchParams.get('script')).toBe('DuoCards Auto Import 1.1.3');
  expect(url.searchParams.get('environment')).toContain('Tampermonkey 5.5');
  expect(url.searchParams.get('page')).toBe('app.duocards.com/library/edit');
  expect(url.href).not.toContain('secret');
  await expect(link).toHaveAttribute('target', '_blank');
});


for (const mode of ['', '&advance', '&empty']) {
  test(`already-in-set native alert continues ${mode || 'unchanged row'}`, async ({ page }) => {
    const dialogs = [];
    page.on('dialog', async dialog => { dialogs.push(dialog.message()); await dialog.dismiss(); });
    await start(page, '?single&existing' + mode);
    await expect(page.locator(panel)).toContainText('Import finished');
    await expect(page.locator(panel)).toContainText('1/1 Already in set: calm');
    await expect(page.locator(panel)).toContainText('0 added · 0 progress resets · 1 already in set');
    await expect(page.locator('#events')).toHaveText(JSON.stringify({saves:1,resets:0,skips:mode === '&advance' ? 0 : 1}));
    expect(dialogs).toEqual([]);
  });
}
test('unknown native alerts are preserved and pause automation', async ({ page }) => {
  const dialogs = [];
  page.on('dialog', async dialog => { dialogs.push(dialog.message()); await dialog.dismiss(); });
  await start(page, '?single&native-error');
  await expect(page.locator(panel)).toContainText('Browser alert requires acknowledgement');
  expect(dialogs).toEqual(['Unexpected warning']);
  await expect(page.locator(panel)).not.toContainText('Added:');
});

test('the same alert stays native on main-card imports', async ({ page }) => {
  const dialogs = [];
  page.on('dialog', async dialog => { dialogs.push(dialog.message()); await dialog.dismiss(); });
  await page.route('https://app.duocards.com/**', route => route.fulfill({contentType:'text/html', body:fixture}));
  await page.goto('https://app.duocards.com/main/card?single&existing');
  await page.addScriptTag({content:script});
  await expect(page.locator(panel)).toContainText('Browser alert requires acknowledgement');
  expect(dialogs).toEqual(["That's already in the set."]);
  await expect(page.locator('#events')).toHaveText('{"saves":1,"resets":0,"skips":0}');
});
test('manual library saves retain the native alert while paused', async ({ page }) => {
  const dialogs = [];
  page.on('dialog', async dialog => { dialogs.push(dialog.message()); await dialog.dismiss(); });
  await start(page, '?single&existing&delay');
  await page.getByRole('button', {name:'Pause', exact:true}).click();
  await page.getByRole('button', {name:'Save', exact:true}).click();
  await expect(page.locator(panel)).toContainText('Browser alert requires acknowledgement');
  expect(dialogs).toEqual(["That's already in the set."]);
  await expect(page.locator(panel)).not.toContainText('Already in set:');
});
