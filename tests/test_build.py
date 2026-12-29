"""Verification tests for build.py Chrome and Firefox outputs."""

import json
from pathlib import Path
import subprocess
import sys
import unittest
import zipfile

from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
DIST_DIR = ROOT / "dist"


class TestBuild(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        result = subprocess.run(
            [sys.executable, str(ROOT / "build.py"), "--zip", "--regenerate-icons"],
            cwd=ROOT,
            capture_output=True,
            text=True,
            check=True,
        )
        cls.build_output = result.stdout

    def test_icons_generated_with_expected_dimensions(self) -> None:
        for size in (16, 32, 48, 128):
            icon_path = ROOT / "src" / "icons" / f"icon-{size}.png"
            self.assertTrue(icon_path.is_file(), f"Missing {icon_path}")
            with Image.open(icon_path) as img:
                self.assertEqual(img.size, (size, size))

    def test_chrome_manifest_and_files(self) -> None:
        chrome_dir = DIST_DIR / "chrome"
        manifest = json.loads((chrome_dir / "manifest.json").read_text("utf-8"))
        self.assertEqual(manifest["manifest_version"], 3)
        self.assertEqual(
            manifest["background"], {"service_worker": "service_worker.js"}
        )
        self.assertNotIn("browser_specific_settings", manifest)
        self.assertTrue((chrome_dir / "service_worker.js").is_file())
        self.assertTrue((chrome_dir / "shared.js").is_file())
        self.assertTrue((chrome_dir / "background.js").is_file())
        self.assertTrue((chrome_dir / "content.js").is_file())
        self.assertTrue((chrome_dir / "popup.html").is_file())

    def test_firefox_manifest_and_files(self) -> None:
        firefox_dir = DIST_DIR / "firefox"
        manifest = json.loads((firefox_dir / "manifest.json").read_text("utf-8"))
        self.assertEqual(manifest["manifest_version"], 3)
        self.assertEqual(
            manifest["background"], {"scripts": ["shared.js", "background.js"]}
        )
        self.assertIn("gecko", manifest["browser_specific_settings"])
        self.assertFalse((firefox_dir / "service_worker.js").exists())

    def test_archives_created(self) -> None:
        for archive_name in ("localtab-chrome.zip", "localtab-firefox.xpi"):
            archive_path = DIST_DIR / archive_name
            self.assertTrue(archive_path.is_file(), f"Missing {archive_path}")
            with zipfile.ZipFile(archive_path) as zf:
                names = set(zf.namelist())
                self.assertIn("manifest.json", names)
                self.assertIn("shared.js", names)
                self.assertIn("background.js", names)
                self.assertIn("content.js", names)
                self.assertIn("popup.html", names)


if __name__ == "__main__":
    unittest.main()
