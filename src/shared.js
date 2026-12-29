"use strict";

(() => {
  const api = globalThis.browser ?? globalThis.chrome;

  const STORAGE_KEY = "localtab_settings_v1";
  const MANAGED_GROUPS_KEY = "localtab_managed_groups_v1";

  const IGNORED_EXACT_URLS = new Set([
    "about:blank",
    "about:newtab",
    "about:home",
    "chrome://newtab",
    "chrome://newtab/",
    "edge://newtab",
    "edge://newtab/",
    "brave://newtab",
    "brave://newtab/",
    "vivaldi://newtab",
    "vivaldi://newtab/",
  ]);

  // Reference swatches matching Chrome and Firefox native tab group palettes.
  const TAB_GROUP_PALETTE = [
    { name: "grey", hex: "#9aa0a6", r: 154, g: 160, b: 166 },
    { name: "blue", hex: "#4285f4", r: 66, g: 133, b: 244 },
    { name: "red", hex: "#ea4335", r: 234, g: 67, b: 53 },
    { name: "yellow", hex: "#fbbc04", r: 251, g: 188, b: 4 },
    { name: "green", hex: "#34a853", r: 52, g: 168, b: 83 },
    { name: "pink", hex: "#f43f9b", r: 244, g: 63, b: 155 },
    { name: "purple", hex: "#9333ea", r: 147, g: 51, b: 234 },
    { name: "cyan", hex: "#06b6d4", r: 6, g: 182, b: 212 },
    { name: "orange", hex: "#f97316", r: 249, g: 115, b: 22 },
  ];

  const DEFAULT_RULES = [
    {
      id: "file",
      scheme: "file",
      label: "file://",
      groupTitle: "file",
      enabled: true,
      color: "#f97316",
      builtin: true,
    },
    {
      id: "http",
      scheme: "http",
      label: "http://",
      groupTitle: "http",
      enabled: false,
      color: "#ef4444",
      builtin: true,
    },
    {
      id: "other",
      scheme: "*",
      label: "other non-https",
      groupTitle: "other",
      enabled: false,
      color: "#8b5cf6",
      builtin: true,
    },
  ];

  const DEFAULT_SETTINGS = {
    enabled: true,
    favicon: {
      enabled: true,
      style: "badge",
    },
    tabGroups: {
      enabled: true,
      mode: "per-scheme",
      showLabels: false,
    },
    rules: DEFAULT_RULES,
  };

  function cloneDefaults() {
    return {
      enabled: DEFAULT_SETTINGS.enabled,
      favicon: { ...DEFAULT_SETTINGS.favicon },
      tabGroups: { ...DEFAULT_SETTINGS.tabGroups },
      rules: DEFAULT_RULES.map((rule) => ({ ...rule })),
    };
  }

  function isValidHexColor(value) {
    return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value);
  }

  function normalizeSchemeInput(raw) {
    if (typeof raw !== "string") return null;
    const cleaned = raw
      .trim()
      .toLowerCase()
      .replace(/:\/\/.*$/, "")
      .replace(/:$/, "");
    if (!/^[a-z][a-z0-9+.-]*$/.test(cleaned)) return null;
    return cleaned;
  }

  function extractScheme(url) {
    if (typeof url !== "string" || url.length === 0) return null;
    const match = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(url.trim());
    return match ? match[1].toLowerCase() : null;
  }

  function isIgnoredUrl(url) {
    if (typeof url !== "string" || url.length === 0) return true;
    return IGNORED_EXACT_URLS.has(url.trim().toLowerCase());
  }

  function normalizeSettings(raw) {
    const base = cloneDefaults();
    if (!raw || typeof raw !== "object") return base;

    const validFaviconStyles = new Set(["badge", "ring", "tint"]);
    const validGroupModes = new Set(["per-scheme", "per-tab"]);

    const enabled = typeof raw.enabled === "boolean" ? raw.enabled : base.enabled;
    const favicon = {
      enabled:
        typeof raw.favicon?.enabled === "boolean"
          ? raw.favicon.enabled
          : base.favicon.enabled,
      style: validFaviconStyles.has(raw.favicon?.style)
        ? raw.favicon.style
        : base.favicon.style,
    };
    const tabGroups = {
      enabled:
        typeof raw.tabGroups?.enabled === "boolean"
          ? raw.tabGroups.enabled
          : base.tabGroups.enabled,
      mode: validGroupModes.has(raw.tabGroups?.mode)
        ? raw.tabGroups.mode
        : base.tabGroups.mode,
      showLabels:
        typeof raw.tabGroups?.showLabels === "boolean"
          ? raw.tabGroups.showLabels
          : base.tabGroups.showLabels,
    };

    const incomingById = new Map();
    const customRules = [];

    if (Array.isArray(raw.rules)) {
      for (const item of raw.rules) {
        if (!item || typeof item !== "object") continue;
        if (item.builtin && typeof item.id === "string") {
          incomingById.set(item.id, item);
          continue;
        }
        const scheme = normalizeSchemeInput(item.scheme);
        if (!scheme || scheme === "https" || scheme === "file" || scheme === "http") {
          continue;
        }
        if (customRules.some((r) => r.scheme === scheme)) continue;
        customRules.push({
          id: `custom:${scheme}`,
          scheme,
          label: `${scheme}://`,
          groupTitle: scheme,
          enabled: typeof item.enabled === "boolean" ? item.enabled : true,
          color: isValidHexColor(item.color) ? item.color.toLowerCase() : "#06b6d4",
          builtin: false,
        });
      }
    }

    const builtinRules = DEFAULT_RULES.map((def) => {
      const saved = incomingById.get(def.id);
      if (!saved) return { ...def };
      return {
        ...def,
        enabled: typeof saved.enabled === "boolean" ? saved.enabled : def.enabled,
        color: isValidHexColor(saved.color) ? saved.color.toLowerCase() : def.color,
      };
    });

    // Keep "other" catch-all rule last in display order.
    const [fileRule, httpRule, otherRule] = builtinRules;
    return {
      enabled,
      favicon,
      tabGroups,
      rules: [fileRule, httpRule, ...customRules, otherRule],
    };
  }

  function matchRule(url, settings) {
    if (!settings || !settings.enabled) return null;
    if (isIgnoredUrl(url)) return null;

    const scheme = extractScheme(url);
    if (!scheme || scheme === "https") return null;

    const exact = settings.rules.find((r) => r.scheme === scheme);
    if (exact) {
      return exact.enabled ? exact : null;
    }

    const fallback = settings.rules.find((r) => r.scheme === "*");
    return fallback && fallback.enabled ? fallback : null;
  }

  function hexToRgb(hex) {
    const clean = isValidHexColor(hex) ? hex.slice(1) : "f97316";
    return {
      r: parseInt(clean.slice(0, 2), 16),
      g: parseInt(clean.slice(2, 4), 16),
      b: parseInt(clean.slice(4, 6), 16),
    };
  }

  function rgbToHsl(r, g, b) {
    const rn = r / 255;
    const gn = g / 255;
    const bn = b / 255;
    const max = Math.max(rn, gn, bn);
    const min = Math.min(rn, gn, bn);
    const l = (max + min) / 2;
    const d = max - min;
    if (d === 0) return { h: 0, s: 0, l };
    const s = d / (1 - Math.abs(2 * l - 1));
    let h = 0;
    if (max === rn) h = ((gn - bn) / d) % 6;
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
    return { h, s, l };
  }

  function hexToTabGroupColor(hex) {
    const { r, g, b } = hexToRgb(hex);
    const { s, l } = rgbToHsl(r, g, b);
    if (s < 0.16 || l < 0.08 || l > 0.94) {
      return "grey";
    }

    let bestName = "orange";
    let bestDist = Infinity;

    for (const candidate of TAB_GROUP_PALETTE) {
      if (candidate.name === "grey") continue;
      // Redmean perceptual RGB distance handles orange/red/yellow/pink cleanly.
      const rMean = (r + candidate.r) / 2;
      const dr = r - candidate.r;
      const dg = g - candidate.g;
      const db = b - candidate.b;
      const dist =
        (2 + rMean / 256) * dr * dr +
        4 * dg * dg +
        (2 + (255 - rMean) / 256) * db * db;
      if (dist < bestDist) {
        bestDist = dist;
        bestName = candidate.name;
      }
    }

    return bestName;
  }

  function tabGroupColorHex(name) {
    const entry = TAB_GROUP_PALETTE.find((c) => c.name === name);
    return entry ? entry.hex : "#9aa0a6";
  }

  async function loadSettings() {
    const stored = await api.storage.local.get(STORAGE_KEY);
    return normalizeSettings(stored[STORAGE_KEY]);
  }

  async function saveSettings(settings) {
    const normalized = normalizeSettings(settings);
    await api.storage.local.set({ [STORAGE_KEY]: normalized });
    return normalized;
  }

  globalThis.LocalTab = {
    api,
    STORAGE_KEY,
    MANAGED_GROUPS_KEY,
    TAB_GROUP_PALETTE,
    DEFAULT_RULES,
    DEFAULT_SETTINGS,
    cloneDefaults,
    isValidHexColor,
    normalizeSchemeInput,
    extractScheme,
    isIgnoredUrl,
    normalizeSettings,
    matchRule,
    hexToRgb,
    hexToTabGroupColor,
    tabGroupColorHex,
    loadSettings,
    saveSettings,
  };
})();
