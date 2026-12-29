"use strict";

(() => {
  const {
    api,
    cloneDefaults,
    loadSettings,
    saveSettings,
    normalizeSchemeInput,
    extractScheme,
    matchRule,
    hexToTabGroupColor,
    tabGroupColorHex,
  } = globalThis.LocalTab;

  const isFirefox = navigator.userAgent.includes("Firefox");
  const hasTabGroups = Boolean(
    api.tabGroups && typeof api.tabs.group === "function"
  );

  const els = {
    masterToggle: document.getElementById("master-toggle"),
    controlsBody: document.getElementById("controls-body"),
    faviconEnabled: document.getElementById("favicon-enabled"),
    faviconStyle: document.getElementById("favicon-style"),
    groupsEnabled: document.getElementById("groups-enabled"),
    groupsSameType: document.getElementById("groups-same-type"),
    groupsSameTypeWrap: document.getElementById("groups-same-type-wrap"),
    groupsLabels: document.getElementById("groups-labels"),
    groupsLabelsWrap: document.getElementById("groups-labels-wrap"),
    fileAccessNotice: document.getElementById("file-access-notice"),
    groupsUnsupportedNotice: document.getElementById("groups-unsupported-notice"),
    rulesList: document.getElementById("rules-list"),
    addRuleForm: document.getElementById("add-rule-form"),
    newSchemeInput: document.getElementById("new-scheme-input"),
    newSchemeColor: document.getElementById("new-scheme-color"),
    addError: document.getElementById("add-error"),
    activeTabStatus: document.getElementById("active-tab-status"),
    resetBtn: document.getElementById("reset-btn"),
  };

  let settings = cloneDefaults();
  let fileAccessAllowed = true;
  let activeTabUrl = "";

  function setSegmentedValue(container, value, disabled) {
    container.classList.toggle("is-disabled", disabled);
    for (const btn of container.querySelectorAll("button")) {
      const isActive = btn.dataset.value === value;
      btn.classList.toggle("is-active", isActive);
      btn.setAttribute("aria-checked", String(isActive));
    }
  }

  function renderFileNotice() {
    const fileRule = settings.rules.find((r) => r.scheme === "file");
    const needsWarning =
      !fileAccessAllowed &&
      settings.enabled &&
      settings.favicon.enabled &&
      fileRule &&
      fileRule.enabled;

    els.fileAccessNotice.hidden = !needsWarning;
    if (!needsWarning) return;

    els.fileAccessNotice.replaceChildren();
    const prefix = document.createTextNode(
      isFirefox
        ? "For favicon tint on file:// tabs, enable "
        : "For favicon tint on file:// tabs, turn on "
    );
    const label = document.createElement("strong");
    label.textContent = isFirefox
      ? '"Access local files on your computer"'
      : '"Allow access to file URLs"';
    const mid = document.createTextNode(" in ");
    const addr = document.createElement("code");
    addr.textContent = isFirefox ? "about:addons" : "chrome://extensions";
    const suffix = document.createTextNode(" (tab groups work without it).");

    els.fileAccessNotice.append(prefix, label, mid, addr, suffix);
  }

  function renderActiveTabStatus() {
    if (!activeTabUrl) {
      els.activeTabStatus.textContent = "";
      return;
    }
    const matched = matchRule(activeTabUrl, settings);
    const scheme = extractScheme(activeTabUrl);
    const schemeDisplay =
      scheme && activeTabUrl.toLowerCase().startsWith(`${scheme}://`)
        ? `${scheme}://`
        : scheme
          ? `${scheme}:`
          : "";
    if (matched) {
      els.activeTabStatus.textContent = `Current tab: ${schemeDisplay} (highlighted)`;
    } else if (schemeDisplay) {
      els.activeTabStatus.textContent = `Current tab: ${schemeDisplay}`;
    } else {
      els.activeTabStatus.textContent = "";
    }
  }

  function renderRules() {
    els.rulesList.replaceChildren();
    const showGroupChip = settings.tabGroups.enabled && hasTabGroups;

    for (const rule of settings.rules) {
      const row = document.createElement("div");
      row.className = "rule-row";
      if (!rule.enabled) row.classList.add("is-off");

      const check = document.createElement("input");
      check.type = "checkbox";
      check.className = "rule-check";
      check.checked = rule.enabled;
      check.setAttribute("aria-label", `Enable ${rule.label}`);
      check.addEventListener("change", () => {
        rule.enabled = check.checked;
        persistAndRender();
      });

      const colorInput = document.createElement("input");
      colorInput.type = "color";
      colorInput.value = rule.color;
      colorInput.setAttribute("aria-label", `${rule.label} color`);
      colorInput.addEventListener("input", () => {
        rule.color = colorInput.value.toLowerCase();
        if (showGroupChip) {
          const groupColorName = hexToTabGroupColor(rule.color);
          const chipDot = row.querySelector(".group-chip-dot");
          const chipText = row.querySelector(".group-chip-text");
          if (chipDot) chipDot.style.background = tabGroupColorHex(groupColorName);
          if (chipText) chipText.textContent = groupColorName;
        }
      });
      colorInput.addEventListener("change", () => {
        rule.color = colorInput.value.toLowerCase();
        persistAndRender();
      });

      const label = document.createElement("span");
      label.className = "rule-label";
      if (rule.scheme === "*") label.classList.add("is-wildcard");
      label.textContent = rule.label;

      row.append(check, colorInput, label);

      if (showGroupChip) {
        const groupColorName = hexToTabGroupColor(rule.color);
        const chip = document.createElement("span");
        chip.className = "group-chip";
        chip.title = `Nearest native tab group color: ${groupColorName}`;

        const dot = document.createElement("span");
        dot.className = "group-chip-dot";
        dot.style.background = tabGroupColorHex(groupColorName);

        const text = document.createElement("span");
        text.className = "group-chip-text";
        text.textContent = groupColorName;

        chip.append(dot, text);
        row.append(chip);
      }

      if (!rule.builtin) {
        const removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "remove-btn";
        removeBtn.textContent = "\u00d7";
        removeBtn.title = `Remove ${rule.label}`;
        removeBtn.addEventListener("click", () => {
          settings.rules = settings.rules.filter((r) => r.id !== rule.id);
          persistAndRender();
        });
        row.append(removeBtn);
      }

      els.rulesList.append(row);
    }
  }

  function render() {
    els.masterToggle.checked = settings.enabled;
    els.controlsBody.classList.toggle("is-disabled", !settings.enabled);

    els.faviconEnabled.checked = settings.favicon.enabled;
    setSegmentedValue(
      els.faviconStyle,
      settings.favicon.style,
      !settings.favicon.enabled
    );

    els.groupsEnabled.checked = settings.tabGroups.enabled && hasTabGroups;
    els.groupsEnabled.disabled = !hasTabGroups;
    const groupsDisabled = !settings.tabGroups.enabled || !hasTabGroups;
    els.groupsSameType.checked = settings.tabGroups.groupSameType;
    els.groupsSameType.disabled = groupsDisabled;
    els.groupsSameTypeWrap.classList.toggle("is-disabled", groupsDisabled);
    els.groupsLabels.checked = settings.tabGroups.showLabels;
    els.groupsLabels.disabled = groupsDisabled;
    els.groupsLabelsWrap.classList.toggle("is-disabled", groupsDisabled);
    els.groupsUnsupportedNotice.hidden = hasTabGroups;

    renderFileNotice();
    renderRules();
    renderActiveTabStatus();
  }

  async function persistAndRender() {
    settings = await saveSettings(settings);
    render();
  }

  function showAddError(message) {
    els.addError.textContent = message;
    els.addError.hidden = !message;
  }

  function bindEvents() {
    els.masterToggle.addEventListener("change", () => {
      settings.enabled = els.masterToggle.checked;
      persistAndRender();
    });

    els.faviconEnabled.addEventListener("change", () => {
      settings.favicon.enabled = els.faviconEnabled.checked;
      persistAndRender();
    });

    els.faviconStyle.addEventListener("click", (event) => {
      const btn = event.target.closest("button[data-value]");
      if (!btn) return;
      settings.favicon.style = btn.dataset.value;
      persistAndRender();
    });

    els.groupsEnabled.addEventListener("change", () => {
      settings.tabGroups.enabled = els.groupsEnabled.checked;
      persistAndRender();
    });

    els.groupsSameType.addEventListener("change", () => {
      settings.tabGroups.groupSameType = els.groupsSameType.checked;
      persistAndRender();
    });

    els.groupsLabels.addEventListener("change", () => {
      settings.tabGroups.showLabels = els.groupsLabels.checked;
      persistAndRender();
    });

    els.addRuleForm.addEventListener("submit", (event) => {
      event.preventDefault();
      showAddError("");

      const scheme = normalizeSchemeInput(els.newSchemeInput.value);
      if (!scheme) {
        showAddError("Enter a valid scheme like ftp, about, chrome, or view-source.");
        return;
      }
      if (scheme === "https") {
        showAddError("https:// is always unhighlighted.");
        return;
      }
      if (settings.rules.some((r) => r.scheme === scheme)) {
        showAddError(`${scheme}:// already has a rule.`);
        return;
      }

      const otherIndex = settings.rules.findIndex((r) => r.scheme === "*");
      const newRule = {
        id: `custom:${scheme}`,
        scheme,
        label: `${scheme}://`,
        groupTitle: scheme,
        enabled: true,
        color: els.newSchemeColor.value.toLowerCase(),
        builtin: false,
      };
      if (otherIndex >= 0) {
        settings.rules.splice(otherIndex, 0, newRule);
      } else {
        settings.rules.push(newRule);
      }

      els.newSchemeInput.value = "";
      persistAndRender();
    });

    els.newSchemeInput.addEventListener("input", () => {
      if (!els.addError.hidden) showAddError("");
    });

    els.resetBtn.addEventListener("click", () => {
      settings = cloneDefaults();
      showAddError("");
      persistAndRender();
    });
  }

  async function init() {
    bindEvents();
    settings = await loadSettings();

    if (api.extension && typeof api.extension.isAllowedFileSchemeAccess === "function") {
      try {
        fileAccessAllowed = Boolean(await api.extension.isAllowedFileSchemeAccess());
      } catch {
        fileAccessAllowed = true;
      }
    }

    try {
      const [activeTab] = await api.tabs.query({ active: true, currentWindow: true });
      activeTabUrl = activeTab?.url || "";
    } catch {
      activeTabUrl = "";
    }

    render();
  }

  init();
})();
