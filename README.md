# LocalTab

Cross-browser extension (Chrome and Firefox) that highlights local (`file://`) tabs so they are easy to disambiguate from live versions.

You can optionally highlight any sort of URL path (e.g. `http://`, `ftp://`).

**Chrome** (tab groups + badge favicon):

![Chrome tab bar with highlighted local file tabs](screenshots/chrome-tabs.png)

**Firefox** (tab groups):

![Firefox tab bar with highlighted local file tabs](screenshots/firefox-tabs.png)

**Settings popup**:

<img src="screenshots/settings-popup.png" alt="LocalTab settings popup" width="348" />

## Features

- Per-scheme toggles and custom colors with defaults for `file://` (on, orange), `http://` (off, red), and an opt-in `other non-https` catch-all (off, purple).
- Add rules for any other scheme (`ftp`, `about`, `chrome`, `view-source`, etc.).
- Two highlighting mechanisms that stay visible on inactive tabs:
  - Favicon highlight (`Badge`, `Ring`, or `Tint`), plus distinct colored fallback icons for pages without a favicon (such as local HTML files).
  - Native browser Tab Groups (individual per-tab highlight by default, with optional `Group same type` and `Labels` toggles off by default), which also covers tabs where content scripts cannot run (`file://` PDFs, images, `chrome://`, `about:`). Never touches user-created tab groups or pinned tabs.

## Build

```powershell
python build.py
```

Outputs unpacked extensions to `dist/chrome/` and `dist/firefox/`. Pass `--zip` to also generate `dist/localtab-chrome.zip` and `dist/localtab-firefox.xpi`.

## Install unpacked

### Chrome / Edge / Brave

1. Open `chrome://extensions` and enable Developer mode.
2. Click Load unpacked and select `dist/chrome`.
3. Open LocalTab Details and enable "Allow access to file URLs" so favicon tinting works on `file:///` tabs (tab groups work either way).

### Firefox

1. Open `about:debugging#/runtime/this-firefox`.
2. Click Load Temporary Add-on and select `dist/firefox/manifest.json`.
3. On Firefox 153+, enable "Access local files on your computer" under `about:addons` -> LocalTab -> Permissions for favicon tinting on `file:///` tabs. Native tab groups require Firefox 139+.

## Tests

```powershell
python -m unittest discover -s tests
node --test tests/shared.test.mjs
```
