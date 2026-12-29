"use strict";

(() => {
  if (globalThis.__localtabContentLoaded) return;
  globalThis.__localtabContentLoaded = true;

  const { api, STORAGE_KEY, loadSettings, matchRule, hexToRgb } = globalThis.LocalTab;

  const ICON_SIZE = 32;
  const MANAGED_ATTR = "data-localtab-icon";

  let savedOriginals = null;
  let activeKey = null;
  let observer = null;
  let applying = false;
  let reapplyTimer = null;

  function findOriginalIconLinks() {
    return Array.from(
      document.querySelectorAll('link[rel~="icon"]:not([data-localtab-icon="true"])')
    );
  }

  function resolveOriginalIconHref() {
    const links = findOriginalIconLinks();
    if (links.length > 0) {
      const preferred =
        links.find((l) => l.getAttribute("href") && !l.rel.includes("apple")) ||
        links[0];
      if (preferred && preferred.href) return preferred.href;
    }
    if (location.protocol === "http:" || location.protocol === "https:") {
      return `${location.origin}/favicon.ico`;
    }
    return null;
  }

  function loadImage(url) {
    return new Promise((resolve) => {
      if (!url) {
        resolve(null);
        return;
      }
      const img = new Image();
      img.crossOrigin = "anonymous";
      const timeout = setTimeout(() => resolve(null), 1500);
      img.onload = () => {
        clearTimeout(timeout);
        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
          resolve(img);
        } else {
          resolve(null);
        }
      };
      img.onerror = () => {
        clearTimeout(timeout);
        resolve(null);
      };
      img.src = url;
    });
  }

  function drawRoundedRect(ctx, x, y, w, h, radius) {
    const r = Math.min(radius, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function drawFallbackBaseIcon(ctx, color, scheme) {
    // High-contrast colored tile for pages without a favicon (common for file:/// pages).
    drawRoundedRect(ctx, 2, 2, ICON_SIZE - 4, ICON_SIZE - 4, 7);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = "rgba(0, 0, 0, 0.35)";
    ctx.stroke();

    ctx.fillStyle = "#ffffff";
    if (scheme === "file") {
      // Crisp minimal document glyph inside the colored tile.
      ctx.beginPath();
      ctx.moveTo(10, 7);
      ctx.lineTo(18, 7);
      ctx.lineTo(23, 12);
      ctx.lineTo(23, 25);
      ctx.lineTo(10, 25);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(18, 7);
      ctx.lineTo(23, 12);
      ctx.lineTo(18, 12);
      ctx.closePath();
      ctx.fill();
    } else {
      // First letter of the scheme for non-file schemes without a favicon.
      const letter = (scheme || "?")[0].toUpperCase();
      ctx.font = "700 18px system-ui, -apple-system, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(letter, ICON_SIZE / 2, ICON_SIZE / 2 + 1);
    }
  }

  function renderFaviconDataUrl(img, color, style, scheme) {
    const canvas = document.createElement("canvas");
    canvas.width = ICON_SIZE;
    canvas.height = ICON_SIZE;
    const ctx = canvas.getContext("2d");

    if (!img) {
      drawFallbackBaseIcon(ctx, color, scheme);
      return canvas.toDataURL("image/png");
    }

    try {
      if (style === "ring") {
        // Thick high-contrast colored frame with the original favicon inset.
        drawRoundedRect(ctx, 1, 1, ICON_SIZE - 2, ICON_SIZE - 2, 7);
        ctx.fillStyle = color;
        ctx.fill();

        drawRoundedRect(ctx, 5, 5, ICON_SIZE - 10, ICON_SIZE - 10, 4);
        ctx.fillStyle = "#ffffff";
        ctx.fill();

        ctx.save();
        drawRoundedRect(ctx, 6, 6, ICON_SIZE - 12, ICON_SIZE - 12, 3);
        ctx.clip();
        ctx.drawImage(img, 6, 6, ICON_SIZE - 12, ICON_SIZE - 12);
        ctx.restore();
      } else if (style === "tint") {
        // Tinted wash over the full icon plus a crisp outer stroke.
        const { r, g, b } = hexToRgb(color);
        ctx.save();
        drawRoundedRect(ctx, 2, 2, ICON_SIZE - 4, ICON_SIZE - 4, 6);
        ctx.clip();
        ctx.drawImage(img, 2, 2, ICON_SIZE - 4, ICON_SIZE - 4);
        ctx.fillStyle = `rgba(${r}, ${g}, ${b}, 0.55)`;
        ctx.fillRect(0, 0, ICON_SIZE, ICON_SIZE);
        ctx.restore();

        drawRoundedRect(ctx, 2, 2, ICON_SIZE - 4, ICON_SIZE - 4, 6);
        ctx.lineWidth = 3;
        ctx.strokeStyle = color;
        ctx.stroke();
      } else {
        // "badge": subtle colored border plus a bold high-contrast corner dot.
        ctx.save();
        drawRoundedRect(ctx, 2, 2, ICON_SIZE - 4, ICON_SIZE - 4, 5);
        ctx.clip();
        ctx.drawImage(img, 2, 2, ICON_SIZE - 4, ICON_SIZE - 4);
        ctx.restore();

        drawRoundedRect(ctx, 1.5, 1.5, ICON_SIZE - 3, ICON_SIZE - 3, 5);
        ctx.lineWidth = 3;
        ctx.strokeStyle = color;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(ICON_SIZE - 8, ICON_SIZE - 8, 7.5, 0, Math.PI * 2);
        ctx.fillStyle = "#ffffff";
        ctx.fill();

        ctx.beginPath();
        ctx.arc(ICON_SIZE - 8, ICON_SIZE - 8, 5.5, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
      }

      return canvas.toDataURL("image/png");
    } catch (err) {
      // Cross-origin or opaque file:// images can taint the canvas; fall back cleanly.
      if (err instanceof DOMException && err.name === "SecurityError") {
        ctx.clearRect(0, 0, ICON_SIZE, ICON_SIZE);
        drawFallbackBaseIcon(ctx, color, scheme);
        return canvas.toDataURL("image/png");
      }
      throw err;
    }
  }

  function ensureHead() {
    if (document.head) return document.head;
    if (!document.documentElement) return null;
    const head = document.createElement("head");
    document.documentElement.prepend(head);
    return head;
  }

  function restoreOriginalIcons() {
    applying = true;
    try {
      for (const el of document.querySelectorAll(`link[${MANAGED_ATTR}="true"]`)) {
        el.remove();
      }
      if (savedOriginals && document.head) {
        for (const item of savedOriginals) {
          const link = document.createElement("link");
          link.rel = item.rel;
          link.href = item.href;
          if (item.type) link.type = item.type;
          if (item.sizes) link.sizes = item.sizes;
          document.head.appendChild(link);
        }
      }
      savedOriginals = null;
      activeKey = null;
    } finally {
      applying = false;
    }
  }

  async function applySettings(settings) {
    const rule = matchRule(location.href, settings);
    if (!rule || !settings.favicon.enabled) {
      if (activeKey !== null) restoreOriginalIcons();
      return;
    }

    const nextKey = `${rule.id}|${rule.color}|${settings.favicon.style}`;
    const existingManaged = document.querySelector(`link[${MANAGED_ATTR}="true"]`);
    if (activeKey === nextKey && existingManaged) return;

    const head = ensureHead();
    if (!head) return;

    const sourceHref =
      savedOriginals && savedOriginals.length > 0
        ? savedOriginals[0].href
        : resolveOriginalIconHref();

    const img = await loadImage(sourceHref);
    const dataUrl = renderFaviconDataUrl(
      img,
      rule.color,
      settings.favicon.style,
      rule.scheme === "*" ? location.protocol.replace(/:$/, "") : rule.scheme
    );

    applying = true;
    try {
      const currentOriginals = findOriginalIconLinks();
      if (savedOriginals === null) {
        savedOriginals = currentOriginals.map((el) => ({
          rel: el.getAttribute("rel") || "icon",
          href: el.href,
          type: el.getAttribute("type"),
          sizes: el.getAttribute("sizes"),
        }));
      }
      for (const el of currentOriginals) {
        el.remove();
      }
      for (const el of document.querySelectorAll(`link[${MANAGED_ATTR}="true"]`)) {
        el.remove();
      }

      const managedLink = document.createElement("link");
      managedLink.rel = "icon";
      managedLink.type = "image/png";
      managedLink.href = dataUrl;
      managedLink.setAttribute(MANAGED_ATTR, "true");
      head.appendChild(managedLink);
      activeKey = nextKey;
    } finally {
      applying = false;
    }
  }

  function startHeadObserver() {
    if (observer || !document.documentElement) return;
    observer = new MutationObserver((mutations) => {
      if (applying || activeKey === null) return;
      const touchedIcon = mutations.some((m) =>
        Array.from(m.addedNodes).some(
          (node) =>
            node.nodeType === Node.ELEMENT_NODE &&
            node.tagName === "LINK" &&
            (node.getAttribute("rel") || "").toLowerCase().includes("icon") &&
            node.getAttribute(MANAGED_ATTR) !== "true"
        )
      );
      if (!touchedIcon) return;

      clearTimeout(reapplyTimer);
      reapplyTimer = setTimeout(async () => {
        // Capture newly added page icon as the new original before re-tinting.
        const freshOriginals = findOriginalIconLinks();
        if (freshOriginals.length > 0) {
          savedOriginals = freshOriginals.map((el) => ({
            rel: el.getAttribute("rel") || "icon",
            href: el.href,
            type: el.getAttribute("type"),
            sizes: el.getAttribute("sizes"),
          }));
        }
        activeKey = null;
        await applySettings(await loadSettings());
      }, 100);
    });

    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  }

  async function init() {
    startHeadObserver();
    await applySettings(await loadSettings());

    api.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "local" || !changes[STORAGE_KEY]) return;
      loadSettings().then(applySettings);
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
