# omp-openkodo-usage

OpenKodo credit and request usage panel for the active model. While an OpenKodo model is active, it shows your 5-hour, weekly and monthly limits above the editor.

`omp` is oh-my-pi, and this is a plugin for it.

```
OpenKodo  ·  Pro (pro)  ·  dev@example.com

month   ██████████████░░░░░░░░░░░░░░  50%  $5.00 / $10.00   renews in 12d3h
5 hours ████████░░░░░░░░░░░░░░░░░░░░  29%  $1.45 / $5.00    frees up in 3h12m
7 days  ████████████░░░░░░░░░░░░░░░░  43%  $8.60 / $20.00   frees up in 2d4h

credits $5.00 remaining   ·   12 / 50 requests (5h)   ·   84 requests (7d)
```

The plan, plan code and email come from the server and appear only when present. A meter is shown only when its limit is above zero. Bars are green below 70%, yellow from 70%, and red from 90%.

## Commands

| Command | What it does |
| --- | --- |
| `/openkodo` | Toggle the panel. |
| `/openkodo on` | Show the panel. |
| `/openkodo off` | Hide the panel. |
| `/openkodo refresh` | Refresh now. |
| `/openkodo interval <seconds>` | Set the poll interval, from 5 to 86400. |
| `/openkodo size` | Pick the panel size with a live preview. |
| `/openkodo align [left\|right]` | Position the panel; `right` is the default. |

The panel polls every 5 minutes by default. The panel size and alignment are saved for the user and restored on restart; the toggle and interval persist per session branch.

Panel size is `normal` by default. `compact` keeps standard text and bars and merges the plan line with the credits line; `large` widens the bars to 30 cells. The panel is right-aligned by default; `/openkodo align left` moves it to the left edge.

## Install

```bash
omp plugin link <path-to-omp-openkodo-usage>
```
