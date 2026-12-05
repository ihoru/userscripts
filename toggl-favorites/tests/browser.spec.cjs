// Run with: npm run test:browser -- toggl-favorites/tests/browser.spec.cjs
const { test, expect } = require('@playwright/test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const SOURCE = path.join(__dirname, '..', 'toggl-favorites.user.js');
const NOW = Date.parse('2026-12-05T11:30:00.000Z');
const DAY = 86400000;

function entry(id, start, description, extra = {}) {
  return { id, workspace_id: 1, project_id: 1, task_id: null, description,
    billable: false, tag_ids: [], duration: 60, start: new Date(start).toISOString(), ...extra };
}
const catalog = {
  id: 42, default_workspace_id: 1, workspaces: [{ id: 1, name: 'Workspace A' }, { id: 2, name: 'Workspace B' }],
  projects: [
    { id: 1, workspace_id: 1, name: 'Red project', color: '#a72e36' },
    { id: 2, workspace_id: 1, name: 'Light project', color: '#fcf4bc' },
    { id: 1, workspace_id: 2, name: 'Other project', color: '#206cbc' },
  ],
  tasks: [{ id: 7, project_id: 1, name: 'Task 7', active: true }],
  tags: [{ id: 10, workspace_id: 1, name: 'one' }, { id: 11, workspace_id: 1, name: 'two' }],
};
const favorite = (id, description, project_id, project_color) => ({
  id, workspace_id: 1, project_id, project_color, description, task_id: null,
  tag_ids: [], tags: [], billable: false,
});

async function fixture(context, { history, current = null, favorites = [], failAt = 0, errorCode = 402, projectList = [], malformed = false, quotaAt = 0, panelWidth, manager = {scriptHandler: 'Tampermonkey', version: '5.5'}, mutations = null }) {
  const page = await context.newPage();
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.route('https://track.toggl.com/**', r => r.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><html><head><title>Timer fixture</title></head><body><div id="root" style="width:100%;height:100vh"><input aria-label="native timer"><main>Timer list</main></div></body></html>',
  }));
  await page.goto('https://track.toggl.com/timer');
  await page.clock.install({ time: new Date(NOW - 1000) });
  await page.clock.pauseAt(new Date(NOW));
  await page.evaluate(({ history, current, favorites, failAt, errorCode, projectList, malformed, quotaAt, catalog, panelWidth, manager, mutations }) => {
    window.mockRequests = [];
    window.mockStorage = { token: 'test-only-token', account: '42', lists: { 42: favorites } };
    window.mockWidths = { 'toggl-local-favorites-panel-width': panelWidth };
    window.GM_info = manager;
    window.GM_getValue = (key, fallback) => structuredClone(key === 'toggl-local-favorites-v1' ? window.mockStorage : window.mockWidths[key] ?? fallback);
    window.GM_setValue = (key, data) => {
      if (key === 'toggl-local-favorites-v1') window.mockStorage = structuredClone(data);
      else window.mockWidths[key] = structuredClone(data);
    };
    let historyCalls = 0;
    window.GM_xmlhttpRequest = req => {
      const url = new URL(req.url);
      window.mockRequests.push({ path: url.pathname, query: Object.fromEntries(url.searchParams), method: req.method, time: performance.now(),
        ...(req.data ? { body: JSON.parse(req.data) } : {}) });
      if (mutations) sessionStorage.setItem('fixture-requests', JSON.stringify(window.mockRequests));
      const respond = (response, status = 200, responseHeaders = '') => {
        queueMicrotask(() => req.onload({ status, responseText: JSON.stringify(response), responseHeaders }));
      };
      if (mutations && req.method === 'PATCH' && /\/workspaces\/\d+\/time_entries\/\d+\/stop$/.test(url.pathname))
        return respond({ id: current.id }, mutations.stopStatus ?? 200);
      if (mutations && req.method === 'POST' && /\/workspaces\/\d+\/time_entries$/.test(url.pathname))
        return respond({ id: 8765 }, mutations.createStatus ?? 200);
      if (req.method !== 'GET') throw Error('Mutation is not expected in this fixture');
      if (url.pathname.endsWith('/me/time_entries/current')) {
        if (mutations?.currentDelay) return setTimeout(() => respond(current), mutations.currentDelay);
        return respond(current);
      }
      if (url.pathname.endsWith('/me/time_entries')) {
        historyCalls++;
        if (malformed) return respond({ unexpected: [] });
        if (historyCalls === failAt) return respond({}, errorCode,
          errorCode === 429 ? 'Retry-After: 20\r\n' : 'X-Toggl-Quota-Resets-In: 20\r\n');
        const from = Date.parse(url.searchParams.get('start_date')), to = Date.parse(url.searchParams.get('end_date'));
        const result = history.filter(e => Date.parse(e.start) >= from && Date.parse(e.start) <= to)
          .sort((a, b) => Date.parse(b.start) - Date.parse(a.start)).slice(0, 1000);
        const headers = historyCalls === quotaAt ? 'X-Toggl-Quota-Remaining: 0\r\nX-Toggl-Quota-Resets-In: 20\r\n' : '';
        // Exercise both documented array form and items/data envelopes.
        return respond(historyCalls % 2 ? result : { data: { items: result } }, 200, headers);
      }
      if (url.pathname.endsWith('/me/projects')) return respond(projectList);
      if (url.pathname.endsWith('/me')) return respond(catalog);
      throw Error('Unexpected endpoint ' + url.pathname);
    };
  }, { history, current, favorites, failAt, errorCode, projectList, malformed, quotaAt, catalog, panelWidth, manager, mutations });
  await page.addScriptTag({ path: SOURCE });
  return page;
}
const menuButton = page => page.getByRole('button', { name: 'Favorites menu' });
const menuItem = (page, name) => page.getByRole('button', { name, exact: true });
async function selectMenu(page, name) {
  if (await menuButton(page).getAttribute('aria-expanded') !== 'true') await menuButton(page).click();
  await menuItem(page, name).click();
}
async function importRecent(page, ms = 20000) {
  await selectMenu(page, 'Import recent');
  await page.clock.runFor(ms);
}
async function rows(page) {
  await page.locator('.import-row').first().waitFor();
  return page.locator('.import-row').evaluateAll(nodes => nodes.map(n => ({
    name: n.querySelector('.name-text').textContent,
    uses: Number.parseInt(n.querySelector('.usage-count').textContent),
    color: getComputedStyle(n.querySelector('.dot')).backgroundColor,
  })));
}
async function saved(page) {
  return page.locator('.favorite').evaluateAll(nodes => nodes.map(n => ({
    id: n.dataset.id, key: n.querySelector('kbd').textContent,
    color: getComputedStyle(n.querySelector('.dot')).backgroundColor,
  })));
}
const requests = page => page.evaluate(() => window.mockRequests);
const historyRequests = req => req.filter(r => r.path.endsWith('/me/time_entries'));
function assertPacing(req) {
  for (let i = 1; i < req.length; i++) assert.ok(req[i].time - req[i - 1].time >= 1000, 'API requests spaced >=1s');
}

test('version and favicon metadata preserve script identity and storage key', () => {
  const source = fs.readFileSync(SOURCE, 'utf8');
  assert.match(source, /@version\s+0\.3\.2/);
  assert.match(source, /@icon\s+https:\/\/track\.toggl\.com\/favicon\.ico/);
  assert.match(source, /@namespace\s+local\.toggl\.favorites/);
  assert.match(source, /toggl-local-favorites-v1/);
});

test('all 30 days across capped windows, overlap/current dedup, counts, tie-breaks, colors, stable favorites', async ({ context }) => {
  const history = [];
  const add = (start, description, extra) => history.push(entry(history.length + 1, start, description, extra));
  for (let i = 0; i < 1200; i++) add(NOW - 30 * DAY + i * 600000, 'Frequent old');
  for (let i = 0; i < 1100; i++) add(NOW - 14 * DAY + i * 600000, 'Frequent new', { project_id: 2 });
  add(NOW - 15 * DAY, 'At split seam');
  for (let i = 0; i < 3; i++) {
    add(NOW - 20 * DAY + i * 1000, 'Tie older');
    add(NOW - 2 * DAY + i * 1000, 'Tie newer');
  }
  add(NOW - 30 * DAY - 1, 'Too old');
  add(NOW + 1, 'Future');
  add(NOW, 'Exact end');
  add(NOW - DAY, 'No project', { project_id: null, project_color: '#ff0000' });
  add(NOW - DAY, '', { project_id: null });
  add(NOW - DAY, 'Archived', { project_id: 9 });
  add(NOW - DAY, 'Meta only', { project_id: 8, project_name: 'Old project', project_color: '#5024a5' });
  add(NOW - 1000, 'Active', { project_id: 2, duration: -1 });
  const current = history.at(-1);
  const favorites = [favorite('b', 'Second chronologically', 2, '#000000'), favorite('a', 'First chronologically', 1, ''), favorite('n', 'No project favorite', null, '#ff0000')];
  const page = await fixture(context, { history, current, favorites,
    projectList: [{ id: 9, workspace_id: 1, name: 'Archived project', color: '#23a960', active: false }] });
  await importRecent(page);
  const data = await rows(page);
  assert.deepEqual(data.slice(0, 4).map(r => [r.name, r.uses]), [
    ['Frequent old', 1200], ['Frequent new', 1100], ['Tie newer', 3], ['Tie older', 3],
  ]);
  assert.equal(data.find(r => r.name === 'At split seam').uses, 1);
  assert.equal(data.find(r => r.name === 'Active').uses, 1);
  assert.equal(data.find(r => r.name === 'Exact end').uses, 1);
  assert.equal(data.find(r => r.name === 'Untitled timer').uses, 1);
  assert.ok(!data.some(r => ['Too old', 'Future'].includes(r.name)));
  assert.equal(data.reduce((sum, row) => sum + row.uses, 0), history.length - 2);
  assert.equal(data.find(r => r.name === 'Frequent old').color, 'rgb(167, 46, 54)');
  assert.equal(data.find(r => r.name === 'Frequent new').color, 'rgb(252, 244, 188)');
  assert.equal(data.find(r => r.name === 'Archived').color, 'rgb(35, 169, 96)');
  assert.equal(data.find(r => r.name === 'Meta only').color, 'rgb(80, 36, 165)');
  assert.equal(data.find(r => r.name === 'No project').color, 'rgb(141, 130, 147)');
  assert.deepEqual(await saved(page), [
    { id: 'b', key: '0', color: 'rgb(252, 244, 188)' },
    { id: 'a', key: '1', color: 'rgb(167, 46, 54)' },
    { id: 'n', key: '2', color: 'rgb(141, 130, 147)' },
  ]);
  await page.emulateMedia({ colorScheme: 'dark' });
  const dark = await rows(page);
  assert.equal(dark[0].color, data[0].color);
  assert.equal(dark.find(r => r.name === 'No project').color, 'rgb(167, 155, 173)');
  assert.equal((await saved(page))[2].color, 'rgb(167, 155, 173)');
  // Import a historical project with a missing catalog record but API metadata.
  await page.getByRole('button', { name: 'Add Meta only · 1 use' }).click();
  assert.ok(await page.getByRole('button', { name: 'Already added Meta only · 1 use' }).isDisabled());
  assert.equal(await page.locator('form.editor').count(), 0);
  assert.deepEqual((await saved(page)).map(r => r.key), ['0', '1', '2', '3']);
  assert.deepEqual((await saved(page)).slice(0, 3).map(r => r.id), ['b', 'a', 'n']);
  assert.equal((await saved(page))[3].color, 'rgb(80, 36, 165)');
  const req = await requests(page), ranges = historyRequests(req);
  assert.ok(ranges.length > 3);
  assert.equal(ranges[0].query.start_date, new Date(NOW - 30 * DAY - 1).toISOString());
  assert.equal(ranges[0].query.end_date, new Date(NOW + 1).toISOString());
  assert.ok(ranges.every(r => r.query.meta === 'true' && !('page' in r.query)));
  assert.ok(req.some(r => r.path.endsWith('/me/projects') && r.query.include_archived === 'true'));
  assertPacing(req);
});

test('all six preset dimensions, alias IDs, tags normalized as unordered sets, fresh project catalog wins', async ({ context }) => {
  const base = { task_id: 7, tag_ids: [10, 11], project_color: '#000000' };
  const history = [
    entry(1, NOW - 10000, 'Preset', base),
    entry(2, NOW - 9000, 'Preset', { ...base, tag_ids: [11, 10, 10] }),
    entry(3, NOW - 8000, 'Preset', { workspace_id: undefined, wid: '1', project_id: undefined, pid: '1', task_id: undefined, tid: '7', tags: ['two', 'one'], tag_ids: [] }),
    entry(4, NOW - 7000, 'Preset', { ...base, workspace_id: 2 }),
    entry(5, NOW - 6000, 'Preset', { ...base, project_id: 2 }),
    entry(6, NOW - 5000, 'Preset', { ...base, task_id: null }),
    entry(7, NOW - 4000, 'Preset', { ...base, tag_ids: [10] }),
    entry(8, NOW - 3000, 'Preset', { ...base, billable: true }),
    entry(9, NOW - 2000, 'Preset different', base),
  ];
  const page = await fixture(context, { history, current: entry(10, NOW - 31 * DAY, 'Current too old') });
  await importRecent(page);
  const data = await rows(page);
  assert.equal(data.length, 7);
  assert.deepEqual(data[0], { name: 'Preset', uses: 3, color: 'rgb(167, 46, 54)' });
  assert.equal(data[1].name, 'Preset different');
  assert.ok(data.slice(1).every(r => r.uses === 1));
  assert.ok(data.some(r => r.color === 'rgb(32, 108, 188)'));
  assert.equal(historyRequests(await requests(page)).length, 1);
});

for (const [name, config] of [
  ['402 quota', { failAt: 3, errorCode: 402 }],
  ['429 throttle', { failAt: 3, errorCode: 429 }],
  ['remaining quota header', { quotaAt: 2 }],
]) {
  test(name + ': no partial results, wait, then resume pending windows without duplicate counts', async ({ context }) => {
    const history = Array.from({ length: 1300 }, (_, i) => entry(i + 1, NOW - 30 * DAY + Math.floor(i * (30 * DAY - 1) / 1300), 'One preset'));
    const page = await fixture(context, { history, ...config });
    await importRecent(page, 6000);
    assert.match(await page.locator('.status').textContent(), /resume the same 30-day window/i);
    assert.equal(await page.locator('.import-row').count(), 0);
    const first = await requests(page);
    await importRecent(page, 1000);
    assert.equal((await requests(page)).length, first.length, 'no API call before cooldown ends');
    await page.clock.runFor(22000);
    await importRecent(page, 6000);
    assert.equal((await rows(page))[0].uses, 1300);
    const req = await requests(page), ranges = historyRequests(req);
    assert.equal(req.filter(r => r.path.endsWith('/me')).length, 1, 'catalog not fetched again');
    assert.equal(ranges.length, config.quotaAt ? 3 : 4);
    if (config.failAt) assert.deepEqual(ranges[3].query, ranges[2].query, 'resume failed window exactly');
  });
}
test('malformed response is an error, not an empty successful import', async ({ context }) => {
  const page = await fixture(context, { history: [], malformed: true });
  await importRecent(page, 4000);
  assert.match(await page.locator('.status').textContent(), /Unexpected Toggl list response/);
  assert.equal(await page.locator('.import-row').count(), 0);
});

test('refresh colors independently of history and keep existing order and shortcuts', async ({ context }) => {
  const favorites = [favorite('a', 'A', 1, '#000000'), favorite('b', 'B', 2, ''), favorite('c', 'C', null, '#ff0000')];
  const page = await fixture(context, { history: [], favorites, projectList: catalog.projects });
  await selectMenu(page, 'Update colors');
  await page.clock.runFor(2000);
  assert.deepEqual((await saved(page)).map(f => [f.id, f.key, f.color]), [
    ['a', '0', 'rgb(167, 46, 54)'], ['b', '1', 'rgb(252, 244, 188)'], ['c', '2', 'rgb(141, 130, 147)'],
  ]);
  const req = await requests(page);
  assert.equal(req.length, 1);
  assert.ok(req[0].path.endsWith('/me/projects') && req[0].query.include_archived === 'true');
});

test('exactly 1000 results must be split, and a current entry absent from history must be counted', async ({ context }) => {
  const history = Array.from({ length: 1000 }, (_, i) => entry(i + 1, NOW - 30 * DAY + Math.floor(i * 30 * DAY / 1000), 'History'));
  const page = await fixture(context, { history, current: entry(1001, NOW - 500, 'Running only', { duration: -1 }) });
  await importRecent(page);
  const data = await rows(page);
  assert.deepEqual(data.map(r => [r.name, r.uses]), [['History', 1000], ['Running only', 1]]);
  assert.equal(historyRequests(await requests(page)).length, 3);
});

test('1000 entries sharing an unsplittable timestamp fail visibly instead of silently truncating', async ({ context }) => {
  const history = Array.from({ length: 1001 }, (_, i) => entry(i + 1, NOW - 10 * DAY, 'Dense'));
  const page = await fixture(context, { history });
  await importRecent(page, 120000);
  assert.match(await page.locator('.status').textContent(), /unsplittable time window/);
  assert.equal(await page.locator('.import-row').count(), 0);
});

test('drag reorder of more than 10 favorites reassigns shortcuts; typing a digit into native timer is ignored', async ({ context }) => {
  const favorites = Array.from({ length: 12 }, (_, i) => favorite(String(i), 'Favorite ' + i, 1, '#a72e36'));
  const running = entry(100, NOW - 1000, 'Favorite 11', { duration: -1 });
  const page = await fixture(context, { history: [], current: running, favorites });
  await page.setViewportSize({ width: 1400, height: 1600 });
  await selectMenu(page, 'Edit list');
  await page.locator('.favorite[data-id="11"]').dragTo(page.locator('.favorite[data-id="0"]'));
  assert.deepEqual((await saved(page)).map(f => [f.id, f.key]), [
    ['11','0'], ['0','1'], ['1','2'], ['2','3'], ['3','4'], ['4','5'],
    ['5','6'], ['6','7'], ['7','8'], ['8','9'], ['9','—'], ['10','—'],
  ]);
  await selectMenu(page, 'Done editing');
  await page.getByRole('textbox', { name: 'native timer' }).focus();
  await page.keyboard.press('0');
  assert.equal((await requests(page)).length, 0);
  await page.locator('main').click();
  await page.keyboard.press('0');
  await page.clock.runFor(2000);
  assert.equal((await requests(page)).length, 1);
  assert.match(await page.locator('.status').textContent(), /already running/);
});

test('one-click import adds complete presets without editing, skips already saved timers, and stays open for multiple additions', async ({ context }) => {
  const history = [
    entry(1, NOW - 1000, 'Already saved', { task_id: 7, tag_ids: [10, 11] }),
    entry(2, NOW - 2000, 'New with task', { task_id: 7, tag_ids: [11, 10], billable: true }),
    entry(3, NOW - 3000, 'New without project', { project_id: null, tags: ['legacy'] }),
    entry(4, NOW - 4000, 'New with task', { task_id: 7, tag_ids: [11, 10], billable: true }),
  ];
  const prior = [{ ...favorite('before', 'Already saved', 1, '#a72e36'), task_id: 7, tags: ['two', 'one'] }];
  const page = await fixture(context, { history, favorites: prior });
  await importRecent(page);
  const already = page.getByRole('button', { name: 'Already added Already saved · 1 use' });
  assert.ok(await already.isDisabled(), 'existing preset is marked even with legacy tags');
  const beforeRequests = (await requests(page)).length;
  const search = page.getByPlaceholder('Search timers…');
  await search.fill('New');
  await page.getByRole('button', { name: 'Add New with task · 2 uses' }).click();
  assert.equal(await page.locator('form.editor').count(), 0);
  assert.equal(await search.inputValue(), 'New');
  assert.ok(await page.getByRole('button', { name: 'Already added New with task · 2 uses' }).isDisabled());
  await page.getByRole('button', { name: 'Add New without project · 1 use' }).click();
  assert.ok(await page.getByRole('button', { name: 'Already added New without project · 1 use' }).isDisabled());
  const list = await page.evaluate(() => window.mockStorage.lists['42']);
  assert.deepEqual(list.map(f => f.description), ['Already saved', 'New with task', 'New without project']);
  assert.equal(list[0].id, 'before');
  assert.deepEqual([list[1].workspace_id, list[1].project_id, list[1].task_id, list[1].billable, list[1].project_color], [1, 1, 7, true, '#a72e36']);
  assert.deepEqual(list[1].tag_ids.sort(), [10, 11]);
  assert.equal(list[2].project_id, null);
  assert.deepEqual(list[2].tags, ['legacy']);
  assert.ok(!('uses' in list[1]) && !('last_start' in list[1]));
  assert.equal((await requests(page)).length, beforeRequests, 'adding favorites is local, no extra API requests');
  await page.getByRole('button', { name: 'Close import' }).click();
  assert.equal(await page.locator('.import-row').count(), 0);
  assert.deepEqual((await saved(page)).map(f => f.key), ['0', '1', '2']);
  await selectMenu(page, 'Edit list');
  await page.getByRole('button', { name: 'Edit New with task' }).click();
  await page.clock.runFor(1000);
  assert.equal(await page.locator('form.editor').count(), 1, 'manual editing is still available');
});

test('compact view hides edit controls and drag handles by default; edit mode allows move and remove', async ({ context }) => {
  const favorites = [
    { ...favorite('a', 'Alpha', 1, '#a72e36'), project_name: 'Red project' },
    { ...favorite('b', 'Beta', 2, '#fcf4bc'), project_name: 'Light project' },
  ];
  const page = await fixture(context, { history: [], favorites });
  await page.setViewportSize({ width: 1024, height: 900 });
  const first = page.locator('.favorite').first();
  const compactHeight = (await first.boundingBox()).height;
  assert.equal(await page.locator('.controls, .grip').count(), 0);
  assert.equal(await first.evaluate(row => row.draggable), false);
  assert.equal(await first.locator('button').count(), 1);
  assert.ok(await first.getByRole('button', { name: 'Start Alpha' }).isEnabled());
  assert.equal(await page.locator('.list.managing').count(), 0);
  await selectMenu(page, 'Edit list');
  assert.equal(await page.locator('.controls').count(), 2);
  assert.equal(await page.locator('.grip').count(), 2);
  assert.ok((await first.boundingBox()).height > compactHeight);
  assert.equal(await first.evaluate(row => row.draggable), true);
  assert.equal(await page.locator('.list.managing').count(), 1);
  await first.getByRole('button', { name: 'Move down' }).click();
  assert.deepEqual((await saved(page)).map(f => [f.id, f.key]), [['b', '0'], ['a', '1']]);
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Remove Alpha' }).click();
  assert.deepEqual((await saved(page)).map(f => f.id), ['b']);
  await selectMenu(page, 'Done editing');
  assert.equal(await page.locator('.controls, .grip').count(), 0);
  assert.equal(await first.evaluate(row => row.draggable), false);
  assert.equal(await first.locator('button').count(), 1);
  assert.ok(await first.getByRole('button', { name: 'Start Beta' }).isEnabled());
  assert.equal((await requests(page)).length, 0, 'list management makes no API calls');
  // A new Timer visit returns to the default compact mode without changing favorites.
  await selectMenu(page, 'Edit list');
  await page.evaluate(() => history.pushState({}, '', '/reports'));
  await page.clock.runFor(1000);
  assert.equal(await page.locator('#toggl-local-favorites-panel').count(), 0);
  await page.evaluate(() => history.pushState({}, '', '/timer'));
  await page.clock.runFor(1000);
  assert.equal(await page.locator('.controls, .grip').count(), 0);
  assert.deepEqual((await saved(page)).map(f => f.id), ['b']);
});

test('drag the panel boundary, persist the width separately, restore it on reload and clamp on smaller screens', async ({ context }) => {
  const favorites = [favorite('a', 'Alpha', 1, '#a72e36')];
  const page = await fixture(context, { history: [], favorites });
  const panel = page.locator('#toggl-local-favorites-panel'), handle = page.getByRole('separator', { name: 'Resize favorites panel' });
  assert.equal((await panel.boundingBox()).width, 320);
  let grip = await handle.boundingBox();
  await page.mouse.move(grip.x + 4, grip.y + 100);
  await page.mouse.down();
  await page.mouse.move(grip.x + 4 - 250, grip.y + 100, { steps: 5 });
  await page.mouse.up();
  assert.equal((await panel.boundingBox()).width, 570);
  assert.equal(await handle.getAttribute('aria-valuenow'), '570');
  assert.equal(await page.evaluate(() => window.mockWidths['toggl-local-favorites-panel-width']), 570);
  assert.deepEqual((await saved(page)).map(f => f.id), ['a']);
  const app = await page.locator('#root').boundingBox();
  assert.ok(Math.abs(app.x + app.width - (await panel.boundingBox()).x) <= 1, 'native app and panel are adjacent, not overlapping');
  await page.setViewportSize({ width: 1000, height: 900 });
  // Chromium dispatches resize asynchronously; the fixture's clock is paused.
  await expect.poll(async () => {
    await page.clock.runFor(100);
    return (await panel.boundingBox()).width;
  }).toBe(520);
  assert.equal(await page.evaluate(() => window.mockWidths['toggl-local-favorites-panel-width']), 570, 'window resize does not overwrite preference');
  await page.setViewportSize({ width: 1400, height: 900 });
  await expect.poll(async () => {
    await page.clock.runFor(100);
    return (await panel.boundingBox()).width;
  }).toBe(570);
  // Simulate a new document with the persisted GM value.
  const newPage = await fixture(context, { history: [], favorites, panelWidth: await page.evaluate(() => window.mockWidths['toggl-local-favorites-panel-width']) });
  assert.equal((await newPage.locator('#toggl-local-favorites-panel').boundingBox()).width, 570);
  // The separator is also keyboard-accessible and stores bounded results.
  await handle.focus(); await page.keyboard.press('Home');
  assert.equal((await panel.boundingBox()).width, 240);
  await page.keyboard.press('ArrowLeft');
  assert.equal((await panel.boundingBox()).width, 256);
  await page.keyboard.press('End');
  assert.equal((await panel.boundingBox()).width, 920);
  assert.equal(await page.evaluate(() => window.mockWidths['toggl-local-favorites-panel-width']), 920);
  assert.equal((await requests(page)).length, 0);
});

test('Play is left of the description and project is after a middle dot, wrapping when space is tight', async ({ context }) => {
  const favorites = [
    { ...favorite('a', 'Research and writing', 1, '#a72e36'), project_name: 'Documentation project' },
    favorite('b', 'Unassigned', null, ''),
  ];
  const page = await fixture(context, { history: [], favorites, panelWidth: 650 });
  const row = page.locator('.favorite[data-id="a"]');
  const play = await row.locator('.play').boundingBox();
  const name = await row.locator('.name-text').boundingBox();
  const project = await row.locator('.project-inline').boundingBox();
  assert.ok(play.x + play.width <= name.x);
  assert.ok(project.x >= name.x + name.width);
  assert.ok(Math.abs(project.y - name.y) <= 4, 'project and description share a line when wide');
  assert.equal(await row.locator('.project-divider').textContent(), '·');
  assert.equal(await page.locator('.favorite[data-id="b"] .project-inline').count(), 0);
  await page.getByRole('separator').focus(); await page.keyboard.press('Home');
  const narrowName = await row.locator('.name-text').boundingBox(), narrowProject = await row.locator('.project-inline').boundingBox();
  assert.ok(narrowProject.y > narrowName.y, 'project wraps on a narrow panel');
  assert.ok(narrowProject.x + narrowProject.width <= (await row.boundingBox()).x + (await row.boundingBox()).width);
  await page.emulateMedia({ colorScheme: 'dark' });
  assert.equal((await saved(page))[0].color, 'rgb(167, 46, 54)');
});

test('hamburger contains only requested actions and secure report draft prefill', async ({ context }) => {
  const page = await fixture(context, { history: [], favorites: [favorite('a', 'Private task', 1, '#a72e36')] });
  await page.evaluate(() => history.replaceState({}, '', '/timer/?private=secret#private-fragment'));
  assert.equal(await menuButton(page).getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('.favorites-menu').count(), 0);
  assert.equal(await page.locator('.heading button').count(), 1);
  assert.equal(await page.locator('.heading').textContent(), '★ Favorites☰');
  assert.ok(!(await page.locator('.shell').innerText()).includes('More favorites have no shortcut'));
  assert.equal(await page.getByRole('button', { name: 'Refresh Toggl page' }).count(), 0);
  await menuButton(page).click();
  assert.equal(await menuButton(page).getAttribute('aria-expanded'), 'true');
  assert.deepEqual(await page.locator('.favorites-menu .menu-item').allTextContents(), ['Edit list','New favorite','Import recent','Update colors','Settings','Report']);
  const report = page.getByRole('link', { name: 'Report', exact: true });
  const url = new URL(await report.getAttribute('href'));
  assert.equal(url.origin + url.pathname, 'https://github.com/ihoru/userscripts/issues/new');
  assert.equal(url.searchParams.get('template'), 'bug_report.yml');
  assert.equal(url.searchParams.get('script'), 'Toggl Track — Local Favorites 0.3.2');
  assert.match(url.searchParams.get('environment'), /Chrome [\d.]+; Tampermonkey 5\.5/);
  assert.equal(url.searchParams.get('page'), 'track.toggl.com/timer');
  assert.ok(!url.href.includes('secret') && !url.href.includes('private-fragment') && !url.href.includes('test-only-token'));
  assert.equal(await report.getAttribute('target'), '_blank');
  assert.equal(await report.getAttribute('rel'), 'noopener noreferrer');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.favorites-menu').count(), 0);
  await menuButton(page).click(); await page.locator('main').click();
  assert.equal(await page.locator('.favorites-menu').count(), 0);
  await selectMenu(page, 'New favorite'); await page.clock.runFor(2000);
  assert.equal(await page.locator('form.editor').count(), 1);
  await page.getByRole('button', { name: 'Cancel editing' }).click();
  await selectMenu(page, 'Settings');
  assert.equal(await page.locator('input[type=password]').count(), 1);
});

test('F toggles panel visibility, releases layout space, preserves width and favorites, ignores text input', async ({ context }) => {
  const favorites = [favorite('a', 'Alpha', 1, '#a72e36')];
  const page = await fixture(context, { history: [], favorites, panelWidth: 500 });
  const panel = page.locator('#toggl-local-favorites-panel');
  const fullAppWidth = await page.locator('#root').evaluate(n => n.getBoundingClientRect().width);
  assert.equal((await panel.boundingBox()).width, 500);
  await page.locator('main').click();
  await page.keyboard.press('f');
  assert.ok(await panel.isHidden());
  assert.equal(await page.locator('body.tlf-layout').count(), 0);
  assert.equal(await page.locator('#root.tlf-app').count(), 0);
  assert.ok((await page.locator('#root').boundingBox()).width > fullAppWidth + 400);
  await page.clock.runFor(1500);
  assert.ok(await panel.isHidden(), 'SPA monitoring must not reopen a hidden panel');
  await page.keyboard.press('f');
  assert.ok(await panel.isVisible());
  assert.equal((await panel.boundingBox()).width, 500);
  assert.deepEqual((await saved(page)).map(f => f.id), ['a']);
  await page.getByRole('textbox', { name: 'native timer' }).focus();
  await page.keyboard.press('f');
  assert.ok(await panel.isVisible());
  assert.equal(await page.getByRole('textbox', { name: 'native timer' }).inputValue(), 'f');
  await page.locator('main').click();
  await page.keyboard.press('Control+f');
  assert.ok(await panel.isVisible());
  await page.keyboard.press('f');
  assert.ok(await panel.isHidden());
  assert.equal((await requests(page)).length, 0);
});

test('Play stops the running timer in its own workspace, starts the selected preset and reloads on confirmation', async ({ context }) => {
  const f = { ...favorite('f', 'Requested timer', 1, '#a72e36'), task_id: 7, tag_ids: [11, 10], billable: true };
  const page = await fixture(context, { history: [], favorites: [f], mutations: {}, current: entry(123, NOW - 5000, 'Different timer', { workspace_id: 2, duration: -1 }) });
  const reloaded = page.waitForEvent('framenavigated', { predicate: frame => frame === page.mainFrame() });
  await page.getByRole('button', { name: 'Start Requested timer' }).click();
  await page.clock.runFor(4000);
  await reloaded;
  const log = await page.evaluate(() => JSON.parse(sessionStorage.getItem('fixture-requests')));
  assert.deepEqual(log.map(r => [r.method, r.path]), [
    ['GET', '/api/v9/me/time_entries/current'],
    ['PATCH', '/api/v9/workspaces/2/time_entries/123/stop'],
    ['POST', '/api/v9/workspaces/1/time_entries'],
  ]);
  assert.deepEqual({ ...log[2].body, start: '[timestamp]' }, {
    workspace_id: 1, description: 'Requested timer', billable: true, created_with: 'Toggl Track Local Favorites userscript',
    duration: -1, start: '[timestamp]', stop: null, project_id: 1, task_id: 7, tag_ids: [11, 10],
  });
  assert.ok(Number.isFinite(Date.parse(log[2].body.start)));
  assertPacing(log);
});

test('creation failure after stopping an entry is visible and does not claim success or reload', async ({ context }) => {
  const page = await fixture(context, { history: [], favorites: [favorite('a', 'Alpha', 1, '#a72e36')], mutations: { createStatus: 500 },
    current: entry(123, NOW - 5000, 'Different timer', { duration: -1 }) });
  await page.getByRole('button', { name: 'Start Alpha' }).click();
  await page.clock.runFor(4000);
  assert.match(await page.locator('.status').textContent(), /HTTP 500.*previous timer was stopped/);
  assert.equal(await page.locator('.status.error').count(), 1);
  assert.deepEqual((await requests(page)).map(r => r.method), ['GET', 'PATCH', 'POST']);
  assert.ok(await page.getByRole('button', { name: 'Start Alpha' }).isEnabled());
});

test('duplicate injection does not create an extra panel, layout or keyboard listener', async ({ context }) => {
  const page = await fixture(context, { history: [], favorites: [favorite('a', 'Alpha', 1, '#a72e36')] });
  await page.addScriptTag({ path: SOURCE });
  await page.clock.runFor(1500);
  assert.equal(await page.locator('#toggl-local-favorites-panel').count(), 1);
  assert.equal(await page.locator('#toggl-local-favorites-layout').count(), 1);
  await page.keyboard.press('f');
  assert.ok(await page.locator('#toggl-local-favorites-panel').isHidden());
  await page.keyboard.press('f');
  assert.ok(await page.locator('#toggl-local-favorites-panel').isVisible());
});

test('a new favorite form cannot save a preset into another account after the account changes', async ({ context }) => {
  const original = favorite('original', 'Existing A', 1, '#a72e36');
  const other = favorite('other', 'Existing B', 2, '#fcf4bc');
  const page = await fixture(context, { history: [], favorites: [original] });
  await selectMenu(page, 'New favorite'); await page.clock.runFor(1500);
  await page.getByLabel('Description', { exact: true }).fill('Account A draft');
  const switched = { token: 'another-test-token', account: '99', lists: { 42: [original], 99: [other] } };
  await page.evaluate(value => { window.mockStorage = value; }, switched);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  assert.deepEqual(await page.evaluate(() => window.mockStorage), switched, 'neither account list may be changed');
  assert.match(await page.locator('.status').textContent(), /Account changed in another tab/);
  assert.equal(await page.locator('form.editor').count(), 1);
});

test('saving an existing favorite rejects a token change for the same account', async ({ context }) => {
  const original = favorite('original', 'Existing A', 1, '#a72e36');
  const page = await fixture(context, { history: [], favorites: [original] });
  await selectMenu(page, 'Edit list');
  await page.getByRole('button', { name: 'Edit Existing A' }).click();
  await page.clock.runFor(1500);
  await page.getByLabel('Description', { exact: true }).fill('Old token draft');
  const switched = { token: 'new-test-token', account: '42', lists: { 42: [original] } };
  await page.evaluate(value => { window.mockStorage = value; }, switched);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  assert.deepEqual(await page.evaluate(() => window.mockStorage), switched);
  assert.match(await page.locator('.status').textContent(), /Account changed in another tab/);
});

for (const returnToTimer of [false, true]) {
  test('timer start completes without reloading ' + (returnToTimer ? 'a new Timer visit' : 'another Toggl page'), async ({ context }) => {
    const page = await fixture(context, { history: [], favorites: [favorite('a', 'Alpha', 1, '#a72e36')], mutations: { currentDelay: 3000 } });
    await page.evaluate(() => { window.sameDocument = 'retained'; });
    await page.getByRole('button', { name: 'Start Alpha' }).click();
    await page.evaluate(() => history.pushState({}, '', '/reports'));
    await page.clock.runFor(600);
    if (returnToTimer) {
      await page.evaluate(() => history.pushState({}, '', '/timer'));
      await page.clock.runFor(600);
    }
    await page.clock.runFor(4000);
    const log = await page.evaluate(() => JSON.parse(sessionStorage.getItem('fixture-requests')));
    assert.deepEqual(log.map(r => r.method), ['GET', 'POST'], 'explicit timer start must finish');
    assert.equal(new URL(page.url()).pathname, returnToTimer ? '/timer' : '/reports');
    assert.equal(await page.evaluate(() => window.sameDocument), 'retained', 'completion must not reload a different page or newer Timer visit');
    if (returnToTimer) assert.match(await page.locator('.status').textContent(), /Timer started/);
  });
}

test('fast SPA round trip before the polling interval still invalidates the original Timer visit', async ({ context }) => {
  const page = await fixture(context, { history: [], favorites: [favorite('a', 'Alpha', 1, '#a72e36')], mutations: { currentDelay: 2500 } });
  await page.evaluate(() => { window.sameDocument = true; });
  await page.getByRole('button', { name: 'Start Alpha' }).click();
  await page.evaluate(() => { history.pushState({}, '', '/reports'); history.pushState({}, '', '/timer'); });
  await page.clock.runFor(3500);
  assert.equal(await page.evaluate(() => window.sameDocument), true);
  assert.deepEqual((await requests(page)).map(r => r.method), ['GET', 'POST']);
  assert.match(await page.locator('.status').textContent(), /Timer started/);
});

test('an account switch during a pending start cannot redirect requests or mutate either account', async ({ context }) => {
  const page = await fixture(context, { history: [], favorites: [favorite('a', 'Alpha', 1, '#a72e36')], mutations: { currentDelay: 2500 },
    current: entry(13, NOW - 1000, 'Different timer', { duration: -1 }) });
  await page.getByRole('button', { name: 'Start Alpha' }).click();
  await page.evaluate(() => {
    window.mockStorage = { token: 'new-test-token', account: '99', lists: { ...window.mockStorage.lists, 99: [] } };
  });
  await page.clock.runFor(3500);
  assert.deepEqual((await requests(page)).map(r => r.method), ['GET']);
  assert.match(await page.locator('.status').textContent(), /Account changed in another tab/);
  assert.equal(await page.locator('.status.error').count(), 1);
});
