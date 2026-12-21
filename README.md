# omp-openkodo-usage

Shows OpenKodo credit and request usage in a panel above the prompt composer. The panel appears only while the active model is an OpenKodo model. It refreshes every five minutes by default while the panel is visible. Use `/openkodo` to toggle the panel, refresh it, or change the interval. The extension only displays data. It never changes model settings and never spends anything.

## Install

This is a source-linked omp extension. omp loads `index.ts` directly, and there is no published package. `package.json` declares the entry point under `omp.extensions` as `./index.ts`.

```bash
omp plugin link <path-to-omp-openkodo-usage>
```

Check that omp registered it:

```bash
omp plugin list
omp plugin doctor
```

## Commands

`/openkodo` works only in the main TUI. In a subagent or a non-TUI context it does nothing. When a UI exists but the context is not the main TUI, it warns `OpenKodo panel is only available in the TUI`.

| Command | Effect |
| --- | --- |
| `/openkodo` | Toggles the panel. |
| `/openkodo on` | Turns the panel on. If the active model is not OpenKodo, the confirmation adds `(visible when an OpenKodo model is active)`. |
| `/openkodo off` | Turns the panel off and removes it. |
| `/openkodo refresh` | Fetches now and aborts any request in flight. If the panel is off or the model is not OpenKodo, it warns `OpenKodo panel is only shown with an OpenKodo model while on`. |
| `/openkodo interval` | Reports the current interval, for example `OpenKodo refresh interval: 5m`. |
| `/openkodo interval <seconds>` | Sets the interval, saves it, restarts the refresh timer, and confirms with the formatted duration. |
| `/openkodo interval abc` | Reports `Usage: /openkodo interval <seconds>`. |
| Anything else | Reports `Usage: /openkodo [on|off|refresh|interval <seconds>]`. |

The interval must be between 5 and 86400 seconds, which is 5 seconds to 24 hours. A number outside that range warns `Refresh interval must be between 5 and 86400 seconds` and changes nothing.

Autocomplete for `/openkodo` lists `on`, `off`, `refresh`, and `interval`. The `/openkodo` slash item also shows whether the panel is on or off.

## Configuration and state

There are no environment variables and no settings file. The extension stores state in the session branch as custom entries of type `openkodo-usage.enabled`. Each entry holds `{ enabled: boolean, pollMs: number }` and is written with `pi.appendEntry`. Because the state lives in the branch, it survives an omp restart.

- Defaults: `enabled: true` and `pollMs: 300000`, which is five minutes.
- At session start, and after a switch, branch, tree change, or clear, the extension reads the branch backwards for the newest entry. A `reset_boundary` entry stops the read, so `/clear` restores the defaults.
- A saved `pollMs` is used only when it is a finite number from 5 seconds to 24 hours. Otherwise the default applies.
- When a save fails, the setting still applies for the session, and a warning is shown.

Runtime constants:

| Constant | Value | Purpose |
| --- | --- | --- |
| `MODEL_CHECK_MS` | 1000 | How often the active model is checked. |
| `DEFAULT_POLL_MS` | 300000 | Default refresh interval, five minutes. |
| `MIN_POLL_MS` | 5000 | Minimum refresh interval. |
| `MAX_POLL_MS` | 86400000 | Maximum refresh interval, 24 hours. |
| `FETCH_TIMEOUT_MS` | 10000 | Per-request timeout. |
| `MAX_ERROR_LENGTH` | 160 | Cap on displayed error text. |

## How it works

### Model detection

A model counts as OpenKodo when its provider id matches `openkodo` in any case, or when its base URL host is `openkodo.ai` or a subdomain of it. The extension checks the active model every second. When the model changes, it clears the old usage. If the new model is OpenKodo, it fetches usage for it.

### Panel layout

The widget is registered as `openkodo.usage` with `placement: "aboveEditor"`, so it sits directly above the prompt composer. The panel has at most 8 lines.

The header is `OpenKodo`. When usage exists and the server sends them, the header also shows the plan, plan code, and email.

Then come up to three meters, in this order:

- `month` compares included credits minus remaining credits against included credits. Its suffix is the renewal countdown from `period_end`.
- `5 hours` compares `cost_5h_micros` against `credits_per_5h_micros`. Its suffix counts down from `oldest_5h`.
- `7 days` compares `cost_7d_micros` against `credits_per_week_micros`. Its suffix counts down from `oldest_7d`.

A meter appears only when its limit is greater than zero. Each meter has a 28-cell bar, a percentage, the spend as `used / limit`, and a suffix when one applies. The bar is green below 70 percent, yellow from 70 percent, and red from 90 percent.

Suffixes are `renews in <duration>` or `renews now` for `month`. They are `frees up in <duration>`, `frees up now`, or `no usage yet` for the 5-hour and 7-day windows. A missing or invalid `period_end` leaves the `month` suffix empty.

The footer shows remaining credits. It adds 5-hour requests against their limit when `requests_limit_5h` is greater than zero, and the 7-day request count.

Without usage, the panel shows `loading usage…` while a request runs, or `usage unavailable` plus any error. With usage, a later error adds a dim line after the footer.

### Requests and base URLs

The extension sends `GET <base>/api/plugin/usage` with these options:

- `accept: application/json`
- `authorization: Bearer <key>`
- `user-agent: omp-openkodo-usage/1.0.0`
- `redirect: "error"`

It resolves the key at request time from omp's model registry for the active model and session. It never stores or prints the key.

Base URL selection, in order:

1. The model's own `baseUrl`.
2. The provider base URL from the model registry.
3. `https://api.openkodo.ai/v1`.

`openKodoUsageUrl` then normalizes the value. It parses the URL. It requires `https`, except that plain `http` is allowed for loopback hosts: `localhost`, `127.0.0.1`, `[::1]`, or `::1`. It trims trailing slashes and strips a trailing `/v1`, case-insensitive. Finally it appends `/api/plugin/usage`.

The default resolves to `https://api.openkodo.ai/api/plugin/usage`. `https://proxy.example.com/api/v1/` resolves to `https://proxy.example.com/api/api/plugin/usage`, because the `/v1` is stripped before the usage path is appended.

An unparseable value raises `invalid OpenKodo base URL`. A non-HTTPS value on a non-loopback host raises `OpenKodo base URL must use https`.

The response is normalized into `OpenKodoUsage`. The extension keeps these fields:

- String metadata: `plan`, `plan_code`, `email`, `oldest_5h`, `oldest_7d`, `period_end`.
- Finite numbers: `credits_remaining_micros`, `credits_included_micros`, `cost_5h_micros`, `credits_per_5h_micros`, `cost_7d_micros`, `credits_per_week_micros`, `requests_5h`, `requests_7d`, `requests_limit_5h`.

Unknown fields are ignored.

### Errors and concurrency

Errors appear as a dim line in the panel. Existing usage stays on screen when a later refresh fails.

| Situation | Message |
| --- | --- |
| No credential for the model | `no OpenKodo API key configured`. No request is made. |
| Credential lookup threw | `could not resolve OpenKodo API key`. The raw error never surfaces. |
| Request exceeded 10 seconds | `request timed out` |
| Network failure, redirect, or a body read error that is not a JSON syntax error | `cannot reach OpenKodo` |
| HTTP 401 or 403 | `invalid API key` |
| Other non-2xx | `HTTP <status>`, plus `: <message>` when the JSON body has a string `error.message` |
| Malformed JSON or unexpected body on a 2xx | `cannot reach OpenKodo` |
| Base URL cannot be parsed | `invalid OpenKodo base URL` |
| Base URL is not HTTPS and the host is not loopback | `OpenKodo base URL must use https` |

Any error that does not match a known safe message is replaced with `cannot reach OpenKodo`.

Server error messages have the API key replaced with `[redacted]` first. ANSI escapes and control characters then become spaces, whitespace collapses, and the text is trimmed and capped at 160 characters.

Only one request runs at a time. A routine refresh that arrives during a request queues exactly one follow-up. A forced refresh aborts the current request and starts a new one. A response is discarded silently when the model, session, or request generation changed while it was in flight.

## Files

| File | Responsibility |
| --- | --- |
| `index.ts` | Extension factory. It gates on the OpenKodo model and runs the visibility state machine. It owns the request lifecycle and generation guards, the 1-second model check and refresh timers, and the session lifecycle handlers: `session_start`, `session_switch`, `session_branch`, `session_tree`, `session_clear`, `session_shutdown`. It also persists branch state, registers `/openkodo`, and decorates slash autocomplete. |
| `usage.ts` | Model and URL checks, the network request, response normalization, error mapping, and text sanitizing. It exports `isOpenKodoModel`, `openKodoUsageUrl`, `sanitizeServerText`, `redactSecret`, `fetchOpenKodoUsage`, and the `OpenKodoUsage` interface. |
| `panel.ts` | Pure rendering. It exports `buildPanelLines` and the helpers `formatDuration`, `formatCommas`, `formatUsd`, `percent`, and `untilWindowStart`. It owns the ANSI colors, the 28-cell bars, and the 8-line cap. |
| `package.json` | Extension manifest. It declares `omp.extensions: ["./index.ts"]`. |

## Development

You need Bun and the omp host packages. `@oh-my-pi/pi-coding-agent` provides the extension types.

Bundle to a path outside the extension directory:

```bash
bun build index.ts --target=bun --outfile=../omp-openkodo-usage-bundle.js
```

Then link the source directory and restart omp:

```bash
omp plugin link <path-to-omp-openkodo-usage>
```

To check it in the TUI, select an OpenKodo model and confirm the panel appears above the editor. Then run `/openkodo off`, `/openkodo on`, `/openkodo refresh`, and `/openkodo interval 60`. Run `/clear` to confirm the panel returns to on with a 5-minute interval.
