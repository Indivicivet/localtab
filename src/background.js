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

  // Serialize tab-group work per window to avoid creating duplicate scheme groups on rapid opens.
  const windowQueues = new Map();

  function supportsTabGroups() {
    return Boolean(
      api.tabGroups &&
        typeof api.tabGroups.update === "function" &&
        typeof api.tabs.group === "function" &&
        typeof api.tabs.ungroup === "function"
    );
  }

  function enqueueWindow(windowId, task) {
    const prev = windowQueues.get(windowId) ?? Promise.resolve();
    const next = prev.then(task, task);
    windowQueues.set(windowId, next);
    next.finally(() => {
      if (windowQueues.get(windowId) === next) {
        windowQueues.delete(windowId);
      }
    });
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

  async function removeManagedGroup(groupId) {
    const managed = await getManagedGroups();
    if (String(groupId) in managed) {
      delete managed[String(groupId)];
      await setManagedGroups(managed);
    }
  }

  async function pruneStaleManagedGroups(managed) {
    if (!supportsTabGroups()) return managed;
    const activeGroups = await api.tabGroups.query({});
    const activeIds = new Set(activeGroups.map((g) => String(g.id)));
    let changed = false;
    for (const id of Object.keys(managed)) {
      if (!activeIds.has(id)) {
        delete managed[id];
        changed = true;
      }
    }
    if (changed) await setManagedGroups(managed);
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
    const targetTitle = mode === "per-scheme" ? rule.groupTitle : "";

    if (mode === "per-tab") {
      // Keep the tab in its own 1-tab managed group so its position in the tab strip stays fixed.
      if (currentManaged && currentManaged.mode === "per-tab") {
        const tabsInGroup = await api.tabs.query({ groupId: currentGroupId });
        if (tabsInGroup.length === 1) {
          if (
            currentManaged.ruleId !== rule.id ||
            currentManaged.color !== targetColor
          ) {
            await safeUpdateGroup(currentGroupId, {
              title: "",
              color: targetColor,
            });
            managed[String(currentGroupId)] = {
              ruleId: rule.id,
              mode: "per-tab",
              windowId: tab.windowId,
              color: targetColor,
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
          title: "",
          color: targetColor,
        });
        managed[String(newGroupId)] = {
          ruleId: rule.id,
          mode: "per-tab",
          windowId: tab.windowId,
          color: targetColor,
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
          // Existing group disappeared; recreate below.
          delete managed[String(targetGroupId)];
          await createSchemeGroup(tab, rule, targetColor, targetTitle, managed);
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

    await createSchemeGroup(tab, rule, targetColor, targetTitle, managed);
  }

  async function createSchemeGroup(tab, rule, targetColor, targetTitle, managed) {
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

  async function syncSingleTab(tabId) {
    if (!supportsTabGroups()) return;
    let tab;
    try {
      tab = await api.tabs.get(tabId);
    } catch {
      return;
    }
    if (!tab || tab.windowId == null) return;

    await enqueueWindow(tab.windowId, async () => {
      let freshTab;
      try {
        freshTab = await api.tabs.get(tabId);
      } catch {
        return;
      }
      const settings = await loadSettings();
      const managed = await pruneStaleManagedGroups(await getManagedGroups());
      await syncTabInWindow(freshTab, settings, managed);
      await setManagedGroups(managed);
    });
  }

  async function syncAllTabs() {
    if (!supportsTabGroups()) return;
    const settings = await loadSettings();
    const tabs = await api.tabs.query({});
    const byWindow = new Map();
    for (const tab of tabs) {
      if (!byWindow.has(tab.windowId)) byWindow.set(tab.windowId, []);
      byWindow.get(tab.windowId).push(tab);
    }

    await Promise.all(
      Array.from(byWindow.entries()).map(([windowId, windowTabs]) =>
        enqueueWindow(windowId, async () => {
          const managed = await pruneStaleManagedGroups(await getManagedGroups());
          for (const tab of windowTabs) {
            let freshTab;
            try {
              freshTab = await api.tabs.get(tab.id);
            } catch {
              continue;
            }
            await syncTabInWindow(freshTab, settings, managed);
          }
          await setManagedGroups(managed);
        })
      )
    );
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
        // Ignore tabs without permission (e.g. file:// access toggle disabled, PDF viewer).
      }
    }
  }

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
      removeManagedGroup(group.id);
    });
  }

  api.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local" || !changes[STORAGE_KEY]) return;
    syncAllTabs();
  });

  api.runtime.onInstalled.addListener(() => {
    syncAllTabs();
    injectContentIntoOpenTabs();
  });

  api.runtime.onStartup.addListener(() => {
    syncAllTabs();
  });
})();
