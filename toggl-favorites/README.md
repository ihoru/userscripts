# Toggl Track — Local Favorites

Keep independent local timer presets in a resizable sidebar on Toggl Track's desktop Timer page. This is separate from [Toggl Auto Favorites](../toggl-auto-favorites/), which opens Toggl's native sidebar. Disable the latter if you do not want both sidebars.

[Install / update](https://ihoru.github.io/userscripts/toggl-favorites/toggl-favorites.user.js) · [Changelog](CHANGELOG.md) · [Report a bug](https://github.com/ihoru/userscripts/issues/new?template=bug_report.yml)

## Installation and updates

1. Install Tampermonkey, open the installation link, and confirm the permissions.
2. Open [Toggl Track Timer](https://track.toggl.com/timer), choose **☰ → Settings**, and enter your API token from [Toggl Profile](https://track.toggl.com/profile). Use the same account as the web app.
3. Choose **New favorite** or **Import recent** to save a timer.

Current version: **0.3.2**. Users of the earlier local file can install from the same public link after the release is published; the script name, namespace and favorites storage key are unchanged. Future updates arrive through the userscript manager.

## Controls

- **▶** starts a favorite. **0–9** start the first ten favorites; later favorites have no keyboard shortcut. Keys are not intercepted when typing, using modifiers or interacting with a modal dialog.
- **F** shows or hides the sidebar and releases the space for Toggl. The sidebar starts visible on a new Timer visit. Drag its left edge to resize; the last selected width is saved. The resize border also supports arrow keys and Home/End when focused.
- **☰ → Edit list** reveals drag-and-drop handles, move buttons, edit and remove. **Done editing** returns to compact mode. The order determines shortcuts.
- **Import recent** groups identical presets by workspace, project, task, description, tags and billable state, and ranks them by number of entries and then the latest start. Click **+ Add** to append a preset without editing. Already-saved presets are marked **Added**, and existing Favorites stay in order.
- **Update colors** fetches current project colors, including archived projects where accessible. Colors also refresh on import; projects without a known color use a neutral swatch or the last known color. The panel follows light/dark system preferences.
- **Report** opens a GitHub issue draft containing only the script, browser and userscript manager versions and sanitized Timer route. Review the draft before submitting.

## API, storage and limitations

Runs on [track.toggl.com/timer](https://track.toggl.com/timer), including SPA navigation, on desktop viewports at least 960 pixels wide. It adds a separate panel by dividing the available page width; it does not clone or require Toggl's native Favorites feature. A Toggl layout change may require an update.

The script uses Toggl Track API v9 over HTTPS. It sends the API token only to api.track.toggl.com via the userscript manager's privileged request capability. The token and account-specific favorites are kept in the manager's storage, not page localStorage; the preferred width has its own storage key. Disconnecting removes the token while preserving saved favorites. If the account or token changes in another tab, an open editor cannot save its old draft into the new account. Never include a token or real timer descriptions in a bug report.

There is no background API polling. Timer start checks the current entry, stops it if necessary, creates the selected timer, and reloads the page after creation is confirmed only if you are still on the same Timer visit and connected account. Navigation to another page or a later Timer visit does not trigger a reload. If creation fails after stopping the prior timer, the script warns you; check Toggl before retrying. Archived or inaccessible projects and tasks may not permit a new timer.

Import uses a rolling 30-day window based on entry start times. The [time entry API](https://engineering.toggl.com/docs/track/tracking/) returns at most 1000 entries per request, so saturated date ranges are split and entry IDs are deduplicated. If a saturated range cannot be split further, the script reports an error instead of displaying a truncated history. The [API quota](https://engineering.toggl.com/docs/track/) for user-level endpoints is 30 requests per hour; requests are spaced at least one second apart, and the import can resume in the same tab after a quota or rate-limit error. No real account data is used in tests.

## Validation

Run `npm run test:browser -- toggl-favorites/tests/browser.spec.cjs` from the repository root. Chromium fixtures use invented timer history and mock all Toggl API requests. They cover date-range limits, deduplication, sorting, colors, favorites order, API errors, direct import, compact editing, resize, visibility shortcuts, report links, account changes during editing or start, and navigation during an in-flight start. The live authenticated Toggl interface and userscript manager installation have not been independently validated by these fixtures.
