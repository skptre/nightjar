"""Keep the company logo set up to date.

    uv run --group logos python -m poller.tools.logos missing --site _site
    uv run --group logos python -m poller.tools.logos add "Acme Robotics" acme.com
    uv run --group logos python -m poller.tools.logos add "Acme Robotics" ./acme.png

``missing`` lists companies with open jobs and no logo, most jobs first. ``add``
takes the company's own website icon (or a picture you give it), squares it up and
saves it. Look at the result before committing: a wrong logo is worse than a letter,
and an icon can belong to the site's builder instead of the company.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import re
import unicodedata
from collections import Counter
from pathlib import Path
from typing import TYPE_CHECKING, Any
from urllib.parse import urljoin

if TYPE_CHECKING:
    from collections.abc import Iterable

ROOT = Path(__file__).resolve().parents[2]
INDEX = ROOT / "app/src/logos/index.json"
PICTURES = ROOT / "app/public/logos"
SIZE = 128
MIN_ICON = 48


def company_key(name: str) -> str:
    """The same key as app/src/lib/company-key.ts."""
    plain = unicodedata.normalize("NFKD", name.lower())
    return re.sub(r"[^a-z0-9]+", " ", plain).strip()


def missing(rows: Iterable[dict[str, Any]], index: dict[str, str]) -> list[tuple[str, int]]:
    counts = Counter(str(row.get("company") or "") for row in rows)
    return [(n, c) for n, c in counts.most_common() if n and company_key(n) not in index]


def icon_urls(page: str, base: str) -> list[str]:
    """Icons a page declares, the large square ones first."""
    found: list[tuple[int, str]] = []
    for tag in re.findall(r"<link\b[^>]+>", page, re.I):
        rel = re.search(r"rel=[\"']?([^\"'>]+)", tag, re.I)
        href = re.search(r"href=[\"']([^\"']+)", tag, re.I)
        if not rel or not href or href[1].startswith("data:") or href[1].endswith(".svg"):
            continue
        kind = rel[1].lower()
        size = re.search(r"sizes=[\"'](\d+)", tag, re.I)
        if "apple-touch" in kind:
            found.append((int(size[1]) if size else 180, urljoin(base, href[1])))
        elif "icon" in kind.split():
            found.append((int(size[1]) if size else 32, urljoin(base, href[1])))
    urls = [url for _, url in sorted(found, key=lambda item: -item[0])]
    return [*urls, urljoin(base, "/apple-touch-icon.png"), urljoin(base, "/favicon.ico")]


def square(image: Any) -> Any:
    """One icon as an opaque tile: its own background when it has one, else white or near-black."""
    from PIL import Image, ImageChops, ImageStat

    image = image.convert("RGBA")
    alpha = image.getchannel("A")
    box = alpha.point(lambda v: 255 if v > 20 else 0).getbbox()
    if box is None:
        raise ValueError("the picture is empty")
    solid = ImageStat.Stat(alpha).mean[0] > 235
    image, alpha = image.crop(box), alpha.crop(box)
    width, height = image.size
    if ImageStat.Stat(alpha).mean[0] > 235 and 0.9 < width / height < 1.11:
        return image.convert("RGB").resize((SIZE, SIZE), Image.Resampling.LANCZOS)
    if solid:
        # A wide picture on a flat background: trim it to the mark itself.
        ground = image.convert("RGB").getpixel((0, 0))
        flat = Image.new("RGB", image.size, ground)
        inner = ImageChops.difference(image.convert("RGB"), flat).convert("L")
        mark = inner.point(lambda v: 255 if v > 26 else 0).getbbox()
        image = image.crop(mark or (0, 0, *image.size))
    else:
        visible = alpha.point(lambda v: 255 if v > 120 else 0)
        ink = ImageStat.Stat(image.convert("L"), visible).mean[0]
        ground = (17, 17, 17) if ink > 205 else (255, 255, 255)
    scale = SIZE * 0.72 / max(image.size)
    image = image.resize(
        (max(1, round(image.width * scale)), max(1, round(image.height * scale))),
        Image.Resampling.LANCZOS,
    )
    tile = Image.new("RGBA", (SIZE, SIZE), (*ground[:3], 255))
    tile.alpha_composite(image, ((SIZE - image.width) // 2, (SIZE - image.height) // 2))
    return tile.convert("RGB")


def fetch_icon(domain: str) -> Any:
    """The largest icon on the company's own site."""
    import httpx
    from PIL import Image

    with httpx.Client(follow_redirects=True, timeout=15) as client:
        page = client.get(f"https://{domain}/")
        page.raise_for_status()
        best = None
        for url in icon_urls(page.text, str(page.url)):
            try:
                image = Image.open(io.BytesIO(client.get(url).content))
                image.load()
            except (httpx.HTTPError, OSError):
                continue
            if best is None or max(image.size) > max(best.size):
                best = image
    if best is None or max(best.size) < MIN_ICON:
        raise SystemExit(f"{domain} has no icon of at least {MIN_ICON}px; give a picture instead")
    return best


def save(name: str, tile: Any, *, index_path: Path = INDEX, pictures: Path = PICTURES) -> Path:
    body = io.BytesIO()
    tile.save(body, "WEBP", lossless=True, method=6)
    digest = hashlib.sha256(body.getvalue()).hexdigest()[:16]
    path = pictures / f"{digest}.webp"
    path.write_bytes(body.getvalue())
    index: dict[str, str] = json.loads(index_path.read_text())
    old = index.get(company_key(name))
    index[company_key(name)] = digest
    index_path.write_text(json.dumps(index, indent=0, sort_keys=True) + "\n")
    if old and old not in index.values():
        (pictures / f"{old}.webp").unlink(missing_ok=True)
    return path


def main() -> None:
    parser = argparse.ArgumentParser(description="Keep the company logo set up to date")
    commands = parser.add_subparsers(dest="command", required=True)
    listing = commands.add_parser("missing")
    listing.add_argument("--site", type=Path, required=True, help="a published site directory")
    adding = commands.add_parser("add")
    adding.add_argument("company")
    adding.add_argument("source", help="the company's website, or a picture file")
    args = parser.parse_args()

    if args.command == "missing":
        manifest = json.loads((args.site / "manifest.json").read_text())
        rows = [
            row
            for chunk in manifest["snapshot"]["chunks"]
            for row in json.loads((args.site / chunk["path"]).read_text())["rows"]
        ]
        for name, count in missing(rows, json.loads(INDEX.read_text())):
            print(f"{count:5}  {name}")
        return

    from PIL import Image

    source = Path(args.source)
    icon = Image.open(source) if source.is_file() else fetch_icon(args.source)
    path = save(args.company, square(icon))
    print(f"saved {path}: open it and check it is really {args.company}")


if __name__ == "__main__":
    main()
