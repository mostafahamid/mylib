"""Offline checks for the artwork audit. Run from the repository root."""
import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from PIL import Image
from tools import audit_posters as audit


def sample(size):
    image = Image.linear_gradient("L").resize(size).convert("RGB")
    buf = io.BytesIO()
    image.save(buf, "JPEG")
    return buf.getvalue()


def row(url):
    return ["Title", 2026, 0, None, None, None, None, url, None, None, None, None, "imdb:tt1234567"]


class ArtworkTest(unittest.TestCase):
    def test_wide_still_decodes_after_resize_and_cache_hit(self):
        image = audit.decode(sample((1200, 400)))
        with tempfile.TemporaryDirectory() as tmp, patch.object(audit, "folder", Path(tmp)):
            source = row("https://example.org/still.jpg")
            with patch.object(audit, "fetch", return_value=image) as remote:
                status, entry = audit.check(source)
                self.assertEqual(status, "mirrored")
                source[7] = audit.prefix + entry[1] + ".webp"
                with patch.dict(audit.saved, {source[12]: entry}):
                    self.assertEqual(audit.check(source), ("cached", entry))
                remote.assert_called_once()

    def test_unusable_images_fail_before_caching(self):
        with self.assertRaises(ValueError):
            audit.decode(sample((40, 60)))
        with self.assertRaises(ValueError):
            audit.decode(sample((2400, 140)))
        with self.assertRaises(OSError):
            audit.decode(b"<html>Missing</html>")
        buf = io.BytesIO()
        Image.new("RGB", (342, 500), "black").save(buf, "WEBP")
        with self.assertRaisesRegex(ValueError, "blank"):
            audit.decode(buf.getvalue())

    def test_replacements_stay_with_the_same_title(self):
        record = row("https://donyayeserial-new1.top/wp-content/uploads/2026/12/test.webp")
        with tempfile.TemporaryDirectory() as tmp, patch.object(audit, "folder", Path(tmp)):
            with patch.object(audit, "fetch", side_effect=[ValueError("404"), audit.decode(sample((342,500)))]):
                state, value = audit.check(record)
                self.assertEqual(state, "repaired")
                self.assertEqual(value[0], record[7])
                self.assertEqual(value[2], "https://images.metahub.space/poster/small/tt1234567/img")

    def test_old_internal_domains_are_never_fetched(self):
        src = "https://www.myf2m.local/wp-content/uploads/2025/03/poster.jpg"
        self.assertFalse(audit.allowed(src))
        alternative = next(audit.alternatives(row(src), src))
        self.assertEqual(alternative, src.replace("www.myf2m.local", "www.f2mland.top"))
        self.assertTrue(audit.allowed(alternative))


if __name__ == "__main__":
    unittest.main()
