#!/usr/bin/env python3
"""
Build self-hosted WOFF2 subsets for the page's web fonts.

Only the characters actually used by the page (index.html + src/*.js) are kept,
so the Chinese display font shrinks from ~26 MB to well under 200 KB.

Re-run after changing any user-visible copy, then bump the `?v=` of the font
URLs in public/styles.css so browsers drop the year-long cached files.

Requires: pip install fonttools brotli

Usage:
  python3 scripts/subset_fonts.py --src-dir ~/Downloads/fonts

--src-dir must contain (official releases, all SIL OFL 1.1):
  LXGWWenKai-Regular.ttf, LXGWWenKai-Medium.ttf   https://github.com/lxgw/LxgwWenKai/releases
  CormorantGaramond-SemiBold.otf                    https://github.com/CatharsisFonts/Cormorant/releases
  JetBrainsMono-Regular.ttf, JetBrainsMono-Medium.ttf  https://github.com/JetBrains/JetBrainsMono/releases
"""

import argparse
import sys
from pathlib import Path

from fontTools import subset

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "public"
ASCII = "".join(chr(c) for c in range(0x20, 0x7F))

# (source file, output file, character set key)
FONTS = [
    ("LXGWWenKai-Regular.ttf", "lxgw-wenkai-regular.woff2", "page"),
    ("LXGWWenKai-Medium.ttf", "lxgw-wenkai-medium.woff2", "page"),
    ("CormorantGaramond-SemiBold.otf", "cormorant-garamond-semibold.woff2", "ascii"),
    ("JetBrainsMono-Regular.ttf", "jetbrains-mono-regular.woff2", "ascii"),
    ("JetBrainsMono-Medium.ttf", "jetbrains-mono-medium.woff2", "ascii"),
]


def collect_page_chars() -> str:
    """Every character appearing in the page markup and scripts, plus printable ASCII."""
    chars = set(ASCII)
    sources = [PUBLIC / "index.html", *sorted((PUBLIC / "src").glob("*.js"))]
    for path in sources:
        chars.update(path.read_text(encoding="utf-8"))
    # Common CJK punctuation that dynamic messages may use
    chars.update("，。、：；！？「」『』（）《》·—…“”‘’")
    return "".join(sorted(c for c in chars if c.isprintable()))


def build(src: Path, out: Path, text: str) -> None:
    options = subset.Options(
        flavor="woff2",
        layout_features=["*"],
        name_IDs=["*"],
        name_languages=["*"],
        notdef_outline=True,
        hinting=False,
    )
    font = subset.load_font(str(src), options)
    subsetter = subset.Subsetter(options)
    subsetter.populate(text=text)
    subsetter.subset(font)
    subset.save_font(font, str(out), options)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--src-dir", required=True, help="Directory holding the original font files")
    parser.add_argument("--out-dir", default=str(PUBLIC / "fonts"))
    args = parser.parse_args()

    src_dir = Path(args.src_dir).expanduser()
    out_dir = Path(args.out_dir).expanduser()
    out_dir.mkdir(parents=True, exist_ok=True)

    charsets = {"page": collect_page_chars(), "ascii": ASCII}
    print(f"Page character set: {len(charsets['page'])} glyphs")

    missing = [name for name, _, _ in FONTS if not (src_dir / name).exists()]
    if missing:
        print(f"Missing in {src_dir}: {', '.join(missing)}", file=sys.stderr)
        sys.exit(1)

    for name, out_name, key in FONTS:
        out = out_dir / out_name
        build(src_dir / name, out, charsets[key])
        print(f"{name} -> {out.relative_to(ROOT)} ({out.stat().st_size / 1024:.1f} KB)")


if __name__ == "__main__":
    main()
