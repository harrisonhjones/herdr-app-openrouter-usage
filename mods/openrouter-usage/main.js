// OpenRouter usage in the status bar.
//
// A read-only OpenRouter management key reads the monitored key's usage
// from GET /api/v1/keys/{hash}. The monitored key is identified by its
// name or dashboard URL — its secret is never requested or stored.
// Account credit totals come from GET /api/v1/credits.

import { View, div, svg } from 'gpui-kit';
import { h_flex, v_flex, InputState, Input } from 'gpui-base';
import {
  spaces,
  agents,
  theme,
  run,
  window,
  keys,
  appHome,
  shared,
  setShared,
  openOverlay,
  closeOverlay,
  props,
  checking,
} from 'herdr';
import * as fs from 'fs/promises';

const API = 'https://openrouter.ai/api/v1';
const SHARED_KEY = 'openrouter.usage';
const SHARED_CREDITS_KEY = 'openrouter.credits';
const SHARED_CREDITS_ERR_KEY = 'openrouter.creditsError';
const SHARED_ERR_KEY = 'openrouter.error';
const SHARED_REFRESHING_KEY = 'openrouter.refreshing';
const CFG_SHARED_KEY = 'openrouter.config';
const SHOW_KEY_USAGE_KEY = 'openrouter.showKeyUsage';
const SHOW_KEY_SPEND_KEY = 'openrouter.showSpend';
const SHOW_CREDIT_USAGE_KEY = 'openrouter.showCreditUsage';
const SHOW_CREDIT_SPEND_KEY = 'openrouter.showCreditSpend';
const LEGACY_CFG_KEYS = [
  'openrouter-usage.managementKey',
  'openrouter-usage.keyRef',
  'openrouter-usage.keyHash',
  'openrouter-usage.keyName',
  'openrouter-usage.keyLabel',
  'openrouter-usage.apiKey',
];
const REFRESH_MS = 5 * 60 * 1000; // 5 minutes
const WARN_AT = 70;
const DANGER_AT = 90;

// Config lives in Herdr shared state, not localStorage: localStorage is
// scoped per mod *and props*, so the bar and popup copies would not see
// each other's keys. Shared state is visible to every copy and persists.
function readConfig() {
  return shared(CFG_SHARED_KEY) ?? {};
}

function hasConfig() {
  const cfg = readConfig();
  return Boolean(cfg.managementKey && cfg.keyHash);
}

function toggleOn(key, defaultOn = false) {
  const value = shared(key);
  return value == null ? defaultOn : Boolean(value);
}

// Move config written by older versions into shared state. Older builds
// kept it in localStorage, which is scoped per mod *and props* — each
// popup opened a fresh partition, so the bar never saw it. Those stores
// live under data/openrouter-usage/store-*.json; import the first one
// that has a complete config.
async function removeLegacyStores() {
  try {
    const dir = `${appHome()}/data/openrouter-usage`;
    const files = await fs.readdir(dir);
    for (const name of files) {
      if (name.startsWith('store-') && name.endsWith('.json')) {
        await fs.unlink(`${dir}/${name}`).catch(() => {});
      }
    }
  } catch {
    /* no legacy dir */
  }
}

async function migrateLegacyConfig() {
  if (!shared(CFG_SHARED_KEY)) {
    const local = {
      managementKey: localStorage.getItem(LEGACY_CFG_KEYS[0]) ?? '',
      keyRef: localStorage.getItem(LEGACY_CFG_KEYS[1]) ?? '',
      keyHash: localStorage.getItem(LEGACY_CFG_KEYS[2]) ?? '',
      keyName: localStorage.getItem(LEGACY_CFG_KEYS[3]) ?? '',
      keyLabel: localStorage.getItem(LEGACY_CFG_KEYS[4]) ?? '',
    };
    if (local.managementKey && local.keyHash) setShared(CFG_SHARED_KEY, local);
  }

  if (!shared(CFG_SHARED_KEY)) {
    try {
      const dir = `${appHome()}/data/openrouter-usage`;
      const files = await fs.readdir(dir);
      for (const name of files) {
        if (!name.startsWith('store-') || !name.endsWith('.json')) continue;
        try {
          const saved = JSON.parse(await fs.readFile(`${dir}/${name}`, 'utf8'));
          const legacy = {
            managementKey: saved[LEGACY_CFG_KEYS[0]] ?? '',
            keyRef: saved[LEGACY_CFG_KEYS[1]] ?? '',
            keyHash: saved[LEGACY_CFG_KEYS[2]] ?? '',
            keyName: saved[LEGACY_CFG_KEYS[3]] ?? '',
            keyLabel: saved[LEGACY_CFG_KEYS[4]] ?? '',
          };
          if (legacy.managementKey && legacy.keyHash) {
            setShared(CFG_SHARED_KEY, legacy);
            break;
          }
        } catch {
          /* skip unreadable store */
        }
      }
    } catch {
      /* no legacy dir */
    }
  }

  await removeLegacyStores();
  for (const key of LEGACY_CFG_KEYS) localStorage.removeItem(key);
  localStorage.flush();
}

// Accept a bare key name, a 64-char hash, or a dashboard URL containing
// /keys/<hash>. Returns the name/hash to look up.
function normalizeKeyRef(raw) {
  const s = String(raw ?? '')
    .trim()
    .replace(/^["']|["']$/g, '');
  if (!s) return '';
  const fromUrl = s.match(/\/keys\/([0-9a-f]{64})(?:[/?#]|$)/i);
  return fromUrl ? fromUrl[1] : s;
}

/** @param {number} pct @returns {"#e06c75" | "#e5c07b" | null} */
function usageWarning(pct) {
  return pct >= DANGER_AT ? '#e06c75' : pct >= WARN_AT ? '#e5c07b' : null;
}

function fmtUsd(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  const digits = abs !== 0 && abs < 0.01 ? 4 : 2;
  return `${n < 0 ? '-' : ''}$${abs.toFixed(digits)}`;
}

function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

async function fetchJson(path, managementKey) {
  const resp = await fetch(`${API}${path}`, {
    headers: { Authorization: `Bearer ${managementKey}`, Accept: 'application/json' },
  });
  const text = await resp.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* non-JSON error body */
  }
  if (!resp.ok) {
    const message = body?.error?.message ?? body?.message ?? `HTTP ${resp.status}`;
    const err = new Error(message);
    err.status = resp.status;
    throw err;
  }
  return body;
}

async function listKeys(managementKey) {
  const all = [];
  for (let offset = 0; offset < 1000; offset += 100) {
    const body = await fetchJson(`/keys?include_disabled=true&offset=${offset}`, managementKey);
    const page = Array.isArray(body?.data) ? body.data : [];
    all.push(...page);
    if (page.length < 100) break;
  }
  return all;
}

async function resolveKey(managementKey, ref) {
  const wanted = normalizeKeyRef(ref);
  if (!wanted) throw new Error('Enter the API key name or dashboard URL.');
  const list = await listKeys(managementKey);
  const lower = wanted.toLowerCase();
  const key =
    list.find((k) => k.hash?.toLowerCase() === lower) ??
    list.find((k) => k.name?.toLowerCase() === lower) ??
    list.find((k) => k.label?.toLowerCase() === lower);
  if (!key) {
    const names = list
      .map((k) => k.name)
      .filter(Boolean)
      .slice(0, 6);
    throw new Error(
      names.length ? `Key not found. Available: ${names.join(', ')}` : 'Key not found for this management key.',
    );
  }
  return key;
}

async function fetchUsage() {
  if (shared(SHARED_REFRESHING_KEY)) return; // already in flight
  const { managementKey, keyHash } = readConfig();
  if (!managementKey || !keyHash) {
    setShared(SHARED_ERR_KEY, 'Add your management key and key name');
    return;
  }
  setShared(SHARED_REFRESHING_KEY, true);
  try {
    const body = await fetchJson(`/keys/${encodeURIComponent(keyHash)}`, managementKey);
    const d = body?.data ?? {};
    setShared(SHARED_KEY, {
      name: d.name ?? '',
      label: d.label ?? '',
      disabled: Boolean(d.disabled),
      usage: d.usage ?? 0,
      limit: d.limit ?? null,
      limitRemaining: d.limit_remaining ?? null,
      limitReset: d.limit_reset ?? null,
      usageDaily: d.usage_daily ?? 0,
      usageWeekly: d.usage_weekly ?? 0,
      usageMonthly: d.usage_monthly ?? 0,
      lastUsedAt: d.last_used_at ?? null,
      fetchedAt: Date.now(),
    });

    try {
      const creditsBody = await fetchJson('/credits', managementKey);
      setShared(SHARED_CREDITS_KEY, {
        total: creditsBody?.data?.total_credits ?? 0,
        used: creditsBody?.data?.total_usage ?? 0,
      });
      setShared(SHARED_CREDITS_ERR_KEY, null);
    } catch (e) {
      setShared(SHARED_CREDITS_KEY, null);
      setShared(SHARED_CREDITS_ERR_KEY, String(e?.message ?? e).slice(0, 200));
    }
    setShared(SHARED_ERR_KEY, null);
  } catch (e) {
    const message =
      e?.status === 404 ? 'Monitored key not found — check Configure' : String(e?.message ?? e).slice(0, 200);
    setShared(SHARED_ERR_KEY, message);
  } finally {
    setShared(SHARED_REFRESHING_KEY, false);
  }
}

function openPopup() {
  return openOverlay({
    mod: 'openrouter-usage',
    kind: 'popup',
    width: 360,
    height: 600,
    props: { popup: true },
  });
}

function statusIcon(name, text) {
  return h_flex()
    .gap(6)
    .items_center()
    .child(svg(`mods/workspace-chrome/${name}.svg`).size(13))
    .child(text);
}

export default class OpenRouterUsage extends View {
  init(_p, cx) {
    if (checking()) return;

    if (props()?.popup) {
      const cfg = readConfig();
      this.mode = cfg.managementKey && cfg.keyHash ? 'view' : 'setup';
      this.setupError = null;
      this.saving = false;
      this.handle = cx.focus_handle();
      this.mgmtInput = InputState.new({ placeholder: 'sk-or-v1-…' });
      this.refInput = InputState.new({ placeholder: 'Key name or dashboard URL' });
      this.mgmtInput.set_masked(true);
      this.mgmtInput.set_value(cfg.managementKey);
      this.refInput.set_value(cfg.keyRef || cfg.keyName || '');
      this.mgmtFocused = false;
      this.refFocused = false;
      this.mgmtInput.on('focus', (_e, ctx) => {
        this.mgmtFocused = true;
        ctx.notify();
      });
      this.mgmtInput.on('blur', (_e, ctx) => {
        this.mgmtFocused = false;
        ctx.notify();
      });
      this.refInput.on('focus', (_e, ctx) => {
        this.refFocused = true;
        ctx.notify();
      });
      this.refInput.on('blur', (_e, ctx) => {
        this.refFocused = false;
        ctx.notify();
      });
      this.mgmtInput.on('submit', (_e, ctx) => this.save(ctx));
      this.refInput.on('submit', (_e, ctx) => this.save(ctx));
      if (this.mode === 'setup') this.mgmtInput.focus();
      else this.handle.focus();
      cx.spawn(async (ctx) => {
        await migrateLegacyConfig();
        const migrated = readConfig();
        this.mode = migrated.managementKey && migrated.keyHash ? 'view' : 'setup';
        this.mgmtInput.set_value(migrated.managementKey ?? '');
        this.refInput.set_value(migrated.keyRef || migrated.keyName || '');
        if (this.mode === 'setup') this.mgmtInput.focus();
        else this.handle.focus();
        ctx.notify();
      });
      return;
    }

    cx.spawn(async (ctx) => {
      await migrateLegacyConfig();
      const cached = shared(SHARED_KEY);
      if (hasConfig() && (!cached || Date.now() - cached.fetchedAt > REFRESH_MS)) fetchUsage();
      ctx.notify();
    });
    cx.timer.every(REFRESH_MS, () => {
      if (hasConfig()) fetchUsage();
    });
  }

  save(cx) {
    if (this.saving) return;
    const managementKey = this.mgmtInput.value().trim();
    const ref = this.refInput.value().trim();
    if (!managementKey) {
      this.setupError = 'Enter a read-only management key.';
      cx.notify();
      return;
    }
    if (!ref) {
      this.setupError = 'Enter the API key name or its dashboard URL.';
      cx.notify();
      return;
    }
    this.saving = true;
    this.setupError = null;
    cx.notify();
    cx.spawn(async (ctx) => {
      try {
        const key = await resolveKey(managementKey, ref);
        setShared(CFG_SHARED_KEY, {
          managementKey,
          keyRef: ref,
          keyHash: key.hash,
          keyName: key.name ?? '',
          keyLabel: key.label ?? '',
        });
        this.mode = 'view';
        this.setupError = null;
        this.handle.focus();
        setShared(SHARED_ERR_KEY, null);
        fetchUsage();
      } catch (e) {
        this.setupError = String(e?.message ?? e).slice(0, 300);
      } finally {
        this.saving = false;
        ctx.notify();
      }
    });
  }

  clear(cx) {
    setShared(CFG_SHARED_KEY, null);
    removeLegacyStores();
    for (const key of LEGACY_CFG_KEYS) localStorage.removeItem(key);
    localStorage.flush();
    setShared(SHARED_KEY, null);
    setShared(SHARED_CREDITS_KEY, null);
    setShared(SHARED_CREDITS_ERR_KEY, null);
    setShared(SHARED_ERR_KEY, null);
    this.mgmtInput.set_value('');
    this.refInput.set_value('');
    this.mode = 'setup';
    this.setupError = null;
    this.mgmtInput.focus();
    cx.notify();
  }

  openSetup(cx) {
    const cfg = readConfig();
    this.mgmtInput.set_value(cfg.managementKey);
    this.refInput.set_value(cfg.keyRef || cfg.keyName || '');
    this.mode = 'setup';
    this.setupError = null;
    this.mgmtInput.focus();
    cx.notify();
  }

  hint() {
    const mac = window()?.platform === 'macos';
    const mod = {
      cmd: mac ? '⌘' : 'Ctrl+',
      ctrl: mac ? '⌃' : 'Ctrl+',
      shift: mac ? '⇧' : 'Shift+',
      alt: mac ? '⌥' : 'Alt+',
      option: mac ? '⌥' : 'Alt+',
    };
    const b = keys().find((k) => k.section === 'global' && k.action === 'app.palette');
    const parts = b && b.keys.endsWith('--') ? [...b.keys.slice(0, -2).split('-'), '-'] : b?.keys.split('-');
    const key = parts && parts.map((p) => mod[p.toLowerCase()] ?? p.toUpperCase()).join('');
    return key ? `${key} commands` : 'commands';
  }

  renderChip(t) {
    const usage = shared(SHARED_KEY);
    const credits = shared(SHARED_CREDITS_KEY);
    const err = shared(SHARED_ERR_KEY);
    const refreshing = !!shared(SHARED_REFRESHING_KEY);
    const configured = hasConfig();

    let chipLabel = '';
    let chipColor = t.muted;
    let labelParts = null;
    if (!configured) {
      chipLabel = 'set up';
    } else if (usage) {
      const keyUsageOn = toggleOn(SHOW_KEY_USAGE_KEY, true);
      const keySpendOn = toggleOn(SHOW_KEY_SPEND_KEY);
      const creditUsageOn = toggleOn(SHOW_CREDIT_USAGE_KEY);
      const creditSpendOn = toggleOn(SHOW_CREDIT_SPEND_KEY);

      let keyPct = null;
      if (usage.limit != null && usage.limit > 0) {
        keyPct = Math.min(100, (usage.usage / usage.limit) * 100);
      }
      const keyColor = keyPct != null ? (usageWarning(keyPct) ?? t.muted) : t.muted;

      const keyParts = [];
      if (keyPct != null) {
        if (keyUsageOn) keyParts.push({ text: `${keyPct.toFixed(1)}%`, color: keyColor });
        if (keySpendOn) keyParts.push({ text: fmtUsd(usage.usage), color: keyColor });
      } else if (keyUsageOn || keySpendOn) {
        // No limit: usage and spend are the same all-time number.
        keyParts.push({ text: fmtUsd(usage.usage), color: t.muted });
      }

      let creditPct = null;
      if (credits && credits.total > 0) {
        creditPct = Math.min(100, (credits.used / credits.total) * 100);
      }
      const creditColor = creditPct != null ? (usageWarning(creditPct) ?? t.muted) : t.muted;
      // The icon is an at-a-glance warning: it follows the worse of API key
      // usage and account credit usage, whether or not those segments are
      // shown in the bar.
      const iconPcts = [];
      if (keyPct != null) iconPcts.push(keyPct);
      if (creditPct != null) iconPcts.push(creditPct);
      chipColor = iconPcts.length ? (usageWarning(Math.max(...iconPcts)) ?? t.muted) : t.muted;

      const creditParts = [];
      if (creditPct != null) {
        if (creditUsageOn) creditParts.push({ text: `${creditPct.toFixed(1)}%`, color: creditColor });
        if (creditSpendOn) creditParts.push({ text: fmtUsd(credits.used), color: creditColor });
      } else if (credits && (creditUsageOn || creditSpendOn)) {
        creditParts.push({ text: fmtUsd(credits.used), color: t.muted });
      }

      labelParts = [];
      const addGroup = (parts) => {
        if (!parts.length) return;
        if (labelParts.length) labelParts.push({ text: ' · ', color: t.muted });
        parts.forEach((part, i) => {
          if (i > 0) labelParts.push({ text: ' - ', color: t.muted });
          labelParts.push(part);
        });
      };
      addGroup(keyParts);
      addGroup(creditParts);
    } else if (err) {
      chipLabel = 'err';
      chipColor = t.blocked;
    } else {
      chipLabel = '…';
    }

    let labelEl = h_flex().items_center().text_size(11.8);
    if (labelParts && labelParts.length) {
      for (const part of labelParts) {
        labelEl = labelEl.child(div().text_color(part.color).child(part.text));
      }
    } else {
      labelEl = labelEl.child(div().text_color(chipColor).child(chipLabel));
    }

    return h_flex()
      .id('openrouter-usage-chip')
      .gap(5)
      .items_center()
      .px(5)
      .py(2)
      .rounded(5)
      .text_color(chipColor)
      .hover((el) => el.bg(t.hover))
      .tooltip(configured ? 'View OpenRouter usage' : 'Set up OpenRouter usage')
      .on_click(openPopup)
      .when(refreshing, (el) =>
        el.child(svg('mods/workspace-chrome/spinner.svg').size(12).flex_none().text_color(chipColor).spin(900)),
      )
      .when(!refreshing, (el) =>
        el.child(svg('mods/openrouter-usage/openrouter-glyph.svg').w(17).h(12).flex_none().text_color(chipColor)),
      )
      .child(labelEl);
  }

  renderBar(t) {
    const chip = this.renderChip(t);

    // Embedded mode: the layout puts the chip beside another status-bar mod.
    if (props()?.chip) {
      return h_flex()
        .size_full()
        .pl(4)
        .pr(8)
        .gap(6)
        .items_center()
        .bg(t.chrome)
        .border_t(1)
        .border_color(t.border)
        .text_size(11.8)
        .text_color(t.muted)
        .child(chip)
        .child(div().flex_1())
        .child(
          div()
            .id('palette')
            .text_color(t.dim)
            .on_click(() => run('app.palette'))
            .child(this.hint()),
        );
    }

    // Standalone mode: a full status bar with the machine/branch/agent summary plus the chip.
    const space = spaces().find((s) => s.active);
    const list = agents();
    const needs = list.filter((a) => a.status === 'blocked').length;

    return h_flex()
      .size_full()
      .px(14)
      .gap(16)
      .items_center()
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(11.8)
      .text_color(t.muted)
      .child(statusIcon(space?.machine ? 'server' : 'monitor', space?.machine ?? 'This computer'))
      .when(Boolean(space?.branch), (el) => el.child(statusIcon('branch', space.branch)))
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .child(div().size(6).rounded(3).bg(t.dim))
          .child(`${list.length} ${list.length === 1 ? 'agent' : 'agents'}`)
          .when(needs > 0, (el) =>
            el.child(
              div()
                .text_color(t.blocked)
                .child(`⚑ ${needs} ${needs === 1 ? 'needs' : 'need'} you`),
            ),
          ),
      )
      .child(div().flex_1())
      .child(chip)
      .child(
        div()
          .id('palette')
          .text_color(t.dim)
          .on_click(() => run('app.palette'))
          .child(this.hint()),
      );
  }

  renderSetup(t, overlay) {
    const label = (text) => div().pb(6).pt(12).text_size(11.5).text_color(t.dim).child(text);
    const field = (state, focused) =>
      Input.new(state)
        .h(32)
        .px(10)
        .rounded(7)
        .border_1()
        .border_color(focused ? t.accent : t.input)
        .bg(t.background)
        .text_size(12.5)
        .text_color(t.foreground);
    const button = (id, text, primary, onClick) =>
      h_flex()
        .id(id)
        .h(28)
        .px(10)
        .items_center()
        .rounded(6)
        .border_1()
        .border_color(primary ? t.solid : t.input)
        .bg(primary ? t.solid : t.raised)
        .text_color(primary ? t.solid_foreground : t.foreground)
        .text_size(11.5)
        .font_medium()
        .cursor_pointer()
        .hover((s) => s.opacity(0.88))
        .on_click(onClick)
        .child(text);
    const toggleRow = (id, text, key, defaultOn = false) => {
      const on = toggleOn(key, defaultOn);
      return h_flex()
        .justify_between()
        .items_center()
        .py(4)
        .child(div().text_size(12).text_color(t.muted).child(text))
        .child(
          h_flex()
            .id(id)
            .w(34)
            .h(18)
            .p(2)
            .rounded(9)
            .items_center()
            .bg(on ? t.accent : t.input)
            .when(on, (el) => el.justify_end())
            .when(!on, (el) => el.justify_start())
            .child(
              div()
                .size(14)
                .rounded(7)
                .bg(on ? t.accent_foreground : t.muted),
            )
            .on_click(() => setShared(key, !on)),
        );
    };

    return v_flex()
      .size_full()
      .min_h(0)
      .p(16)
      .bg(t.popover)
      .rounded(10)
      .overflow_hidden()
      .id('openrouter-setup')
      .track_focus(this.handle)
      .child(
        h_flex()
          .items_center()
          .child(div().flex_1().text_size(13).font_semibold().text_color(t.foreground).child('OpenRouter Usage')),
      )
      .child(
        h_flex()
          .items_center()
          .pt(12)
          .pb(6)
          .child(div().flex_1().text_size(11.5).text_color(t.dim).child('Management key'))
          .child(
            div()
              .text_size(11)
              .text_color(t.accent)
              .cursor_pointer()
              .hover((el) => el.text_color(t.foreground))
              .on_click((_e, cx) => cx.open_url('https://openrouter.ai/settings/management-keys'))
              .child('Create Key'),
          ),
      )
      .child(field(this.mgmtInput, this.mgmtFocused))
      .child(div().pt(5).text_size(10.5).text_color(t.dim).child('Read-only key recommended'))
      .child(label('API Key Name'))
      .child(field(this.refInput, this.refFocused))
      .child(div().pt(5).text_size(10.5).text_color(t.dim).child('Use a key name, not the key itself'))
      .child(div().pt(16).pb(6).text_size(11.5).text_color(t.dim).child('Status Bar'))
      .child(toggleRow('or-key-usage', 'Show api key usage', SHOW_KEY_USAGE_KEY, true))
      .child(toggleRow('or-key-spend', 'Show api key spend', SHOW_KEY_SPEND_KEY))
      .child(toggleRow('or-credit-usage', 'Show account credit usage', SHOW_CREDIT_USAGE_KEY))
      .child(toggleRow('or-credit-spend', 'Show account credit spend', SHOW_CREDIT_SPEND_KEY))
      .when(Boolean(this.setupError), (el) =>
        el.child(div().pt(8).text_size(11).text_color(t.blocked).child(this.setupError)),
      )
      .child(div().flex_1())
      .child(
        h_flex()
          .pt(14)
          .gap(6)
          .items_center()
          .when(hasConfig(), (el) => el.child(button('or-clear', 'Clear', false, (_e, cx) => this.clear(cx))))
          .child(div().flex_1())
          .child(
            button('or-cancel', hasConfig() ? 'Cancel' : 'Close', false, (_e, cx) => {
              if (hasConfig()) {
                this.mode = 'view';
                this.setupError = null;
                this.handle.focus();
                cx.notify();
              } else {
                closeOverlay(overlay);
              }
            }),
          )
          .child(button('or-save', this.saving ? 'Checking…' : 'Save', true, (_e, cx) => this.save(cx))),
      );
  }

  renderDetails(t, overlay) {
    const usage = shared(SHARED_KEY);
    const credits = shared(SHARED_CREDITS_KEY);
    const creditsErr = shared(SHARED_CREDITS_ERR_KEY);
    const err = shared(SHARED_ERR_KEY);
    const refreshing = !!shared(SHARED_REFRESHING_KEY);
    const fetchedAt = usage?.fetchedAt
      ? new Date(usage.fetchedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
      : null;

    const row = (label, value, valueColor) =>
      h_flex()
        .justify_between()
        .items_center()
        .px(16)
        .py(4)
        .child(div().text_size(12).text_color(t.muted).child(label))
        .child(
          div()
            .text_size(12)
            .font_medium()
            .text_color(valueColor ?? t.foreground)
            .child(value),
        );

    const button = (id, text, onClick) =>
      h_flex()
        .id(id)
        .h(26)
        .px(9)
        .items_center()
        .rounded(6)
        .border_1()
        .border_color(t.input)
        .bg(t.raised)
        .text_color(t.foreground)
        .text_size(11)
        .font_medium()
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click(onClick)
        .child(text);

    const link = (text, url) =>
      div()
        .text_size(11.5)
        .text_color(t.muted)
        .hover((el) => el.text_color(t.foreground))
        .on_click((_e, cx) => cx.open_url(url))
        .child(text);

    const usageFooter = (text, linkText, url) =>
      h_flex()
        .justify_between()
        .items_center()
        .child(div().text_size(11).text_color(t.dim).child(text))
        .child(link(linkText, url));

    const pct = usage && usage.limit != null && usage.limit > 0 ? Math.min(100, (usage.usage / usage.limit) * 100) : 0;
    const barColor = usageWarning(pct) ?? '#98c379';
    const creditPct = credits && credits.total > 0 ? Math.min(100, (credits.used / credits.total) * 100) : 0;
    const creditBarColor = usageWarning(creditPct) ?? '#98c379';
    const subtitle = [usage?.name, usage?.label].filter(Boolean).join(' · ');

    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.popover)
      .rounded(10)
      .overflow_hidden()
      .id('openrouter-details')
      .track_focus(this.handle)
      .child(
        h_flex()
          .px(16)
          .pt(14)
          .pb(10)
          .items_center()
          .justify_between()
          .gap(8)
          .child(div().text_size(13).font_semibold().text_color(t.foreground).child('OpenRouter Usage'))
          .child(
            h_flex()
              .gap(6)
              .items_center()
              .when(refreshing, (el) =>
                el.child(svg('mods/workspace-chrome/spinner.svg').size(12).flex_none().text_color(t.muted).spin(900)),
              ),
          ),
      )
      .when(Boolean(err), (el) => el.child(div().px(16).pb(8).text_size(11).text_color(t.blocked).child(err)))
      .when(!usage && !err, (el) =>
        el.child(
          div()
            .px(16)
            .py(10)
            .text_size(12)
            .text_color(t.muted)
            .child(refreshing ? 'Loading usage…' : 'No usage data yet.'),
        ),
      )
      .when(Boolean(subtitle), (el) => el.child(div().px(16).pb(8).text_size(11).text_color(t.dim).child(subtitle)))
      .when(Boolean(usage), (el) =>
        el.child(
          v_flex()
            .px(16)
            .pb(12)
            .gap(5)
            .child(
              h_flex()
                .justify_between()
                .items_center()
                .child(div().text_size(12).text_color(t.muted).child('Key usage'))
                .child(
                  div()
                    .text_size(12)
                    .font_medium()
                    .text_color(t.foreground)
                    .child(
                      usage.limit != null ? `${fmtUsd(usage.usage)} / ${fmtUsd(usage.limit)}` : fmtUsd(usage.usage),
                    ),
                ),
            )
            .when(usage.limit != null && usage.limit > 0, (el2) =>
              el2.child(
                v_flex()
                  .gap(5)
                  .child(
                    div()
                      .w_full()
                      .h(5)
                      .rounded(3)
                      .bg(t.input)
                      .child(
                        div()
                          .h_full()
                          .rounded(3)
                          .bg(barColor)
                          .w(`${pct.toFixed(1)}%`),
                      ),
                  )
                  .child(
                    usageFooter(
                      `${pct.toFixed(1)}% of limit · ${fmtUsd(usage.limitRemaining)} left`,
                      'Activity ↗',
                      'https://openrouter.ai/activity',
                    ),
                  ),
              ),
            )
            .when(usage.limit == null, (el2) =>
              el2.child(usageFooter('No per-key spending limit', 'Activity ↗', 'https://openrouter.ai/activity')),
            ),
        ),
      )
      .when(Boolean(credits), (el) => el.child(div().mx(16).border_t(1).border_color(t.border)))
      .when(Boolean(credits), (el) =>
        el.child(
          v_flex()
            .px(16)
            .py(12)
            .gap(5)
            .child(
              h_flex()
                .justify_between()
                .items_center()
                .child(div().text_size(12).text_color(t.muted).child('Account credit usage'))
                .child(
                  div()
                    .text_size(12)
                    .font_medium()
                    .text_color(t.foreground)
                    .child(`${fmtUsd(credits.used)} / ${fmtUsd(credits.total)}`),
                ),
            )
            .when(credits.total > 0, (el2) =>
              el2.child(
                v_flex()
                  .gap(5)
                  .child(
                    div()
                      .w_full()
                      .h(5)
                      .rounded(3)
                      .bg(t.input)
                      .child(
                        div()
                          .h_full()
                          .rounded(3)
                          .bg(creditBarColor)
                          .w(`${creditPct.toFixed(1)}%`),
                      ),
                  )
                  .child(
                    usageFooter(
                      `${creditPct.toFixed(1)}% used · ${fmtUsd(credits.total - credits.used)} left`,
                      'Credits ↗',
                      'https://openrouter.ai/settings/credits',
                    ),
                  ),
              ),
            )
            .when(!(credits.total > 0), (el2) =>
              el2.child(usageFooter('No credits purchased', 'Credits ↗', 'https://openrouter.ai/settings/credits')),
            ),
        ),
      )
      .when(Boolean(usage), (el) => el.child(div().mx(16).border_t(1).border_color(t.border)))
      .when(Boolean(usage), (el) =>
        el.child(
          v_flex()
            .py(4)
            .child(row('Today', fmtUsd(usage.usageDaily)))
            .child(row('This week', fmtUsd(usage.usageWeekly)))
            .child(row('This month', fmtUsd(usage.usageMonthly)))
            .child(row('All time', fmtUsd(usage.usage)))
            .when(Boolean(usage.limitReset), (el2) => el2.child(row('Limit resets', String(usage.limitReset))))
            .when(usage.disabled, (el2) => el2.child(row('Status', 'Disabled', t.blocked)))
            .when(Boolean(usage.lastUsedAt), (el2) => el2.child(row('Last used', fmtDate(usage.lastUsedAt)))),
        ),
      )
      .when(Boolean(credits), (el) => el.child(div().mx(16).border_t(1).border_color(t.border)))
      .when(Boolean(credits), (el) =>
        el.child(
          v_flex()
            .py(4)
            .child(row('Credits left', fmtUsd(credits.total - credits.used)))
            .child(row('Used / purchased', `${fmtUsd(credits.used)} / ${fmtUsd(credits.total)}`)),
        ),
      )
      .when(!credits && Boolean(creditsErr), (el) => el.child(row('Account credits', creditsErr, t.blocked)))
      .child(div().flex_1())
      .child(
        h_flex()
          .px(12)
          .pt(6)
          .pb(12)
          .gap(6)
          .items_center()
          .child(
            div()
              .flex_1()
              .text_size(10.5)
              .text_color(t.dim)
              .child(fetchedAt ? `Checked ${fetchedAt}` : ''),
          )
          .child(button('or-configure', 'Configure', (_e, cx) => this.openSetup(cx)))
          .child(
            button('or-refresh', refreshing ? 'Refreshing…' : 'Refresh', () => {
              if (!refreshing) fetchUsage();
            }),
          )
          .child(button('or-close', 'Close', () => closeOverlay(overlay))),
      );
  }

  renderPopup(t) {
    const overlay = props()?.overlay;
    if (this.mode === 'setup') return this.renderSetup(t, overlay);
    return this.renderDetails(t, overlay);
  }

  render() {
    const t = theme();
    if (props()?.popup) return this.renderPopup(t);
    return this.renderBar(t);
  }
}
