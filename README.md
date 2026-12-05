# Useful userscripts

By [Igor Polyakov](https://github.com/ihoru). Licensed under [MIT](LICENSE).

[Report a bug](https://github.com/ihoru/userscripts/issues/new?template=bug_report.yml) using the template; omit vocabulary, account details and private identifiers.

Small browser scripts that automate repetitive tasks. Browse the [script catalog](https://ihoru.github.io/userscripts/) for descriptions and **Install / update** links.

## Scripts

| Name | Description | Install <br/> Update | Version <br/> Updated |
| --- | --- | --- | --- |
| [Google Calendar Autoconfirm](google-calendar-autoconfirm/) | Confirms only this occurrence for recurring event edits/deletions and repeating task saves, except in the full event editor. English interface only. | [Install <br/> Update](https://ihoru.github.io/userscripts/google-calendar-autoconfirm/google-calendar-autoconfirm.user.js) | 1.0.5 <br/> 2026-11-11 |
| [Toggl Track — Local Favorites](toggl-favorites/) | Adds independent local favorites, one-click history import, keyboard shortcuts and a resizable sidebar on the Toggl Timer page. Requires a Toggl API token. | [Install <br/> Update](https://ihoru.github.io/userscripts/toggl-favorites/toggl-favorites.user.js) | 0.3.1 <br/> 2026-12-05 |
| [Toggl Auto Favorites](toggl-auto-favorites/) | Opens Favorites and collapses expanded desktop navigation once per Timer visit. | [Install <br/> Update](https://ihoru.github.io/userscripts/toggl-auto-favorites/toggl-auto-favorites.user.js) | 1.0.0 <br/> 2026-09-10 |
| [DuoCards Auto Import](duocards-auto-import/) | Saves loaded import cards, resets duplicate progress, and logs completed actions. | [Install <br/> Update](https://ihoru.github.io/userscripts/duocards-auto-import/duocards-auto-import.user.js) | 1.1.3 <br/> 2026-11-28 |
| [GitLab → TopTracker](gitlab-toptracker/) | Adds a Start TopTracker link on issue pages and in the Work items panel on [git.psa-europe.com](https://git.psa-europe.com/). See [handler setup](gitlab-toptracker/README.md#desktop-handler-setup-linux) and [other GitLab hosts](gitlab-toptracker/README.md#using-another-gitlab-instance-or-gitlabcom). | [Install <br/> Update](https://ihoru.github.io/userscripts/gitlab-toptracker/gitlab-toptracker.user.js) | 0.1.3 <br/> 2026-11-10 |

## How to use

Install [Tampermonkey](https://www.tampermonkey.net/) in Chrome, then click a script's Install / update link and confirm in Tampermonkey. If Chrome displays source code, use Tampermonkey Dashboard → Utilities → Import from URL with the same link. Enable Chrome's Allow User Scripts setting if requested. Reload the target website after installation or an update. Finish any active DuoCards import before reloading so you do not lose its queue.

Tampermonkey checks the public script URLs for updates on its normal schedule when update checks are enabled. **Older ZIP installations need one manual update** to replace their disabled-update metadata. Script identity stays unchanged, so this updates the existing script. Future releases increment `@version`; never change `@name` or `@namespace` merely to release an update.

## Contributing and publishing

Read the [userscript guidelines](CONTRIBUTING.md) when adding, changing, testing, or releasing a script. They cover repository conventions, reliable automation, user controls, privacy, bug reports, and the release checklist.

The **Test and publish** workflow validates pull requests and pushes. Only successful checks on `main` deploy to [GitHub Pages](https://ihoru.github.io/userscripts/). There is no frontend framework or analytics.
