"""Build script for LocalTab Chrome and Firefox extensions."""

import argparse
import json
from pathlib import Path
import shutil
import zipfile

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent
SRC_DIR = ROOT / "src"
MANIFESTS_DIR = ROOT / "manifests"
DIST_DIR = ROOT / "dist"
ICONS_DIR = SRC_DIR / "icons"
ICON_SIZES = (16, 32, 48, 128)


def generate_icons(output_dir: Path) -> None:
    """Render supersampled PNG icons representing a highlighted browser tab."""
    output_dir.mkdir(parents=True, exist_ok=True)
    canvas_size = 512
    img = Image.new("RGBA", (canvas_size, canvas_size), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)

    # Outer dark slate rounded badge background.
    draw.rounded_rectangle(
        (24, 24, 488, 488),
        radius=104,
        fill=(30, 34, 43, 255),
    )

    # Top-left highlighted browser tab silhouette in warm amber/orange.
    draw.rounded_rectangle(
        (76, 92, 312, 216),
        radius=44,
        corners=(True, True, False, False),
        fill=(249, 115, 22, 255),
    )
    # Inactive muted neighbor tab stub on the right for visual context.
    draw.rounded_rectangle(
        (332, 112, 436, 216),
        radius=34,
        corners=(True, True, False, False),
        fill=(68, 76, 92, 255),
    )

    # Browser viewport card below the tab bar, flush with the active tab on the left.
    draw.rounded_rectangle(
        (76, 192, 436, 420),
        radius=44,
        corners=(False, True, True, True),
        fill=(248, 250, 252, 255),
    )

    # Minimal file/page lines inside the viewport.
    draw.rounded_rectangle(
        (124, 258, 324, 286),
        radius=14,
        fill=(249, 115, 22, 255),
    )
    draw.rounded_rectangle(
        (124, 310, 388, 334),
        radius=12,
        fill=(148, 163, 184, 255),
    )
    draw.rounded_rectangle(
        (124, 354, 296, 378),
        radius=12,
        fill=(203, 213, 225, 255),
    )

    for size in ICON_SIZES:
        resized = img.resize((size, size), Image.Resampling.LANCZOS)
        resized.save(output_dir / f"icon-{size}.png", format="PNG")


def deep_merge(base: dict, override: dict) -> dict:
    merged = dict(base)
    for key, value in override.items():
        if isinstance(value, dict) and isinstance(merged.get(key), dict):
            merged[key] = deep_merge(merged[key], value)
        else:
            merged[key] = value
    return merged


def build_target(target: str, make_zip: bool) -> Path:
    base_manifest = json.loads((MANIFESTS_DIR / "base.json").read_text("utf-8"))
    target_manifest = json.loads((MANIFESTS_DIR / f"{target}.json").read_text("utf-8"))
    manifest = deep_merge(base_manifest, target_manifest)

    out_dir = DIST_DIR / target
    if out_dir.exists():
        shutil.rmtree(out_dir)
    shutil.copytree(SRC_DIR, out_dir)

    if target == "chrome":
        (out_dir / "service_worker.js").write_text(
            '"use strict";\n\nimportScripts("shared.js", "background.js");\n',
            encoding="utf-8",
        )

    (out_dir / "manifest.json").write_text(
        json.dumps(manifest, indent=2) + "\n",
        encoding="utf-8",
    )

    if make_zip:
        ext = "xpi" if target == "firefox" else "zip"
        archive_path = DIST_DIR / f"localtab-{target}.{ext}"
        with zipfile.ZipFile(archive_path, "w", zipfile.ZIP_DEFLATED) as zf:
            for file_path in sorted(out_dir.rglob("*")):
                if file_path.is_file():
                    zf.write(file_path, file_path.relative_to(out_dir))

    return out_dir


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Build LocalTab for Chrome and Firefox."
    )
    parser.add_argument(
        "--targets",
        nargs="+",
        choices=("chrome", "firefox"),
        default=("chrome", "firefox"),
        help="Browser targets to build.",
    )
    parser.add_argument(
        "--zip",
        action="store_true",
        help="Also create .zip (Chrome) and .xpi (Firefox) archives in dist/.",
    )
    parser.add_argument(
        "--regenerate-icons",
        action="store_true",
        help="Regenerate PNG icons in src/icons before building.",
    )
    args = parser.parse_args()

    if args.regenerate_icons or any(
        not (ICONS_DIR / f"icon-{size}.png").exists() for size in ICON_SIZES
    ):
        generate_icons(ICONS_DIR)

    for target in args.targets:
        out_dir = build_target(target, make_zip=args.zip)
        print(f"Built {target}: {out_dir}")


if __name__ == "__main__":
    main()
