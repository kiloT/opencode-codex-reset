# Codex Reset for OpenCode

See when OpenAI announces an extra **global Codex limit reset**. The OpenCode Desktop status bar shows the announced time in your time zone. Click it for the source post, forecasts and settings.

```text
◷  Codex reset · 29 Dec 11:00 – 30 Dec 11:00
```

If a post names only a day, the two times mark the boundaries of that day. The exact reset time is still unknown. If there is no announcement, you can show a forecast instead:

```text
≈  Codex reset · 90% within 24h
```

These are examples. A forecast can change, and an announcement alone does not confirm that a reset happened.

## Install

Use OpenCode Desktop with GUI plugin contract 1.22 (tested with OpenCode 2.6.7). Run:

```sh
opencode plugin add opencode-codex-reset@latest
```

Or add `"opencode-codex-reset@latest"` to the `plugins` array in `~/.config/opencode/opencode.jsonc`. Use one installation method. If you already use a local copy, replace its entry to avoid loading the plugin twice.

## Use

- **Click the status bar** or run **Codex Reset** from the command palette to open the overview.
- **Settings** lets you select local time or UTC, change the check interval and enable forecast percentages.
- **Reset notifications** are on by default. Each new announcement stays in the OpenCode window until you dismiss it. You can turn notifications off in Settings.
- **`/codex-reset`** checks the sources on demand and posts a report in the current session. It works without the Desktop panel.

The default interval is 30 minutes. Choose **Manual only** to turn off automatic checks. The interval selected in Desktop takes precedence over the config on the same machine. Some sources cache their results.

## How it works

The plugin looks for public posts by [Tibo Sottiaux](https://x.com/thsottiaux). It groups copies by post ID, distinguishes hints from announcements and tracks reports of completed resets. Relative dates such as “tomorrow” are interpreted in Pacific time before conversion to the display time zone. A day can span two local dates.

If the announcement has no readable date, the plugin looks for a time range from Codex Reset Observatory or a deadline from codex-resets.site. The tracker must reference the same post and have a current forecast. The overview identifies the source of the estimate.

For each of the next 24 and 48 hours, the plugin averages the available percentages separately and rounds the result to the nearest whole percent. The overview shows the input values and source count. Missing values do not count as zero. Forecasts older than two hours are excluded. Several sites may use the same underlying announcement.

**Announcement sources:** [codex-reset.com](https://codex-reset.com/) (`codex-reset`), [Tibo Reset](https://tiboreset.com/X-posts) (`tibo-posts`), [Reset Tracker](https://reset-tracker.com/codex/) (`reset-tracker`) and [whenreset.dev](https://whenreset.dev/) (`whenreset`).

**Forecast sources:** [Tibo Reset Forecast](https://tiboreset.com/forecast) (`tibo-forecast`, data from [codex-reset.com](https://codex-reset.com/)), [codex-resets.site](https://codex-resets.site/) (`codex-resets`) and [Codex Reset Observatory](https://codex.gussuriworks.com/en) (`observatory`).

## Configuration

To disable sources or set the default interval, use an object in the `plugins` array instead of a package string:

```json
{
  "plugins": [
    {
      "package": "opencode-codex-reset@latest",
      "options": {
        "intervalMinutes": 60,
        "disabledSources": ["observatory"]
      }
    }
  ]
}
```

Supported intervals in minutes: `2`, `5`, `10`, `15`, `30`, `60`, `120`, `360`, `720`, `1440`. Use `0` for manual checks only.

## Privacy

The OpenCode server sends requests to the enabled public trackers. These requests do not include your prompts, project files, API keys or account usage. Desktop keeps preferences and the last result locally. The plugin does not read your personal Codex limits or require a separate API key.

This is an independent community plugin. It is not affiliated with OpenAI or the trackers.

## Development

Run `npm test` with Node.js 22 or newer. Tests use local fixtures. The JavaScript entry points are ready to load without a build step.

[MIT license](LICENSE)
