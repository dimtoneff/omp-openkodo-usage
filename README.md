# omp-openkodo-usage

An omp extension that shows your OpenKodo credit and request usage in a small panel above the prompt composer. It activates only while the current model is an OpenKodo model, polls the OpenKodo usage endpoint every five minutes by default, and lets you toggle the panel, force a refresh, or change the interval with the `/openkodo` slash command. The panel is presentation only: it never changes model settings or spends anything.

## Features

- Appears automatically when the active model belongs to OpenKodo (provider id `openkodo`, or a base URL on `openkodo.ai` / any subdomain of it) and disappears when you switch to another provider.
- Renders a 28-cell ANSI meter per limit with a percentage, spend, and reset countdown:
  - `month` - included credits versus remaining credits, with the renewal countdown from `period_end`.
  - `5 hours` - rolling 5-hour spend versus the 5-hour credit allowance, with when the window frees up.
  - `7 days` - rolling 7-day spend versus the weekly allowance.
- Footer shows remaining credits plus 5-hour and 7-day request counts.
- Bars turn yellow at 70 percent and red at 90 percent.
- Every server-derived string is stripped of ANSI escapes and control characters, capped at 160 characters, and has the API key redacted before display.
- Slash autocomplete for `/openkodo` reflects whether the panel is currently on or off.
- Panel on/off state and poll interval persist per session branch and survive a restart.

## Commands / Usage

### `/openkodo`

Toggles the panel. `on` shows it, `off` hides it, `refresh` fetches immediately, and `interval <seconds>` changes the poll period.

| Subcommand | Behavior |
| --- | --- |
| `/openkodo` (no argument) | Toggles the panel between on and off. |
| `/openkodo on` | Enables the panel. If the current model is not an OpenKodo model it reports `OpenKodo panel: on (visible when an OpenKodo model is active)`. |
| `/openkodo off` | Disables the panel and removes the widget. |
| `/openkodo refresh` | Forces a fetch (aborting any in-flight request). Warns `OpenKodo panel is only shown with an OpenKodo model while on` when the panel is off or the model is not OpenKodo. |
| `/openkodo interval` | Reports the current interval, e.g. `OpenKodo refresh interval: 5m`. |
| `/openkodo interval <seconds>` | Sets the poll interval, persists it, restarts the poll timer, and confirms with the formatted duration. |
| `/openkodo interval abc` | Reports `Usage: /openkodo interval <seconds>`. |
| anything else | Reports `Usage: /openkodo [on|off|refresh|interval <seconds>]`. |

The interval must be between 5 and 86400 seconds (5 seconds to 24 hours); out-of-range values warn `Refresh interval must be between 5 and 86400 seconds` and are ignored.

The command is only available in the main TUI. Called from a subagent or a non-TUI context (for example a headless run) it does nothing, and warns `OpenKodo panel is only available in the TUI` when a UI is present.

## Installation

This is a source-linked omp extension: omp loads `index.ts` directly, there is no published package.

```bash
omp plugin link <path-to-omp-openkodo-usage>
```

Verify it registered:

```bash
omp plugin list
omp plugin doctor
```

The extension declares its entry point in `package.json` under `omp.extensions` as `./index.ts`.

## Configuration & State

There are no environment variables or settings files. Everything is kept in the session branch as custom entries of type `openkodo-usage.enabled`, written with `pi.appendEntry` and shaped `{ enabled: boolean, pollMs: number }`.

- Defaults: `enabled: true`, `pollMs: 300000` (5 minutes).
- On session start, and after switching, branching, or clearing, the extension scans the branch backwards for the newest saved entry. A `reset_boundary` entry stops the scan, so `/clear` restores the defaults (panel on, 5-minute poll).
- `pollMs` is accepted only when it is a finite number within 5 seconds to 24 hours; otherwise the default is used.
- If saving fails, the in-memory setting still applies for the session and a warning is shown.

Runtime constants:

| Constant | Value | Meaning |
| --- | --- | --- |
| `MODEL_CHECK_MS` | 1000 | How often the active model is re-checked. |
| `DEFAULT_POLL_MS` | 300000 | Default usage poll (5 minutes). |
| `MIN_POLL_MS` / `MAX_POLL_MS` | 5000 / 86400000 | Allowed interval range. |
| `FETCH_TIMEOUT_MS` | 10000 | Per-request timeout. |
| `MAX_ERROR_LENGTH` | 160 | Cap on displayed error text. |

## API access and base URL resolution

The extension calls `GET <base>/api/plugin/usage` with `Authorization: Bearer <key>`, `accept: application/json`, `user-agent: omp-openkodo-usage/1.0.0`, and `redirect: "error"`. The API key is resolved at request time from omp's model registry for the active model and session; it is never stored by the extension and never printed.

Base URL selection, in order:

1. The model's own `baseUrl`.
2. The provider base URL from the model registry.
3. `https://api.openkodo.ai/v1`.

`openKodoUsageUrl` then normalizes it: it parses the URL, requires `https` (plain `http` is allowed only for loopback hosts such as `localhost` or `127.0.0.1`), trims trailing slashes, strips a trailing `/v1`, and appends `/api/plugin/usage`. So the default resolves to `https://api.openkodo.ai/api/plugin/usage`, and a custom gateway `https://proxy.example.com/api/v1/` resolves to `https://proxy.example.com/api/v1/api/plugin/usage`. An unparseable value raises `invalid OpenKodo base URL`; a non-HTTPS non-loopback value raises `OpenKodo base URL must use https`.

The response is normalized into `OpenKodoUsage`; only string metadata fields (`plan`, `plan_code`, `email`, `oldest_5h`, `oldest_7d`, `period_end`) and finite numeric fields (`credits_remaining_micros`, `credits_included_micros`, `cost_5h_micros`, `credits_per_5h_micros`, `cost_7d_micros`, `credits_per_week_micros`, `requests_5h`, `requests_7d`, `requests_limit_5h`) are kept. Unknown fields are ignored.

## Error handling

Errors are shown as a dim line in the panel; existing usage stays on screen when a later refresh fails.

| Situation | Message |
| --- | --- |
| No credential for the model | `no OpenKodo API key configured` (no request is made) |
| Credential lookup threw | `could not resolve OpenKodo API key` (generic; the raw error never surfaces) |
| Request exceeded 10 seconds | `request timed out` |
| Network, redirect, or body-read failure | `cannot reach OpenKodo` |
| HTTP 401 or 403 | `invalid API key` |
| Other non-2xx | `HTTP <status>`, plus `: <message>` when the JSON body has a string `error.message` |
| Malformed JSON body on a 2xx | `invalid OpenKodo response` |
| Bad base URL | `invalid OpenKodo base URL` / `OpenKodo base URL must use https` |

Any error that does not match the known safe shapes is replaced with `cannot reach OpenKodo`. Server messages are redacted of the API key, stripped of ANSI/control characters, collapsed, trimmed, and capped at 160 characters.

Concurrency details: only one request runs at a time. A routine poll that arrives during a request queues exactly one follow-up; a forced refresh aborts the current request and starts a new one. Results from a request whose model, session, or generation changed are discarded silently.

## Architecture

| File | Responsibility |
| --- | --- |
| `index.ts` | Extension factory: OpenKodo model gating, visibility state machine, request lifecycle and generation guards, 1-second model check and poll timers, session lifecycle handlers (`session_start`, `session_switch`, `session_branch`, `session_tree`, `session_clear`, `session_shutdown`), branch-state persistence, the `/openkodo` command and its argument completions, and slash autocomplete decoration. |
| `usage.ts` | Pure-ish model/URL/network layer: `isOpenKodoModel`, `openKodoUsageUrl`, `sanitizeServerText`, `redactSecret`, `fetchOpenKodoUsage`, the `OpenKodoUsage` interface, error mapping, and response normalization. |
| `panel.ts` | Pure rendering: `buildPanelLines` plus helpers `formatDuration`, `formatCommas`, `formatUsd`, `percent`, and `untilWindowStart`; owns the ANSI colors, 28-cell bars, and 8-line cap. |
| `package.json` | Extension manifest (`omp.extensions: ["./index.ts"]`). |

The widget is registered under the key `openkodo.usage` with `placement: "aboveEditor"`, so it sits directly above the prompt composer in the main TUI.

## Development

Requires Bun and the omp host packages (`@oh-my-pi/pi-coding-agent` provides the extension types).

Typecheck and bundle without emitting into the extension directory:

```bash
bun build index.ts --target=bun --outfile=/tmp/omp-openkodo-usage-bundle.js
```

Then link the source directory and restart omp to load it:

```bash
omp plugin link <path-to-omp-openkodo-usage>
```

Manual check: select an OpenKodo model, confirm the panel appears above the editor, then exercise `/openkodo off`, `/openkodo on`, `/openkodo refresh`, `/openkodo interval 60`, and `/clear` (which resets to on and 5 minutes).
