"use strict";

(() => {
  const {
    api,
    STORAGE_KEY,
    MANAGED_GROUPS_KEY,
    loadSettings,
    matchRule,
    hexToTabGroupColor,
  } = globalThis.LocalTab;

  const TAB_GROUP_ID_NONE = api.tabGroups?.TAB_GROUP_ID_NONE ?? -1;
  const sessionStore = api.storage.session ?? api.storage.local;
  const INJECTED_FLAG_KEY = "localtab_injected_once_v1";
  const MAX_FETCH_ICON_BYTES = 512 * 1024;

  // Serialize every operation that reads or writes managedGroups so tabGroups.onRemoved
  // can never race with syncAllTabs / syncSingleTab and wipe newly created group IDs.
  let syncQueue = Promise.resolve();

  function supportsTabGroups() {
    return Boolean(
      api.tabGroups &&
        typeof api.tabGroups.update === "function" &&
        typeof api.tabs.group === "function" &&
        typeof api.tabs.ungroup === "function"
    );
  }

  function enqueue(task) {
    const next = syncQueue.then(task, task);
    syncQueue = next;
    return next;
  }

  async function getManagedGroups() {
    const stored = await sessionStore.get(MANAGED_GROUPS_KEY);
    const map = stored[MANAGED_GROUPS_KEY];
    return map && typeof map === "object" ? { ...map } : {};
  }

  async function setManagedGroups(map) {
    await sessionStore.set({ [MANAGED_GROUPS_KEY]: map });
  }

  async function pruneStaleManagedGroups(managed) {
    if (!supportsTabGroups()) return managed;
    const activeGroups = await api.tabGroups.query({});
    const activeIds = new Set(activeGroups.map((g) => String(g.id)));
    for (const id of Object.keys(managed)) {
      if (!activeIds.has(id)) {
        delete managed[id];
      }
    }
    return managed;
  }

  async function safeUngroup(tabId) {
    try {
      await api.tabs.ungroup(tabId);
    } catch {
      // Tab may already have been closed or ungrouped.
    }
  }

  async function safeUpdateGroup(groupId, props) {
    try {
      await api.tabGroups.update(groupId, props);
      return true;
    } catch {
      return false;
    }
  }

  async function syncTabInWindow(tab, settings, managed) {
    if (!supportsTabGroups() || tab.id == null) return;

    const currentGroupId = tab.groupId ?? TAB_GROUP_ID_NONE;
    const currentManaged = managed[String(currentGroupId)] ?? null;
    const isInUserGroup = currentGroupId !== TAB_GROUP_ID_NONE && !currentManaged;

    // Never hijack tabs the user placed into their own manual tab group, or pinned tabs.
    if (isInUserGroup || tab.pinned) return;

    const rule = matchRule(tab.url || tab.pendingUrl, settings);
    if (!rule || !settings.tabGroups.enabled) {
      if (currentManaged) {
        await safeUngroup(tab.id);
      }
      return;
    }

    const mode = settings.tabGroups.mode;
    const targetColor = hexToTabGroupColor(rule.color);
    const targetTitle = settings.tabGroups.showLabels ? rule.groupTitle : "";

    if (mode === "per-tab") {
      // Reuse the current managed group if it already holds only this tab.
      if (currentManaged) {
        const tabsInGroup = await api.tabs.query({ groupId: currentGroupId });
        if (tabsInGroup.length === 1) {
          if (
            currentManaged.mode !== "per-tab" ||
            currentManaged.ruleId !== rule.id ||
            currentManaged.color !== targetColor ||
            currentManaged.title !== targetTitle
          ) {
            await safeUpdateGroup(currentGroupId, {
              title: targetTitle,
              color: targetColor,
            });
            managed[String(currentGroupId)] = {
              ruleId: rule.id,
              mode: "per-tab",
              windowId: tab.windowId,
              color: targetColor,
              title: targetTitle,
            };
          }
          return;
        }
      }

      try {
        const newGroupId = await api.tabs.group({
          tabIds: tab.id,
          createProperties: { windowId: tab.windowId },
        });
        await safeUpdateGroup(newGroupId, {
          title: targetTitle,
          color: targetColor,
        });
        managed[String(newGroupId)] = {
          ruleId: rule.id,
          mode: "per-tab",
          windowId: tab.windowId,
          color: targetColor,
          title: targetTitle,
        };
      } catch {
        // Tab may have closed or become pinned mid-operation.
      }
      return;
    }

    // "per-scheme" mode: share one managed group per (windowId, rule.id).
    const existingEntry = Object.entries(managed).find(
      ([, info]) =>
        info.mode === "per-scheme" &&
        info.windowId === tab.windowId &&
        info.ruleId === rule.id
    );

    if (existingEntry) {
      const targetGroupId = Number(existingEntry[0]);
      if (currentGroupId !== targetGroupId) {
        try {
          await api.tabs.group({ tabIds: tab.id, groupId: targetGroupId });
        } catch {
          delete managed[String(targetGroupId)];
          await createOrConvertSchemeGroup(
            tab,
            currentGroupId,
            currentManaged,
            rule,
            targetColor,
            targetTitle,
            managed
          );
          return;
        }
      }
      if (
        existingEntry[1].color !== targetColor ||
        existingEntry[1].title !== targetTitle
      ) {
        await safeUpdateGroup(targetGroupId, {
          title: targetTitle,
          color: targetColor,
        });
        managed[String(targetGroupId)] = {
          ...existingEntry[1],
          color: targetColor,
          title: targetTitle,
        };
      }
      return;
    }

    await createOrConvertSchemeGroup(
      tab,
      currentGroupId,
      currentManaged,
      rule,
      targetColor,
      targetTitle,
      managed
    );
  }

  async function createOrConvertSchemeGroup(
    tab,
    currentGroupId,
    currentManaged,
    rule,
    targetColor,
    targetTitle,
    managed
  ) {
    // If the tab is already in a 1-tab managed group (e.g. switching from per-tab),
    // convert that group in place rather than churning groups.
    if (currentManaged && currentGroupId !== TAB_GROUP_ID_NONE) {
      const tabsInGroup = await api.tabs.query({ groupId: currentGroupId });
      if (tabsInGroup.length === 1) {
        await safeUpdateGroup(currentGroupId, {
          title: targetTitle,
          color: targetColor,
        });
        managed[String(currentGroupId)] = {
          ruleId: rule.id,
          mode: "per-scheme",
          windowId: tab.windowId,
          color: targetColor,
          title: targetTitle,
        };
        return;
      }
    }

    try {
      const newGroupId = await api.tabs.group({
        tabIds: tab.id,
        createProperties: { windowId: tab.windowId },
      });
      await safeUpdateGroup(newGroupId, {
        title: targetTitle,
        color: targetColor,
      });
      managed[String(newGroupId)] = {
        ruleId: rule.id,
        mode: "per-scheme",
        windowId: tab.windowId,
        color: targetColor,
        title: targetTitle,
      };
    } catch {
      // Tab may have closed or become pinned mid-operation.
    }
  }

  function syncSingleTab(tabId) {
    if (!supportsTabGroups()) return Promise.resolve();
    return enqueue(async () => {
      let freshTab;
      try {
        freshTab = await api.tabs.get(tabId);
      } catch {
        return;
      }
      if (!freshTab || freshTab.windowId == null) return;

      const settings = await loadSettings();
      const managed = await pruneStaleManagedGroups(await getManagedGroups());
      await syncTabInWindow(freshTab, settings, managed);
      await pruneStaleManagedGroups(managed);
      await setManagedGroups(managed);
    });
  }

  function syncAllTabs() {
    if (!supportsTabGroups()) return Promise.resolve();
    return enqueue(async () => {
      const settings = await loadSettings();
      const tabs = await api.tabs.query({});
      const managed = await pruneStaleManagedGroups(await getManagedGroups());

      for (const tab of tabs) {
        let freshTab;
        try {
          freshTab = await api.tabs.get(tab.id);
        } catch {
          continue;
        }
        await syncTabInWindow(freshTab, settings, managed);
      }

      await pruneStaleManagedGroups(managed);
      await setManagedGroups(managed);
    });
  }

  function handleGroupRemoved(groupId) {
    return enqueue(async () => {
      const managed = await getManagedGroups();
      if (String(groupId) in managed) {
        delete managed[String(groupId)];
        await setManagedGroups(managed);
      }
    });
  }

  async function injectContentIntoOpenTabs() {
    if (!api.scripting || typeof api.scripting.executeScript !== "function") return;
    const tabs = await api.tabs.query({});
    for (const tab of tabs) {
      if (!tab.id || !tab.url) continue;
      if (!tab.url.startsWith("file://") && !tab.url.startsWith("http://")) continue;
      try {
        await api.scripting.executeScript({
          target: { tabId: tab.id },
          files: ["shared.js", "content.js"],
        });
      } catch {
        // Ignore tabs without permission (e.g. file:// access toggle disabled).
      }
    }
  }

  async function ensureInitialInjection() {
    // Runs on install, extension reload, and after toggling "Allow access to file URLs"
    // (which restarts the extension and clears session storage without firing onInstalled).
    const stored = await sessionStore.get(INJECTED_FLAG_KEY);
    if (stored[INJECTED_FLAG_KEY]) return;
    await sessionStore.set({ [INJECTED_FLAG_KEY]: true });
    await injectContentIntoOpenTabs();
  }

  async function fetchIconAsDataUrl(url) {
    if (typeof url !== "string") return null;
    if (
      !url.startsWith("file://") &&
      !url.startsWith("http://") &&
      !url.startsWith("https://")
    ) {
      return null;
    }
    try {
      const resp = await fetch(url);
      if (!resp.ok) return null;
      const buf = await resp.arrayBuffer();
      if (buf.byteLength === 0 || buf.byteLength > MAX_FETCH_ICON_BYTES) return null;
      const mime = resp.headers.get("content-type")?.split(";")[0] || "image/png";
      const bytes = new Uint8Array(buf);
      let binary = "";
      for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      return `data:${mime};base64,${btoa(binary)}`;
    } catch {
      return null;
    }
  }

  api.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.type !== "fetch-icon") return false;
    fetchIconAsDataUrl(message.url).then((dataUrl) => sendResponse({ dataUrl }));
    return true;
  });

  api.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (changeInfo.url !== undefined || changeInfo.pinned !== undefined) {
      syncSingleTab(tabId);
    }
  });

  api.tabs.onCreated.addListener((tab) => {
    if (tab.id != null && (tab.url || tab.pendingUrl)) {
      syncSingleTab(tab.id);
    }
  });

  api.tabs.onAttached.addListener((tabId) => {
    syncSingleTab(tabId);
  });

  if (api.tabGroups && api.tabGroups.onRemoved) {
    api.tabGroups.onRemoved.addListener((group) => {
      handleGroupRemoved(group.id);
    });
  }

  api.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local" || !changes[STORAGE_KEY]) return;
    syncAllTabs();
    loadSettings().then((settings) => {
      if (settings.enabled && settings.favicon.enabled) {
        injectContentIntoOpenTabs();
      }
    });
  });

  api.runtime.onInstalled.addListener(() => {
    syncAllTabs();
    injectContentIntoOpenTabs();
  });

  api.runtime.onStartup.addListener(() => {
    syncAllTabs();
    injectContentIntoOpenTabs();
  });

  ensureInitialInjection();
})();
