"""The company logo set: well formed, published with the feed, and easy to add to."""

from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime
from typing import TYPE_CHECKING

from PIL import Image

from poller.canonical import CanonicalStore
from poller.publish import publish_site, verify_site
from poller.tools.logos import INDEX, PICTURES, ROOT, company_key, icon_urls, missing, save, square

if TYPE_CHECKING:
    from pathlib import Path


def test_every_logo_exists_and_matches_its_name() -> None:
    index = json.loads(INDEX.read_text())
    assert len(index) > 1500
    assert all(key == company_key(key) for key in index)
    files = {path.stem: path for path in PICTURES.glob("*.webp")}
    assert set(index.values()) == set(files)
    for name, path in files.items():
        body = path.read_bytes()
        assert hashlib.sha256(body).hexdigest().startswith(name)
        assert len(body) < 40_000  # the app refuses anything larger


def test_the_feed_carries_the_logos(tmp_path: Path) -> None:
    now = datetime(2026, 12, 23, tzinfo=UTC)
    with CanonicalStore(tmp_path / "s.db") as store:
        publish_site({}, store, tmp_path / "with", now=now, logo_root=ROOT)
        publish_site({}, store, tmp_path / "without", now=now, logo_root=tmp_path)
    manifest = json.loads((tmp_path / "with/manifest.json").read_text())
    published = json.loads((tmp_path / "with" / manifest["logos"]["path"]).read_text())
    assert published == json.loads(INDEX.read_text())
    verify_site(tmp_path / "with")
    assert "logos" not in json.loads((tmp_path / "without/manifest.json").read_text())


def test_adding_a_logo_replaces_the_old_file(tmp_path: Path) -> None:
    index = tmp_path / "index.json"
    index.write_text("{}")
    red, blue = (square(Image.new("RGB", (64, 64), colour)) for colour in ("red", "blue"))
    first = save("Acme, Inc.", red, index_path=index, pictures=tmp_path)
    second = save("ACME Inc", blue, index_path=index, pictures=tmp_path)
    assert json.loads(index.read_text()) == {"acme inc": second.stem}
    assert second.exists() and not first.exists()


def test_transparent_marks_get_a_background_they_show_up_on() -> None:
    cases = (((255, 255, 255, 255), (17, 17, 17)), ((20, 20, 80, 255), (255, 255, 255)))
    for ink, ground in cases:
        mark = Image.new("RGBA", (100, 100))
        mark.paste(ink, (20, 40, 80, 60))
        assert square(mark).getpixel((2, 2)) == ground


def test_page_icons_and_missing_companies() -> None:
    page = (
        '<link rel="icon" href="/s.png" sizes="16x16"><link rel="apple-touch-icon" href="/a.png">'
        '<link rel="stylesheet" href="/x.css">'
    )
    assert icon_urls(page, "https://a.com/x")[:2] == ["https://a.com/a.png", "https://a.com/s.png"]
    rows = [{"company": "A"}, {"company": "B"}, {"company": "B"}, {"company": "C Inc."}]
    assert missing(rows, {"c inc": "0"}) == [("B", 2), ("A", 1)]
