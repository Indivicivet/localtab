import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

const ROOT = path.resolve(import.meta.dirname, "..");
const SHARED_CODE = fs.readFileSync(path.join(ROOT, "src", "shared.js"), "utf8");
const BACKGROUND_CODE = fs.readFileSync(
  path.join(ROOT, "src", "background.js"),
  "utf8"
);

function loadShared(mockApi = {}) {
  const sandbox = {
    globalThis: {},
    chrome: mockApi,
    console,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(SHARED_CODE, sandbox);
  return sandbox.LocalTab;
}

function createMockBrowserHarness() {
  const storageData = { local: {}, session: {} };
  const storageListeners = [];
  const tabUpdatedListeners = [];
  const tabCreatedListeners = [];
  const tabAttachedListeners = [];
  const groupRemovedListeners = [];

  let nextGroupId = 100;
  const tabs = new Map();
  const groups = new Map();

  function makeStore(area) {
    return {
      async get(key) {
        if (typeof key === "string") {
          return { [key]: storageData[area][key] };
        }
        return { ...storageData[area] };
      },
      async set(obj) {
        const changes = {};
        for (const [k, v] of Object.entries(obj)) {
          changes[k] = { oldValue: storageData[area][k], newValue: v };
          storageData[area][k] = structuredClone(v);
        }
        for (const listener of storageListeners) {
          listener(changes, area);
        }
      },
    };
  }

  const mockApi = {
    storage: {
      local: makeStore("local"),
      session: makeStore("session"),
      onChanged: {
        addListener(fn) {
          storageListeners.push(fn);
        },
      },
    },
    tabs: {
      async get(tabId) {
        const tab = tabs.get(tabId);
        if (!tab) throw new Error(`Missing tab ${tabId}`);
        return { ...tab };
      },
      async query(filter = {}) {
        return Array.from(tabs.values())
          .filter((tab) => {
            if (filter.groupId !== undefined && tab.groupId !== filter.groupId) {
              return false;
            }
            if (filter.windowId !== undefined && tab.windowId !== filter.windowId) {
              return false;
            }
            return true;
          })
          .map((t) => ({ ...t }));
      },
      async group({ tabIds, groupId, createProperties }) {
        const ids = Array.isArray(tabIds) ? tabIds : [tabIds];
        let targetId = groupId;
        if (targetId === undefined) {
          targetId = nextGroupId++;
          const firstTab = tabs.get(ids[0]);
          groups.set(targetId, {
            id: targetId,
            title: "",
            color: "grey",
            windowId: createProperties?.windowId ?? firstTab.windowId,
          });
        } else if (!groups.has(targetId)) {
          throw new Error(`Missing group ${targetId}`);
        }

        const oldGroups = new Set();
        for (const id of ids) {
          const tab = tabs.get(id);
          if (!tab) throw new Error(`Missing tab ${id}`);
          if (tab.pinned) throw new Error("Cannot group pinned tab");
          if (tab.groupId !== -1) oldGroups.add(tab.groupId);
          tab.groupId = targetId;
        }
        cleanupEmptyGroups(oldGroups);
        return targetId;
      },
      async ungroup(tabIds) {
        const ids = Array.isArray(tabIds) ? tabIds : [tabIds];
        const oldGroups = new Set();
        for (const id of ids) {
          const tab = tabs.get(id);
          if (!tab) continue;
          if (tab.groupId !== -1) oldGroups.add(tab.groupId);
          tab.groupId = -1;
        }
        cleanupEmptyGroups(oldGroups);
      },
      onUpdated: { addListener: (fn) => tabUpdatedListeners.push(fn) },
      onCreated: { addListener: (fn) => tabCreatedListeners.push(fn) },
      onAttached: { addListener: (fn) => tabAttachedListeners.push(fn) },
    },
    tabGroups: {
      TAB_GROUP_ID_NONE: -1,
      async query() {
        return Array.from(groups.values()).map((g) => ({ ...g }));
      },
      async update(groupId, props) {
        const group = groups.get(groupId);
        if (!group) throw new Error(`Missing group ${groupId}`);
        Object.assign(group, props);
        return { ...group };
      },
      onRemoved: { addListener: (fn) => groupRemovedListeners.push(fn) },
    },
    runtime: {
      onInstalled: { addListener() {} },
      onStartup: { addListener() {} },
      onMessage: { addListener() {} },
    },
  };

  function cleanupEmptyGroups(candidateIds) {
    for (const gid of candidateIds) {
      const stillHasTab = Array.from(tabs.values()).some((t) => t.groupId === gid);
      if (!stillHasTab && groups.has(gid)) {
        const removed = groups.get(gid);
        groups.delete(gid);
        for (const fn of groupRemovedListeners) fn(removed);
      }
    }
  }

  const sandbox = {
    globalThis: {},
    chrome: mockApi,
    console,
    setTimeout,
    clearTimeout,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(SHARED_CODE, sandbox);
  vm.runInNewContext(BACKGROUND_CODE, sandbox);

  return {
    api: mockApi,
    LocalTab: sandbox.LocalTab,
    tabs,
    groups,
    addTab(tab) {
      tabs.set(tab.id, { groupId: -1, pinned: false, windowId: 1, ...tab });
    },
    addUserGroup(id, props) {
      groups.set(id, { id, title: "User", color: "blue", windowId: 1, ...props });
    },
    async emitTabUpdated(tabId, changeInfo) {
      const tab = tabs.get(tabId);
      if (changeInfo.url !== undefined) tab.url = changeInfo.url;
      if (changeInfo.pinned !== undefined) tab.pinned = changeInfo.pinned;
      for (const fn of tabUpdatedListeners) fn(tabId, changeInfo, { ...tab });
      await new Promise((r) => setTimeout(r, 20));
    },
  };
}

test("extractScheme and normalizeSchemeInput handle common URL forms", () => {
  const lt = loadShared();
  assert.equal(lt.extractScheme("file:///C:/Users/demo.html"), "file");
  assert.equal(lt.extractScheme("HTTP://localhost:8000/test"), "http");
  assert.equal(lt.extractScheme("view-source:https://example.com"), "view-source");
  assert.equal(lt.extractScheme("about:config"), "about");
  assert.equal(lt.extractScheme(""), null);

  assert.equal(lt.normalizeSchemeInput("  FTP://example.com "), "ftp");
  assert.equal(lt.normalizeSchemeInput("view-source:"), "view-source");
  assert.equal(lt.normalizeSchemeInput("chrome"), "chrome");
  assert.equal(lt.normalizeSchemeInput("123invalid"), null);
  assert.equal(lt.normalizeSchemeInput("bad scheme"), null);
});

test("matchRule enforces defaults, precedence, and ignored new-tab URLs", () => {
  const lt = loadShared();
  const settings = lt.cloneDefaults();

  assert.equal(lt.matchRule("file:///tmp/notes.html", settings)?.id, "file");
  assert.equal(lt.matchRule("http://localhost:3000", settings), null);
  assert.equal(lt.matchRule("https://example.com", settings), null);
  assert.equal(lt.matchRule("ftp://files.example.com", settings), null);

  // Turning on "other" matches non-https schemes except ignored new-tab pages.
  settings.rules.find((r) => r.scheme === "*").enabled = true;
  assert.equal(lt.matchRule("ftp://files.example.com", settings)?.id, "other");
  assert.equal(lt.matchRule("chrome://extensions", settings)?.id, "other");
  assert.equal(lt.matchRule("chrome://newtab/", settings), null);
  assert.equal(lt.matchRule("about:newtab", settings), null);
  assert.equal(lt.matchRule("about:blank", settings), null);

  // Disabled http:// rule must NOT fall through to "other".
  assert.equal(lt.matchRule("http://example.com", settings), null);

  // Enabling http:// matches it cleanly.
  settings.rules.find((r) => r.scheme === "http").enabled = true;
  assert.equal(lt.matchRule("http://localhost:3000", settings)?.id, "http");

  // Master toggle disables everything.
  settings.enabled = false;
  assert.equal(lt.matchRule("file:///tmp/notes.html", settings), null);
});

test("hexToTabGroupColor maps colors to intuitive browser tab-group palette names", () => {
  const lt = loadShared();
  assert.equal(lt.hexToTabGroupColor("#f97316"), "orange");
  assert.equal(lt.hexToTabGroupColor("#ef4444"), "red");
  assert.equal(lt.hexToTabGroupColor("#eab308"), "yellow");
  assert.equal(lt.hexToTabGroupColor("#22c55e"), "green");
  assert.equal(lt.hexToTabGroupColor("#06b6d4"), "cyan");
  assert.equal(lt.hexToTabGroupColor("#3b82f6"), "blue");
  assert.equal(lt.hexToTabGroupColor("#8b5cf6"), "purple");
  assert.equal(lt.hexToTabGroupColor("#ec4899"), "pink");
  assert.equal(lt.hexToTabGroupColor("#808080"), "grey");
  assert.equal(lt.hexToTabGroupColor("#111111"), "grey");
});

test("normalizeSettings keeps builtin rules and sanitizes custom rules", () => {
  const lt = loadShared();
  const normalized = lt.normalizeSettings({
    enabled: true,
    favicon: { enabled: true, style: "invalid-style" },
    tabGroups: { enabled: false, groupSameType: true, showLabels: true },
    rules: [
      { id: "file", scheme: "file", enabled: false, color: "#123456", builtin: true },
      { scheme: "FTP://", color: "#00ff00", enabled: true },
      { scheme: "https", color: "#ff0000", enabled: true },
      { scheme: "ftp", color: "#ff0000", enabled: true },
    ],
  });

  assert.equal(normalized.favicon.style, "badge");
  assert.equal(normalized.tabGroups.enabled, false);
  assert.equal(normalized.tabGroups.groupSameType, true);
  assert.equal(normalized.tabGroups.showLabels, true);
  assert.deepEqual(
    Array.from(normalized.rules, (r) => r.scheme),
    ["file", "http", "ftp", "*"]
  );
  assert.equal(normalized.rules[0].enabled, false);
  assert.equal(normalized.rules[0].color, "#123456");
  assert.equal(normalized.rules[2].color, "#00ff00");
});

test("background groups matching tabs, preserves managed state across mode toggles, and respects user groups & pinned tabs", async () => {
  const h = createMockBrowserHarness();

  // Enable http:// for this test so we verify both file:// and http:// grouping + redirect.
  const initialSettings = h.LocalTab.cloneDefaults();
  initialSettings.rules.find((r) => r.scheme === "http").enabled = true;
  await h.LocalTab.saveSettings(initialSettings);

  h.addUserGroup(50, { title: "Work", color: "blue", windowId: 1 });
  h.addTab({ id: 1, url: "file:///C:/a.html", windowId: 1 });
  h.addTab({ id: 2, url: "file:///C:/b.pdf", windowId: 1 });
  h.addTab({ id: 3, url: "http://example.com", windowId: 1 });
  h.addTab({ id: 4, url: "file:///C:/in-user-group.html", windowId: 1, groupId: 50 });
  h.addTab({ id: 5, url: "file:///C:/pinned.html", windowId: 1, pinned: true });

  await h.emitTabUpdated(1, { url: "file:///C:/a.html" });
  await h.emitTabUpdated(2, { url: "file:///C:/b.pdf" });
  await h.emitTabUpdated(3, { url: "http://example.com" });
  await h.emitTabUpdated(4, { url: "file:///C:/in-user-group.html" });
  await h.emitTabUpdated(5, { url: "file:///C:/pinned.html" });

  // By default (groupSameType=false), tabs 1 and 2 get separate individual orange groups
  // with no title text so they stay in place in the tab strip.
  const g1Initial = h.tabs.get(1).groupId;
  const g2Initial = h.tabs.get(2).groupId;
  assert.notEqual(g1Initial, -1);
  assert.notEqual(g2Initial, -1);
  assert.notEqual(g1Initial, g2Initial);
  assert.equal(h.groups.get(g1Initial).color, "orange");
  assert.equal(h.groups.get(g1Initial).title, "");
  assert.equal(h.groups.get(g2Initial).color, "orange");
  assert.equal(h.groups.get(g2Initial).title, "");

  // Tab 3 is in its own red group.
  const httpGroupId = h.tabs.get(3).groupId;
  assert.notEqual(httpGroupId, -1);
  assert.notEqual(httpGroupId, g1Initial);
  assert.equal(h.groups.get(httpGroupId).color, "red");
  assert.equal(h.groups.get(httpGroupId).title, "");

  // User group tab and pinned tab were never touched.
  assert.equal(h.tabs.get(4).groupId, 50);
  assert.equal(h.tabs.get(5).groupId, -1);

  // Redirecting tab 3 from http:// to https:// ungroups it automatically.
  await h.emitTabUpdated(3, { url: "https://example.com" });
  assert.equal(h.tabs.get(3).groupId, -1);
  assert.equal(h.groups.has(httpGroupId), false);

  // Enabling showLabels and groupSameType merges tabs 1 and 2 into one labeled group,
  // and toggling groupSameType off splits them back cleanly without losing managed state.
  const updated = await h.LocalTab.loadSettings();
  updated.tabGroups.showLabels = true;
  updated.tabGroups.groupSameType = true;
  await h.LocalTab.saveSettings(updated);
  await new Promise((r) => setTimeout(r, 30));

  const mergedGroupId = h.tabs.get(1).groupId;
  assert.notEqual(mergedGroupId, -1);
  assert.equal(h.tabs.get(2).groupId, mergedGroupId);
  assert.equal(h.groups.get(mergedGroupId).title, "file");
  assert.equal(h.groups.get(mergedGroupId).color, "orange");

  updated.tabGroups.groupSameType = false;
  await h.LocalTab.saveSettings(updated);
  await new Promise((r) => setTimeout(r, 30));

  const split1 = h.tabs.get(1).groupId;
  const split2 = h.tabs.get(2).groupId;
  assert.notEqual(split1, -1);
  assert.notEqual(split2, -1);
  assert.notEqual(split1, split2);
  assert.equal(h.groups.get(split1).title, "file");
  assert.equal(h.groups.get(split2).title, "file");

  // Disabling tab groups cleanly ungroups all managed tabs (proving none were orphaned).
  updated.tabGroups.enabled = false;
  await h.LocalTab.saveSettings(updated);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(h.tabs.get(1).groupId, -1);
  assert.equal(h.tabs.get(2).groupId, -1);
  assert.equal(h.tabs.get(4).groupId, 50);
});

test("background reclaims orphaned LocalTab groups after restart while leaving user groups intact", async () => {
  const h = createMockBrowserHarness();

  // Simulate a pre-existing orphaned LocalTab group (e.g. after browser restart / upgrade)
  // alongside a user-created named group containing a file:// tab.
  h.addUserGroup(70, { title: "file", color: "orange", windowId: 1 });
  h.addUserGroup(80, { title: "My Notes", color: "orange", windowId: 1 });
  h.addTab({ id: 1, url: "file:///C:/a.html", windowId: 1, groupId: 70 });
  h.addTab({ id: 2, url: "file:///C:/b.html", windowId: 1, groupId: 80 });

  // Saving settings with showLabels=false should reclaim group 70 and clear its label,
  // while leaving user group 80 ("My Notes") untouched.
  const settings = h.LocalTab.cloneDefaults();
  settings.tabGroups.showLabels = false;
  await h.LocalTab.saveSettings(settings);
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(h.groups.get(70).title, "");
  assert.equal(h.groups.get(80).title, "My Notes");

  // Toggling showLabels back ON updates reclaimed group 70 to "file".
  settings.tabGroups.showLabels = true;
  await h.LocalTab.saveSettings(settings);
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(h.groups.get(70).title, "file");
  assert.equal(h.groups.get(80).title, "My Notes");
});
