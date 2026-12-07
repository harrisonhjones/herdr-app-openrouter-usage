# herdr-app-openrouter-usage

A [herdr-app](https://herdr.dev/) mod that shows one [OpenRouter](https://openrouter.ai/) API key's usage in the status bar, with a click-to-open popup for spend detail.

![Status bar showing the OpenRouter router icon and usage](preview.png)

![OpenRouter usage popup showing key and account credit usage](popup.png)

![OpenRouter configure dialog with the management key, API key name, and status bar toggles](config.png)

## What it does

- Adds an **OpenRouter router icon + usage** chip to the status bar, refreshed every 5 minutes.
  - The configure dialog's **Status Bar** section controls what the chip shows:
    - **Show api key usage** (on by default): `%` of the per-key limit, shifting muted → amber → red at 70% / 90%.
    - **Show api key spend**: the key's spend, e.g. `23.1% - $4.61` when combined with usage.
    - **Show account credit usage**: `%` of purchased account credits used.
    - **Show account credit spend**: account credits used in USD.
  - Key and credit segments are separated by `·`, e.g. `23.1% - $4.61 · 90.2% - $54.09`. Each segment colors independently, so a 32.9% key stays muted while a 93.4% account turns red (with its dollar amount). The icon follows the worse of API key usage and account credit usage, whether or not those segments are shown: red if either is red, otherwise amber, otherwise muted.
  - Without a per-key limit, the key segment shows all-time spend in USD.
- Click the chip for a popup showing:
  - Key name and label, all-time usage, and limit progress (or "no per-key spending limit")
  - Account credit usage with progress, independent of the status-bar toggles
  - Spend today, this week, this month, and all time
  - Limit reset interval, disabled state, and last-used date
  - Account credits purchased / used / remaining (when the management key can read them)
  - Last checked time, manual refresh, and links to OpenRouter activity and credits
- Setup only needs a **read-only management key** and the monitored key's **name or dashboard URL**. The monitored key's secret is never requested, stored, or transmitted.

## Requirements

- [herdr-app](https://herdr.dev/) 0.1.18 or newer
- An OpenRouter **management key** (read-only is enough). Create one at <https://openrouter.ai/settings/management-keys>.

## Install

1. Copy or link `mods/openrouter-usage/` into your herdr-app home (`~/.config/herdr-app/mods/` on Linux/macOS, `%USERPROFILE%\.config\herdr-app\mods\` on Windows).

2. Add the chip to your personal layout's status bar. A drop-in row that keeps your existing status mod (e.g. `workspace-status`) is in `layouts/openrouter-usage-status-bar.json`:

```json
{
  "id": "status",
  "type": "row",
  "size": { "px": 28 },
  "resizable": false,
  "children": [
    {
      "id": "status-main",
      "type": "block",
      "content": { "mod": "workspace-status" },
      "size": { "weight": 1 }
    },
    {
      "id": "status-openrouter",
      "type": "block",
      "content": { "mod": "openrouter-usage", "props": { "chip": true, "hint": true } },
      "size": { "px": 360 }
    }
  ]
}
```

For a standalone full-width status bar, use one block with `content: { "mod": "openrouter-usage" }` (no `chip` prop); it renders the machine/branch/agent summary plus the chip.

The `360` px block fits all four status-bar segments plus the command hint; shrink it if you only enable a couple.

`chip` renders just the chip. Add `"hint": true` to also show the command-palette hint at the right edge (leave it off on all but one block if you stack several chips).

3. Switch to your layout (or let the live reload pick it up):

```sh
herdr-app do layout.switch '{"name":"my-main"}'
```

## Setup

1. Click the chip in the status bar. The setup form opens.
2. Paste your **read-only management key**.
3. Enter the monitored key's **name** or paste its **dashboard URL** (e.g. `https://openrouter.ai/workspaces/default/keys/<hash>`). The 64-character hash in that URL is exactly what the management API uses to identify the key.
4. Save. The mod resolves the name/URL to a key hash via `GET /api/v1/keys`, then reads usage from `GET /api/v1/keys/{hash}`.

The management key and the resolved key reference are stored locally in Herdr's shared state (`shared.json`) on this machine and are only sent to `openrouter.ai`. The monitored key's secret is never needed.

> Account credit totals use `GET /api/v1/credits`, which requires an organization-scoped management key. A workspace-scoped key can still read key usage; the popup shows a credits error instead.

## How it works

`main.js` calls the OpenRouter management API directly with `fetch`. It resolves the configured name/hash once at setup, caches usage in Herdr shared state, and refreshes every 5 minutes. No helper process, Node dependency, or npm install is needed.

## License

MIT