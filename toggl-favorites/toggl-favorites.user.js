// ==UserScript==
// @name         Toggl Track — Local Favorites
// @namespace    local.toggl.favorites
// @version      0.3.2
// @license      MIT
// @author       Igor Polyakov (https://github.com/ihoru)
// @icon         https://track.toggl.com/favicon.ico
// @description  Unlimited local favorites with 0–9 shortcuts, F show/hide and a resizable desktop sidebar.
// @match        https://track.toggl.com/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @grant        GM_info
// @supportURL   https://github.com/ihoru/userscripts/issues/new?template=bug_report.yml
// @homepageURL  https://ihoru.github.io/userscripts/
// @updateURL    https://ihoru.github.io/userscripts/toggl-favorites/toggl-favorites.user.js
// @downloadURL  https://ihoru.github.io/userscripts/toggl-favorites/toggl-favorites.user.js
// @connect      api.track.toggl.com
// @noframes
// ==/UserScript==

(() => {
  'use strict';
  const VERSION = '0.3.2';
  const SUPPORT_URL = 'https://github.com/ihoru/userscripts/issues/new?template=bug_report.yml';
  const BASE = 'https://api.track.toggl.com/api/v9';
  const KEY = 'toggl-local-favorites-v1';
  const HOST = 'toggl-local-favorites-panel';
  const LAYOUT_ID = 'toggl-local-favorites-layout';
  if (window.top !== window.self || document.getElementById(LAYOUT_ID)) return;
  const WIDTH_KEY = 'toggl-local-favorites-panel-width';
  const MIN_WIDTH = 240, MIN_APP_WIDTH = 480, DEFAULT_WIDTH = 320;
  const HISTORY_DAYS = 30, HISTORY_LIMIT = 1000, REQUEST_INTERVAL = 1050;
  const desktop = matchMedia('(min-width: 960px)');
  const read = () => GM_getValue(KEY, { token: '', account: '', lists: {} });
  let state = read(), host, root, shadow, content, status, formArea;
  let busy = false, editing = false, managing = false, menuOpen = false, catalog = null, dragId = null;
  let panelVisible = true, resizeHandle = null, resizing = null;
  const storedWidth = GM_getValue(WIDTH_KEY, DEFAULT_WIDTH);
  let preferredWidth = typeof storedWidth === 'number' && Number.isFinite(storedWidth) ? storedWidth : DEFAULT_WIDTH;
  let message = '', isError = false, importJob = null;
  let lastRequest = -Infinity;
  const cooldowns = new Map();
  const items = () => state.lists[state.account] || [];
  const persist = list => {
    const latest = read();
    if (latest.account !== state.account || latest.token !== state.token) {
      throw new Error('Account changed in another tab. Reload this page.');
    }
    state = { ...latest, lists: { ...latest.lists, [state.account]: list } };
    GM_setValue(KEY, state);
  };
  const uid = () => crypto.randomUUID();
  const wid = x => x?.workspace_id ?? x?.wid;
  const pid = x => x?.project_id ?? x?.pid ?? null;
  const tid = x => x?.task_id ?? x?.tid ?? null;
  const array = x => Array.isArray(x) ? x : [];
  const id = x => Number.isSafeInteger(Number(x)) && Number(x) > 0 ? Number(x) : null;
  const label = f => f.description || f.task_name || f.project_name || 'Untitled timer';
  const unique = values => [...new Set(values)];
  const projectKey = f => JSON.stringify([id(wid(f)), id(pid(f))]);
  function findProject(data, f) {
    return array(data.projects).find(p => id(p.id) === id(pid(f)) && id(wid(p)) === id(wid(f)));
  }
  // Toggl's configured colors are CSS hex colors. Never use missing/invalid colors
  // or a stale color attached to a timer with no project.
  const color = value => typeof value === 'string' && /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value) ? value : '';
  function projectColor(f, data = {}) {
    return id(pid(f)) ? color(findProject(data, f)?.color) || color(f.project_color) : '';
  }
  function resolveTag(name, workspace, data) {
    return id(array(data.tags).find(t => id(wid(t)) === workspace && t.name === name)?.id);
  }
  function signature(f, data = {}) {
    const workspace = id(wid(f));
    const ids = unique(array(f.tag_ids).map(id).filter(Boolean));
    const tags = ids.length ? ids.map(t => 'id:' + t) : array(f.tags).filter(t => typeof t === 'string').map(t => {
      const tag = resolveTag(t, workspace, data);
      return tag ? 'id:' + tag : 'name:' + t;
    });
    return JSON.stringify([workspace, id(pid(f)), id(tid(f)), f.description || '', !!f.billable, unique(tags).sort()]);
  }
  function normalize(entry, data = {}) {
    const project = findProject(data, entry);
    const task = array(data.tasks).find(t => id(t.id) === id(tid(entry)));
    const workspace = array(data.workspaces).find(w => id(w.id) === id(wid(entry)));
    let tagIds = unique(array(entry.tag_ids).map(id).filter(Boolean));
    const names = unique(array(entry.tags).filter(t => typeof t === 'string'));
    if (!tagIds.length && names.length) {
      const mapped = names.map(t => resolveTag(t, id(wid(entry)), data));
      if (mapped.every(Boolean)) tagIds = unique(mapped);
    }
    return { id: uid(), workspace_id: id(wid(entry)), project_id: id(pid(entry)), task_id: id(tid(entry)),
      description: entry.description || '', billable: !!entry.billable, tag_ids: tagIds,
      tags: tagIds.length ? [] : names,
      project_name: id(pid(entry)) ? project?.name || entry.project_name || '' : '', project_color: projectColor(entry, data),
      task_name: entry.task_name || task?.name || '', workspace_name: workspace?.name || entry.workspace_name || '' };
  }
  function aggregate(entries, data) {
    const groups = new Map();
    for (const entry of entries) {
      const key = signature(entry, data), start = Date.parse(entry.start);
      const group = groups.get(key);
      if (!group) groups.set(key, { entry, count: 1, start });
      else {
        group.count++;
        if (start > group.start) { group.entry = entry; group.start = start; }
      }
    }
    return [...groups.values()].sort((a, b) => b.count - a.count || b.start - a.start)
      .map(g => ({ ...normalize(g.entry, data), uses: g.count, last_start: g.start }));
  }
  function move(list, from, to) {
    const copy = [...list];
    if (from < 0 || to < 0 || from >= copy.length || to >= copy.length || from === to) return copy;
    copy.splice(to, 0, copy.splice(from, 1)[0]);
    return copy;
  }
  function payload(f, now = new Date()) {
    const body = { workspace_id: f.workspace_id, description: f.description || '', billable: !!f.billable,
      created_with: 'Toggl Track Local Favorites userscript', duration: -1, start: now.toISOString(), stop: null };
    if (f.project_id) body.project_id = f.project_id;
    if (f.task_id) body.task_id = f.task_id;
    if (array(f.tag_ids).length) body.tag_ids = f.tag_ids;
    else body.tags = array(f.tags);
    return body;
  }
  function headers(response) {
    const result = new Map();
    for (const line of (response.responseHeaders || '').split(/\r?\n/)) {
      const colon = line.indexOf(':');
      if (colon > 0) result.set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
    }
    return result;
  }
  function waitSeconds(h, status) {
    const value = h.get(status === 429 ? 'retry-after' : 'x-toggl-quota-resets-in');
    if (value != null && value !== '' && Number.isFinite(Number(value)) && Number(value) >= 0) return Math.max(1, Number(value));
    if (status === 429 && value && Number.isFinite(Date.parse(value))) return Math.max(1, (Date.parse(value) - Date.now()) / 1000);
    return status === 429 ? 120 : 3600;
  }
  function limitError(status, until) {
    const seconds = Math.max(1, Math.ceil((until - Date.now()) / 1000));
    const error = new Error(`Toggl API ${status === 429 ? 'rate limit' : 'quota'} reached. Try again in about ${Math.ceil(seconds / 60)} min.`);
    error.status = status;
    return error;
  }
  async function request(method, path, body, token = state.token) {
    if (!token) throw new Error('Connect your Toggl API token first.');
    const scope = path.startsWith('/me') ? 'me' : path.match(/^\/workspaces\/\d+/)?.[0] || path;
    const quotaKey = token + ':' + scope, rateKey = token + ':rate';
    for (const [key, code] of [[rateKey, 429], [quotaKey, 402]]) {
      const until = cooldowns.get(key);
      if (until > Date.now()) throw limitError(code, until);
      cooldowns.delete(key);
    }
    // Toggl recommends no more than one request per second per token/IP.
    const delay = REQUEST_INTERVAL - (performance.now() - lastRequest);
    if (delay > 0) await new Promise(resolve => setTimeout(resolve, delay));
    lastRequest = performance.now();
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({ method, url: BASE + path, anonymous: true, timeout: 20000,
        headers: { Authorization: 'Basic ' + btoa(token + ':api_token'), 'Content-Type': 'application/json' },
        ...(body === undefined ? {} : { data: JSON.stringify(body) }),
        onload: r => {
          const h = headers(r);
          if (r.status === 429 || r.status === 402) {
            const until = Date.now() + waitSeconds(h, r.status) * 1000;
            cooldowns.set(r.status === 429 ? rateKey : quotaKey, until);
            reject(limitError(r.status, until)); return;
          }
          if (h.get('x-toggl-quota-remaining') === '0') {
            cooldowns.set(quotaKey, Date.now() + waitSeconds(h, 402) * 1000);
          }
          if (r.status < 200 || r.status >= 300) {
            const error = new Error(`Toggl API: HTTP ${r.status}. ${r.status === 401 || r.status === 403 ? 'Check token and permissions.' : 'Check workspace/project settings.'}`);
            error.status = r.status; reject(error); return;
          }
          try { resolve(r.responseText ? JSON.parse(r.responseText) : null); }
          catch { reject(new Error('Unexpected Toggl API response. Refresh before retrying.')); }
        },
        onerror: () => reject(new Error('Network error. Check Toggl before retrying.')),
        ontimeout: () => reject(new Error('Request timed out. Check Toggl before retrying.')),
        onabort: () => reject(new Error('Request aborted. Check Toggl before retrying.')),
      });
    });
  }
  function responseItems(response) {
    const value = response?.data ?? response;
    const entries = value?.items ?? value;
    if (!Array.isArray(entries)) throw new Error('Unexpected Toggl list response. No incomplete import was shown.');
    return entries;
  }
  function createImportJob(now = Date.now()) {
    const from = now - HISTORY_DAYS * 86400000;
    // Pad the outer edges by 1 ms; filter exactly to the chosen interval below.
    return { token: state.token, account: state.account, from, to: now,
      pending: [[from - 1, now + 1]], entries: new Map(), data: null, currentLoaded: false };
  }
  function addHistoryEntry(job, entry) {
    const start = Date.parse(entry.start), entryId = id(entry.id);
    if (!Number.isFinite(start) || !entryId || !id(wid(entry))) {
      throw new Error('Toggl returned a time entry without a valid ID, start or workspace. Import stopped.');
    }
    if (start < job.from || start > job.to || entry.server_deleted_at || entry.deleted_at) return;
    if (!job.entries.has(entryId)) job.entries.set(entryId, entry);
  }
  async function fetchHistory(job) {
    while (job.pending.length) {
      const [from, to] = job.pending[job.pending.length - 1];
      const query = new URLSearchParams({ meta: 'true',
        start_date: new Date(from).toISOString(), end_date: new Date(to).toISOString() });
      const response = await request('GET', '/me/time_entries?' + query, undefined, job.token);
      const entries = responseItems(response);
      if (entries.length >= HISTORY_LIMIT) {
        // Even a response of exactly 1000 may be truncated. Discard the
        // saturated page and split the time window, overlapping at the seam.
        if (to - from <= 4) throw new Error('Toggl returned 1000 entries in an unsplittable time window. A complete import is not possible via this endpoint.');
        const middle = Math.floor((from + to) / 2);
        job.pending.pop();
        job.pending.push([from, middle + 1], [middle - 1, to]);
      } else {
        for (const entry of entries) addHistoryEntry(job, entry);
        job.pending.pop();
      }
      notify(`Loading history… ${job.entries.size} entries retrieved`);
    }
    if (!job.currentLoaded) {
      const response = await request('GET', '/me/time_entries/current', undefined, job.token);
      const current = response && Object.hasOwn(response, 'data') ? response.data : response;
      // History with meta=true wins if the same running entry is present twice.
      if (current != null) addHistoryEntry(job, current);
      job.currentLoaded = true;
    }
    return [...job.entries.values()];
  }
  const el = (tag, text, cls) => {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  };
  function btn(text, title, action, cls = '', disabled = false) {
    const b = el('button', text, cls); b.type = 'button'; b.title = title;
    b.setAttribute('aria-label', title); b.disabled = disabled || busy;
    b.addEventListener('click', () => { if (!busy) action(); }); return b;
  }
  function projectDot(f) {
    const dot = el('span', null, 'dot');
    const value = projectColor(f);
    if (value) dot.style.backgroundColor = value;
    dot.setAttribute('aria-hidden', 'true');
    return dot;
  }
  function notify(text = '', error = false) {
    message = text; isError = error;
    if (status) { status.textContent = text; status.classList.toggle('error', error); }
  }
  function refreshState() {
    const latest = read();
    if (latest.token !== state.token || latest.account !== state.account) { catalog = null; importJob = null; }
    state = latest;
  }
  async function run(action) {
    if (busy) return;
    busy = true; notify('Working…'); render();
    try { await action(); }
    catch (error) { notify(error.message || 'Unexpected error', true); }
    finally { busy = false; render(); }
  }
  async function start(f) {
    if (busy || editing) return;
    refreshState();
    f = items().find(x => x.id === f.id);
    if (!f) { render(); return; }
    const { token, account } = state;
    const visit = host;
    await run(async () => {
      let stopped = false;
      try {
        const response = await request('GET', '/me/time_entries/current', undefined, token);
        assertAccount(token, account);
        const current = response?.data ?? response;
        if (current?.id && current.duration < 0 && signature(current, catalog || {}) === signature(f, catalog || {})) {
          notify('This timer is already running.'); return;
        }
        if (current?.id) {
          const workspace = id(wid(current));
          if (!workspace) throw new Error('Cannot identify the running timer workspace.');
          try { await request('PATCH', `/workspaces/${workspace}/time_entries/${current.id}/stop`, undefined, token); }
          catch (e) { if (e.status !== 409) throw e; }
          stopped = true;
        }
        assertAccount(token, account);
        const created = await request('POST', `/workspaces/${f.workspace_id}/time_entries`, payload(f), token);
        if (!(created?.data ?? created)?.id) throw new Error('Could not confirm the new time entry.');
        // The explicit start can finish after SPA navigation, but do not reload
        // a different page, a later Timer visit, or another connected account.
        const latest = read();
        if (onTimer() && host === visit && visit?.isConnected && latest.token === token && latest.account === account) {
          notify('Timer started. Refreshing Toggl…');
          location.reload();
        } else notify('Timer started. Toggl page was not reloaded.');
      } catch (e) {
        if (stopped) e.message += ' The previous timer was stopped; check the Toggl page before retrying.';
        throw e;
      }
    });
  }
  async function loadCatalog(force = false) {
    if (catalog && !force) return catalog;
    const response = await request('GET', '/me?with_related_data=true');
    const data = response?.data ?? response;
    if (String(data?.id) !== state.account) throw new Error('Token account changed. Reconnect it in Settings.');
    // Only retain metadata required for the editor, not the returned API token.
    catalog = { default_workspace_id: data.default_workspace_id, projects: array(data.projects),
      workspaces: array(data.workspaces), tasks: array(data.tasks), tags: array(data.tags) };
    return catalog;
  }
  function assertAccount(token, account) {
    const latest = read();
    if (latest.token !== token || latest.account !== account) throw new Error('Account changed in another tab. Reload this page.');
    state = latest;
  }
  function mergeProjects(data, projects) {
    const combined = new Map(data.projects.map(p => [JSON.stringify([id(wid(p)), id(p.id)]), p]));
    for (const p of projects) combined.set(JSON.stringify([id(wid(p)), id(p.id)]), p);
    data.projects = [...combined.values()];
  }
  async function completeProjectColors(job, history) {
    const data = job.data, candidates = [...items(), ...history];
    const meta = new Map();
    // Meta fields in history are real API colors too, useful for archived projects.
    for (const f of history) {
      if (!id(pid(f)) || !color(f.project_color)) continue;
      const key = projectKey(f), previous = meta.get(key);
      if (!previous || Date.parse(f.start) > Date.parse(previous.start)) meta.set(key, f);
    }
    if (candidates.some(f => id(pid(f)) && !color(findProject(data, f)?.color) && !meta.has(projectKey(f)))) {
      // Include archived projects not present in /me?with_related_data.
      const projects = responseItems(await request('GET', '/me/projects?include_archived=true', undefined, job.token));
      mergeProjects(data, projects);
    }
    return meta;
  }
  function refreshFavoriteColors(data, meta = new Map()) {
    const list = items();
    const next = list.map(f => {
      const actual = id(pid(f)) ? color(findProject(data, f)?.color) || color(meta.get(projectKey(f))?.project_color) || color(f.project_color) : '';
      return actual === f.project_color ? f : { ...f, project_color: actual };
    });
    if (next.some((f, index) => f !== list[index])) persist(next);
  }
  function refreshColors() {
    refreshState();
    const { token, account } = state;
    run(async () => {
      const projects = responseItems(await request('GET', '/me/projects?include_archived=true'));
      assertAccount(token, account);
      if (catalog) mergeProjects(catalog, projects);
      refreshFavoriteColors({ projects });
      notify('Project colors refreshed. Unavailable projects keep their last known color.');
    });
  }
  function closeEditor() { editing = false; formArea.replaceChildren(); render(); }
  function saveFavorite(f, existing, token, account) {
    assertAccount(token, account);
    if (!f.workspace_id) throw new Error('Choose a workspace.');
    const list = items();
    if (existing && !list.some(x => x.id === existing.id)) throw new Error('Favorite no longer exists.');
    persist(existing ? list.map(x => x.id === existing.id ? { ...f, id: existing.id } : x) : [...list, f]);
    notify('Favorite saved.'); closeEditor();
  }
  function option(value, text) { const o = el('option', text); o.value = value ?? ''; return o; }
  function field(form, caption, control) { const l = el('label', null, 'field'); l.append(el('span', caption), control); form.append(l); return control; }
  function fillSelect(select, options, selected, empty = null) {
    select.replaceChildren(...(empty === null ? [] : [option('', empty)]), ...options.map(o => option(o.id, o.name)));
    select.value = selected == null ? '' : String(selected);
  }
  function openEditor(existing, data, seed = existing) {
    // Bind the form to the account that provided its workspace/project catalog.
    const { token, account } = state;
    editing = true; render(); formArea.replaceChildren();
    const f = seed || { workspace_id: data.default_workspace_id, description: '', billable: false, tag_ids: [], tags: [] };
    const form = el('form', null, 'editor');
    form.append(el('strong', existing ? 'Edit favorite' : 'New favorite'));
    const description = field(form, 'Description', el('input')); description.value = f.description || '';
    const workspace = field(form, 'Workspace', el('select'));
    const ws = [...data.workspaces];
    if (f.workspace_id && !ws.some(w => w.id === f.workspace_id)) ws.push({ id: f.workspace_id, name: f.workspace_name || `Workspace ${f.workspace_id}` });
    fillSelect(workspace, ws, f.workspace_id || data.default_workspace_id, 'Choose workspace');
    const project = field(form, 'Project', el('select'));
    const task = field(form, 'Task', el('select'));
    const tags = field(form, 'Tags (Ctrl / Cmd to select multiple)', el('select')); tags.multiple = true; tags.size = 4;
    const billable = el('input'); billable.type = 'checkbox'; billable.checked = !!f.billable; field(form, 'Billable', billable);
    let availableProjects = [], availableTasks = [], availableTags = [];
    function updateTasks(selected) {
      availableTasks = data.tasks.filter(t => t.project_id === id(project.value) && (t.active !== false || t.id === selected));
      if (selected && !availableTasks.some(t => t.id === selected)) availableTasks.push({ id: selected, name: f.task_name || `Task ${selected}` });
      fillSelect(task, availableTasks, selected, 'No task');
    }
    function updateWorkspace(initial = false) {
      const w = id(workspace.value);
      availableProjects = data.projects.filter(p => wid(p) === w && (p.active !== false || initial && p.id === f.project_id));
      if (initial && f.project_id && !availableProjects.some(p => p.id === f.project_id)) availableProjects.push({ id: f.project_id, name: f.project_name || `Project ${f.project_id}`, color: f.project_color });
      fillSelect(project, availableProjects, initial ? f.project_id : null, 'No project');
      updateTasks(initial ? f.task_id : null);
      availableTags = data.tags.filter(t => wid(t) === w && !t.deleted_at);
      const wanted = initial ? array(f.tag_ids) : [];
      if (initial) {
        for (const t of wanted) if (!availableTags.some(a => a.id === t)) availableTags.push({ id: t, name: `Tag ${t}` });
      }
      tags.replaceChildren(...availableTags.map(t => option(t.id, t.name)));
      for (const o of tags.options) o.selected = wanted.includes(Number(o.value)) || initial && array(f.tags).includes(o.textContent);
      if (!initial) billable.checked = false;
    }
    workspace.addEventListener('change', () => updateWorkspace());
    project.addEventListener('change', () => { updateTasks(null); billable.checked = !!availableProjects.find(p => p.id === id(project.value))?.billable; });
    updateWorkspace(true);
    const actions = el('div', null, 'actions');
    const submit = el('button', 'Save', 'primary'); submit.type = 'submit';
    actions.append(submit, btn('Cancel', 'Cancel editing', closeEditor)); form.append(actions);
    form.addEventListener('submit', e => {
      e.preventDefault();
      try {
        const p = availableProjects.find(x => x.id === id(project.value));
        const t = availableTasks.find(x => x.id === id(task.value));
        const selectedTags = [...tags.selectedOptions].map(o => Number(o.value));
        const sameWorkspace = id(workspace.value) === f.workspace_id;
        const legacyTags = sameWorkspace ? array(f.tags).filter(name => !availableTags.some(t => t.name === name)) : [];
        if (legacyTags.length && selectedTags.length) throw new Error('Some original tags are missing from the catalog. Re-import the entry or remove those legacy tags first.');
        saveFavorite({ id: existing?.id || uid(), workspace_id: id(workspace.value), workspace_name: ws.find(x => x.id === id(workspace.value))?.name || '',
          description: description.value, project_id: id(project.value), project_name: p?.name || '', project_color: id(project.value) ? color(p?.color) || (sameWorkspace && id(project.value) === id(f.project_id) ? color(f.project_color) : '') : '',
          task_id: id(task.value), task_name: t?.name || '', billable: billable.checked, tag_ids: selectedTags, tags: legacyTags }, existing, token, account);
      } catch (e) { notify(e.message, true); }
    });
    formArea.append(form); description.focus();
  }
  function editor(existing = null) {
    refreshState();
    const { token, account } = state;
    run(async () => {
      const data = await loadCatalog();
      assertAccount(token, account);
      refreshFavoriteColors(data);
      if (existing) {
        existing = items().find(f => f.id === existing.id);
        if (!existing) throw new Error('Favorite no longer exists.');
      }
      if (!formArea || !onTimer()) throw new Error('Timer page changed. Open the editor again.');
      openEditor(existing, data); notify('');
    });
  }
  function importEntries() {
    refreshState();
    run(async () => {
      const job = importJob || (importJob = createImportJob());
      try {
        assertAccount(job.token, job.account);
        if (!job.data) job.data = await loadCatalog(true);
        const entries = await fetchHistory(job);
        assertAccount(job.token, job.account);
        const meta = await completeProjectColors(job, entries);
        assertAccount(job.token, job.account);
        if (!formArea || !onTimer()) throw new Error('Timer page changed. Open Import recent again.');
        refreshFavoriteColors(job.data, meta);
        const data = job.data;
        // Catalog colors win; otherwise use the API's project metadata for
        // all entries with that project, even if the newest row lacks it.
        const unique = aggregate(entries.map(f => {
          const related = meta.get(projectKey(f));
          return related ? { ...f, project_color: related.project_color,
            project_name: f.project_name || related.project_name } : f;
        }), data);
        importJob = null;
        editing = true; render(); formArea.replaceChildren();
        const box = el('div', null, 'editor'); box.append(el('strong', 'Import recent timers'));
        box.append(el('small', 'Click a timer to add it directly. Past 30 days · most used first.'));
        const search = el('input'); search.placeholder = 'Search timers…'; box.append(search);
        const results = el('div', null, 'results'); box.append(results);
        function show() {
          const scroll = results.scrollTop;
          const existing = new Set(items().map(f => signature(f, data)));
          results.replaceChildren(); const q = search.value.toLowerCase();
          for (const f of unique.filter(x => [label(x), x.project_name, x.workspace_name].join(' ').toLowerCase().includes(q))) {
            const count = `${f.uses} ${f.uses === 1 ? 'use' : 'uses'}`, key = signature(f, data);
            const added = existing.has(key);
            const row = btn(null, `${added ? 'Already added' : 'Add'} ${label(f)} · ${count}`, () => safe(() => {
              assertAccount(job.token, job.account);
              const list = items();
              if (!list.some(item => signature(item, data) === key)) {
                const { uses, last_start, ...favorite } = f;
                persist([...list, favorite]);
                notify('Favorite added.');
              } else notify('This favorite is already added.');
              // Keep the import open, including the search and scroll position.
              const top = box.getBoundingClientRect().top;
              render(); show();
              const shell = box.closest('.shell');
              if (shell) shell.scrollTop += box.getBoundingClientRect().top - top;
            }), 'import-row', added);
            if (added) row.setAttribute('data-import-added', '');
            const detail = el('div', null, 'detail'), name = el('div', null, 'name');
            name.append(projectDot(f), el('span', label(f), 'name-text')); detail.append(name);
            if (f.project_name && f.project_name !== label(f)) detail.append(el('small', f.project_name));
            const meta = el('div', null, 'import-meta');
            meta.append(el('span', count, 'usage-count'), el('span', added ? '✓ Added' : '+ Add', 'import-action'));
            row.append(detail, meta);
            row.title += ' · last started ' + new Date(f.last_start).toLocaleString();
            results.append(row);
          }
          if (!results.childElementCount) results.append(el('small', 'No matching timers.'));
          results.scrollTop = scroll;
        }
        search.addEventListener('input', show); show();
        // Created while run() is busy; only unadded rows unlock after loading.
        box.append(btn('Done', 'Close import', closeEditor)); formArea.append(box);
        notify('');
      } catch (error) {
        // Keep completed windows in memory on quota/rate errors; the next click
        // resumes the same 30-day snapshot instead of wasting more API calls.
        if (error.status === 402 || error.status === 429) {
          error.message += ' Click Import recent again after the wait to resume the same 30-day window.';
        } else importJob = null;
        throw error;
      }
    });
  }
  function settings() {
    editing = true; render(); formArea.replaceChildren();
    const form = el('form', null, 'editor'); form.append(el('strong', 'Connect Toggl account'));
    const link = el('a', 'Find your API token in Profile settings'); link.href = 'https://track.toggl.com/profile'; link.target = '_blank'; link.rel = 'noopener noreferrer'; form.append(link);
    const input = field(form, 'API token', el('input')); input.type = 'password'; input.autocomplete = 'off'; input.required = true;
    input.placeholder = state.token ? 'Enter a new token' : 'Paste API token';
    form.append(el('small', 'Saved in your userscript manager, not in page localStorage. Sent only to api.track.toggl.com. Use the same account as the web app.'));
    const actions = el('div', null, 'actions'); const submit = el('button', 'Connect', 'primary'); submit.type = 'submit';
    actions.append(submit, btn('Cancel', 'Cancel settings', closeEditor)); form.append(actions);
    if (state.token) form.append(btn('Disconnect', 'Remove saved API token', () => {
      const latest = read(); state = { ...latest, token: '', account: '' }; GM_setValue(KEY, state); catalog = null; importJob = null; notify('Disconnected. Saved favorites retained.'); closeEditor();
    }));
    form.addEventListener('submit', e => { e.preventDefault(); const token = input.value.trim(); run(async () => {
      const response = await request('GET', '/me', undefined, token); const data = response?.data ?? response;
      if (!data?.id) throw new Error('Unable to verify this token.');
      const latest = read(); state = { ...latest, token, account: String(data.id) }; GM_setValue(KEY, state); catalog = null; importJob = null;
      notify('Connected to Toggl.'); closeEditor();
    }); });
    formArea.append(form); input.focus();
  }
  function reorder(fromId, toId) {
    refreshState(); const list = items();
    persist(move(list, list.findIndex(f => f.id === fromId), list.findIndex(f => f.id === toId))); render();
  }
  function safe(action) { try { action(); } catch (e) { notify(e.message, true); } }
  function bugReportURL(info = {}, agent = '', pathname = '') {
    const browsers = [['Edge', /Edg\/([\d.]+)/], ['Opera', /OPR\/([\d.]+)/],
      ['Firefox', /Firefox\/([\d.]+)/], ['Chrome', /(?:Chrome|CriOS)\/([\d.]+)/],
      ['Safari', /Version\/([\d.]+).*Safari\//]];
    const detected = browsers.find(([, pattern]) => pattern.test(agent));
    const browser = detected ? `${detected[0]} ${agent.match(detected[1])[1]}` : 'Browser version: please fill in';
    const manager = `${info?.scriptHandler || 'Userscript manager'} ${info?.version || '(version: please fill in)'}`;
    const url = new URL(SUPPORT_URL);
    url.searchParams.set('script', `Toggl Track — Local Favorites ${VERSION}`);
    url.searchParams.set('environment', `${browser}; ${manager}`);
    url.searchParams.set('page', /^\/timer\/?$/.test(pathname) ? 'track.toggl.com/timer' : 'track.toggl.com/[path omitted]');
    return url.href;
  }
  function reportLink() {
    const link = el('a', 'Report', 'menu-item');
    link.target = '_blank'; link.rel = 'noopener noreferrer';
    const update = () => { link.href = bugReportURL(typeof GM_info === 'object' ? GM_info : {}, navigator.userAgent, location.pathname); };
    update(); link.addEventListener('click', update); link.addEventListener('contextmenu', update);
    return link;
  }
  function closeMenu(focus = false) {
    if (!menuOpen) return;
    menuOpen = false; render();
    if (focus) content?.querySelector('.menu-toggle')?.focus({ preventScroll: true });
  }
  function menuAction(text, action, disabled = false) {
    return btn(text, text, () => { menuOpen = false; action(); }, 'menu-item', disabled);
  }
  function toggleManaging() {
    managing = !managing; dragId = null; render();
    content.querySelector('.menu-toggle')?.focus({ preventScroll: true });
  }
  function render() {
    if (!content) return;
    content.replaceChildren();
    const header = el('div', null, 'heading');
    header.append(el('strong', managing ? '★ Favorites · Editing' : '★ Favorites'));
    header.title = `Toggl Track — Local Favorites v${VERSION} · F: show / hide`;
    const menu = btn('☰', 'Favorites menu', () => {
      menuOpen = !menuOpen; render();
      content.querySelector('.menu-toggle')?.focus({ preventScroll: true });
    }, 'menu-toggle');
    menu.setAttribute('aria-expanded', String(menuOpen));
    menu.setAttribute('aria-controls', 'tlf-favorites-menu');
    header.append(menu); content.append(header);
    if (menuOpen) {
      const actions = el('div', null, 'favorites-menu'); actions.id = 'tlf-favorites-menu';
      actions.append(menuAction(managing ? 'Done editing' : 'Edit list', toggleManaging, editing || (!managing && !items().length)),
        menuAction('New favorite', () => editor(), editing || !state.token),
        menuAction('Import recent', importEntries, editing || !state.token),
        menuAction('Update colors', refreshColors, editing || !state.token || !items().some(f => id(pid(f)))),
        menuAction('Settings', settings, editing), reportLink());
      content.append(actions);
    }
    if (!state.token) content.append(el('p', 'Connect your API token in Settings.', 'muted'));
    else if (!items().length) content.append(el('p', 'Add a favorite or import a recent timer.', 'muted'));
    const list = el('div', null, managing ? 'list managing' : 'list');
    items().forEach((f, index, all) => {
      const row = el('div', null, 'favorite'); row.draggable = managing && !busy && !editing; row.dataset.id = f.id;
      if (managing) row.append(el('span', '⠿', 'grip'));
      row.append(btn('▶', 'Start ' + label(f), () => start(f), 'play', editing || !state.token));
      const detail = el('div', null, 'detail'), name = el('div', null, 'name'), caption = el('div', null, 'favorite-caption');
      caption.append(el('span', label(f), 'name-text'));
      if (f.project_name && f.project_name !== label(f)) {
        const project = el('span', null, 'project-inline');
        project.append(el('span', '·', 'project-divider'), document.createTextNode(' ' + f.project_name));
        caption.append(document.createTextNode(' '), project);
      }
      name.append(projectDot(f), caption); detail.append(name);
      const meta = [f.task_name !== label(f) ? f.task_name : '', f.billable ? '$' : ''].filter(Boolean).join(' · ');
      if (meta) detail.append(el('small', meta)); row.append(detail);
      row.append(el('kbd', index < 10 ? String(index) : '—'));
      if (managing) {
        const controls = el('div', null, 'controls');
        controls.append(btn('↑', 'Move up', () => safe(() => reorder(f.id, all[index-1].id)), 'icon', editing || index === 0),
          btn('↓', 'Move down', () => safe(() => reorder(f.id, all[index+1].id)), 'icon', editing || index === all.length-1),
          btn('✎', 'Edit ' + label(f), () => editor(f), 'icon', editing || !state.token),
          btn('×', 'Remove ' + label(f), () => safe(() => { if (confirm(`Remove favorite “${label(f)}”?`)) { refreshState(); persist(items().filter(x => x.id !== f.id)); render(); } }), 'icon', editing));
        row.append(controls);
        row.addEventListener('dragstart', e => { if (!row.draggable) { e.preventDefault(); return; } dragId = f.id; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', f.id); });
        row.addEventListener('dragover', e => { if (!row.draggable || !dragId || dragId === f.id) return; e.preventDefault(); e.dataTransfer.dropEffect = 'move'; row.classList.add('target'); });
        row.addEventListener('dragleave', () => row.classList.remove('target'));
        row.addEventListener('drop', e => { if (!row.draggable || !dragId) return; e.preventDefault(); const from = dragId; dragId = null; safe(() => reorder(from, f.id)); });
        row.addEventListener('dragend', () => { dragId = null; shadow.querySelectorAll('.target').forEach(x => x.classList.remove('target')); });
      }
      list.append(row);
    });
    content.append(list);
    // Editor controls are created during async actions; unlock them after completion.
    if (formArea) for (const control of formArea.querySelectorAll('button,input,select')) control.disabled = busy || control.hasAttribute('data-import-added');
    notify(message, isError);
  }
  const style = `
    :host{display:block; height:100%; color-scheme:light dark; font:14px/1.4 system-ui,sans-serif; color:var(--fg); --bg:#faf7f5;--card:#fff;--fg:#302039;--muted:#766b7a;--border:#ded8df;--accent:#9448a1;--chip:#f0e8f2;--err:#b42318;--project-neutral:#8d8293;--swatch-outline:#8b8191;}
    @media(prefers-color-scheme:dark){:host{--bg:#201923;--card:#302735;--fg:#f4eaf7;--muted:#c4b5c8;--border:#55475c;--accent:#e3a4ef;--chip:#47344d;--err:#ffa6a0;--project-neutral:#a79bad;--swatch-outline:#b9acbf;}}
    :host([hidden]){display:none!important}.resize-handle{position:absolute;left:0;top:0;bottom:0;width:8px;cursor:ew-resize;touch-action:none;z-index:2;outline-offset:-2px}.resize-handle:hover,.resize-handle:focus-visible,:host(.resizing) .resize-handle{background:var(--accent);opacity:.45}
    *{box-sizing:border-box} .shell{height:100%; overflow:auto; padding:16px 12px; background:var(--bg);border-left:1px solid var(--border)}
    .card{padding:13px;border:1px solid var(--border);border-radius:12px;background:var(--card);}
    .heading,.actions{display:flex;align-items:center;gap:7px}.heading{margin-bottom:8px}.heading strong{font-size:15px;flex:1;min-width:0}.menu-toggle{padding:2px 8px;font-size:18px;line-height:1.3;border-color:transparent}.favorites-menu{display:grid;gap:2px;padding:4px;margin:0 0 8px;border:1px solid var(--border);border-radius:8px;background:var(--card)}.menu-item{display:block;text-align:left;padding:5px 8px;border:0;text-decoration:none;border-radius:5px;font:inherit;color:var(--fg)}.menu-item:hover:not(:disabled){background:var(--chip);color:var(--accent)}kbd,small,.muted{color:var(--muted);font-size:12px}
    button,input,select{font:inherit;color:inherit;border:1px solid var(--border);border-radius:6px;background:var(--card);padding:6px 9px;min-width:0}button{cursor:pointer}button:hover:not(:disabled){border-color:var(--accent);color:var(--accent)}button:disabled{opacity:.4;cursor:default}.icon{border-color:transparent;padding:3px 6px}.primary{background:var(--chip);color:var(--accent);font-weight:650}.list{display:grid;gap:4px}.list.managing{gap:7px}.favorite{display:grid;grid-template-columns:28px minmax(0,1fr) 22px;gap:5px;align-items:center;background:var(--chip);border:1px solid transparent;border-radius:9px;padding:4px 6px}.list.managing .favorite{grid-template-columns:13px 28px minmax(0,1fr) 22px;padding:7px 5px}.favorite.target{border-color:var(--accent)}.grip{cursor:grab;color:var(--muted)}.detail{min-width:0}.name{display:flex;gap:6px;align-items:center}.name-text{overflow-wrap:anywhere;font-weight:550}.favorite-caption{flex:1;min-width:0;overflow-wrap:anywhere}.project-inline{display:inline-block;max-width:100%;color:var(--muted);font-size:12px;overflow-wrap:anywhere;vertical-align:baseline}.project-divider{font-weight:700}.dot{flex:0 0 10px;height:10px;border-radius:50%;background-color:var(--project-neutral);box-shadow:0 0 0 1px var(--swatch-outline)}.play{font-size:13px;color:var(--accent);padding:4px;line-height:1.4}.controls{grid-column:3/-1;display:flex;justify-content:flex-end;gap:3px}.controls button{font-size:12px;line-height:1;padding:3px 6px}.detail small{display:block;overflow-wrap:anywhere}kbd{text-align:center;font-family:inherit}.muted{margin:12px 0 0}.editor{margin-top:12px;display:grid;gap:10px;border-top:1px solid var(--border);padding-top:12px}.field{display:grid;gap:4px;font-size:12px}.field input,.field select{width:100%;font-size:13px}.field input[type=checkbox]{width:auto;justify-self:start}.results{display:grid;gap:4px;max-height:300px;overflow:auto}.import-row{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px;align-items:center;text-align:left;overflow-wrap:anywhere}.import-meta{display:grid;text-align:right;gap:2px}.import-action{color:var(--accent);font-weight:600;font-size:12px;white-space:nowrap}.import-row[data-import-added]{opacity:.8}.import-row[data-import-added] .import-action{color:var(--muted)}.usage-count{color:var(--muted);font-size:12px;white-space:nowrap;font-variant-numeric:tabular-nums}.status{margin:0 0 8px;font-size:12px;overflow-wrap:anywhere;color:var(--muted)}.status:empty{display:none}.error{color:var(--err)}a{color:var(--accent)}
  `;
  const layout = document.createElement('style'); layout.id = LAYOUT_ID;
  layout.textContent = `body.tlf-layout{display:grid!important;grid-template-columns:minmax(0,1fr) var(--tlf-panel-width,320px)!important;align-items:start!important;width:100%!important;min-width:0!important}body.tlf-layout > .tlf-app{grid-column:1!important;grid-row:1!important;width:100%!important;min-width:0!important;max-width:100%!important;box-sizing:border-box!important}body.tlf-layout > #${HOST}{grid-column:2;grid-row:1;position:sticky;top:0;align-self:start;height:100dvh;min-width:0;width:100%;z-index:1}body > #${HOST}[hidden]{display:none!important}body.tlf-resizing{cursor:ew-resize!important;user-select:none!important}`;
  document.head.append(layout);
  const maxWidth = () => Math.max(MIN_WIDTH, innerWidth - MIN_APP_WIDTH);
  const clampWidth = value => Math.min(maxWidth(), Math.max(MIN_WIDTH, Math.round(value)));
  function syncLayout() {
    const show = Boolean(host?.isConnected && panelVisible && onTimer());
    document.body.classList.toggle('tlf-layout', show);
    root?.classList.toggle('tlf-app', show);
    if (host) host.hidden = !show;
    if (show) {
      const width = clampWidth(preferredWidth);
      document.body.style.setProperty('--tlf-panel-width', width + 'px');
      resizeHandle?.setAttribute('aria-valuemin', String(MIN_WIDTH));
      resizeHandle?.setAttribute('aria-valuemax', String(maxWidth()));
      resizeHandle?.setAttribute('aria-valuenow', String(width));
    } else document.body.style.removeProperty('--tlf-panel-width');
  }
  function finishResize() {
    if (!resizing) return;
    const { pointerId, changed } = resizing; resizing = null;
    document.body.classList.remove('tlf-resizing'); host?.classList.remove('resizing');
    if (resizeHandle?.hasPointerCapture(pointerId)) resizeHandle.releasePointerCapture(pointerId);
    if (changed) safe(() => GM_setValue(WIDTH_KEY, preferredWidth));
  }
  function createResizeHandle() {
    const handle = el('div', null, 'resize-handle');
    handle.tabIndex = 0; handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-orientation', 'vertical');
    handle.setAttribute('aria-label', 'Resize favorites panel');
    handle.title = 'Drag to resize favorites panel';
    handle.addEventListener('pointerdown', e => {
      if (e.button !== 0 || !e.isPrimary || resizing || !panelVisible) return;
      e.preventDefault();
      resizing = { pointerId: e.pointerId, x: e.clientX, width: clampWidth(preferredWidth), changed: false };
      handle.setPointerCapture(e.pointerId);
      document.body.classList.add('tlf-resizing'); host.classList.add('resizing');
    });
    handle.addEventListener('pointermove', e => {
      if (!resizing || resizing.pointerId !== e.pointerId) return;
      const width = clampWidth(resizing.width + resizing.x - e.clientX);
      if (!resizing.changed && width === resizing.width) return;
      preferredWidth = width; resizing.changed = true; syncLayout();
    });
    for (const event of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      handle.addEventListener(event, e => { if (resizing?.pointerId === e.pointerId) finishResize(); });
    }
    handle.addEventListener('keydown', e => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const width = clampWidth(preferredWidth);
      const next = { ArrowLeft: width + 16, ArrowRight: width - 16, Home: MIN_WIDTH, End: maxWidth() }[e.key];
      if (next === undefined) return;
      e.preventDefault(); e.stopPropagation();
      preferredWidth = clampWidth(next); syncLayout(); safe(() => GM_setValue(WIDTH_KEY, preferredWidth));
    });
    return handle;
  }
  function appRoot() {
    const direct = [...document.body.children].filter(x => x.id !== HOST && !['SCRIPT','STYLE','LINK','IFRAME','NOSCRIPT'].includes(x.tagName));
    const known = direct.find(x => ['root', 'app', '__next'].includes(x.id) && x.getBoundingClientRect().width > 100);
    if (known) return known;
    return direct.filter(x => { const r = x.getBoundingClientRect(); return r.width > innerWidth * .55 && r.height > innerHeight * .4; })
      .sort((a,b) => b.getBoundingClientRect().width * b.getBoundingClientRect().height - a.getBoundingClientRect().width * a.getBoundingClientRect().height)[0];
  }
  function onTimer() { return /^\/timer\/?$/.test(location.pathname) && desktop.matches; }
  function mount() {
    if (!onTimer()) {
      finishResize();
      document.body.classList.remove('tlf-layout'); document.body.style.removeProperty('--tlf-panel-width');
      root?.classList.remove('tlf-app'); host?.remove();
      root = host = shadow = content = status = formArea = resizeHandle = null;
      editing = managing = menuOpen = false; panelVisible = true; dragId = null; return;
    }
    if (host?.isConnected && root?.isConnected) return;
    const app = appRoot(); if (!app) return;
    finishResize();
    root?.classList.remove('tlf-app'); host?.remove(); root = app;
    host = el('aside'); host.id = HOST; host.setAttribute('aria-label', 'Local Toggl favorites');
    shadow = host.attachShadow({ mode: 'open' }); const css = el('style', style);
    const shell = el('div', null, 'shell'), card = el('div', null, 'card');
    content = el('div'); status = el('div', null, 'status'); status.setAttribute('role', 'status');
    formArea = el('div'); card.append(content, status, formArea); shell.append(card);
    resizeHandle = createResizeHandle(); shadow.append(css, resizeHandle, shell); document.body.append(host);
    syncLayout(); refreshState(); render();
  }
  function ignoreKey(e) {
    return e.defaultPrevented || e.repeat || e.isComposing || e.ctrlKey || e.altKey || e.metaKey || e.shiftKey ||
      e.composedPath().some(x => x instanceof Element && (x.isContentEditable || x.matches('input,textarea,select,[role="textbox"],[role="combobox"],[contenteditable]:not([contenteditable="false"])'))) ||
      !!document.querySelector('[role="dialog"][aria-modal="true"],dialog[open]');
  }
  window.addEventListener('resize', syncLayout);
  document.addEventListener('click', e => {
    if (menuOpen && !e.composedPath().some(x => x instanceof Element &&
      (x.classList.contains('favorites-menu') || x.classList.contains('menu-toggle')))) closeMenu();
  });
  document.addEventListener('keydown', e => {
    if (!onTimer() || !host?.isConnected || ignoreKey(e)) return;
    if (e.key === 'Escape' && menuOpen) {
      e.preventDefault(); e.stopImmediatePropagation(); closeMenu(true); return;
    }
    if (e.key.toLowerCase() === 'f' || e.code === 'KeyF') {
      e.preventDefault(); e.stopImmediatePropagation();
      finishResize(); closeMenu(); panelVisible = !panelVisible; syncLayout(); return;
    }
    if (busy || editing || !/^[0-9]$/.test(e.key)) return;
    refreshState(); const f = items()[Number(e.key)]; if (!state.token || !f) return;
    e.preventDefault(); e.stopImmediatePropagation(); start(f);
  }, true);
  // Track SPA visits promptly where supported, with polling for other browsers
  // and DOM replacement. No background API polling.
  window.navigation?.addEventListener('currententrychange', mount);
  window.addEventListener('popstate', mount);
  setInterval(mount, 500); mount();
})();
