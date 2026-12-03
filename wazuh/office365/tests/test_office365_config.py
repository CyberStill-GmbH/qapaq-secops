"""Pruebas sin Wazuh: valores de la plantilla office365 y siembra del estado para el backfill."""

from __future__ import annotations

import os
import pathlib
import re
import sys
import tempfile
import unittest

HERE = pathlib.Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT))

import office365_state as state  # noqa: E402

TEMPLATE = (ROOT / "ossec-office365.xml.tmpl").read_text(encoding="utf-8")
TENANT = "00000000-0000-4000-8000-000000000001"
NOW = 1_800_000_000


def value(tag: str) -> str:
    match = re.search(rf"<{tag}>([^<]*)</{tag}>", TEMPLATE)
    assert match, tag
    return match.group(1)


class TemplateTest(unittest.TestCase):
    def test_backfills_history(self) -> None:
        self.assertEqual(value("only_future_events"), "no")

    def test_curl_max_size_fits_backfill_pages(self) -> None:
        self.assertEqual(value("curl_max_size"), "10M")

    def test_interval_unchanged(self) -> None:
        self.assertEqual(value("interval"), "5m")

    def test_xml_comments_do_not_break_parser(self) -> None:
        for comment in re.findall(r"<!--(.*?)-->", TEMPLATE, re.S):
            self.assertNotIn("--", comment.strip("- "))
            self.assertNotIn("<", comment)

    def test_secret_never_inline(self) -> None:
        self.assertNotIn("<client_secret>", TEMPLATE)
        self.assertIn("<client_secret_path>", TEMPLATE)


class StateSeedTest(unittest.TestCase):
    def test_writes_little_endian_time_t_per_subscription(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            since = NOW - 6 * 86400
            written = state.seed(tmp, TENANT.upper(), since, ["Audit.Exchange", "Audit.General"], now=NOW)
            self.assertEqual(written, [f"office365-{TENANT}-Audit.Exchange", f"office365-{TENANT}-Audit.General"])
            for name in written:
                raw = pathlib.Path(tmp, name).read_bytes()
                self.assertEqual(len(raw), 8)
                self.assertEqual(state.decode(raw), since)

    def test_rewrites_existing_state_of_same_tenant_only(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            own = pathlib.Path(tmp, f"office365-{TENANT}-DLP.All")
            other = pathlib.Path(tmp, "office365-11111111-1111-4111-8111-111111111111-Audit.General")
            own.write_bytes(state.encode(NOW))
            other.write_bytes(state.encode(NOW))
            state.seed(tmp, TENANT, NOW - 3600, ["Audit.General"], now=NOW)
            self.assertEqual(state.decode(own.read_bytes()), NOW - 3600)
            self.assertEqual(state.decode(other.read_bytes()), NOW)
            self.assertFalse([n for n in os.listdir(tmp) if n.endswith(".qapaq-tmp")])

    def test_rejects_more_than_seven_days(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ValueError):
                state.seed(tmp, TENANT, NOW - 7 * 86400 - 1, ["Audit.General"], now=NOW)
            with self.assertRaises(ValueError):
                state.seed(tmp, TENANT, NOW + 1, ["Audit.General"], now=NOW)

    def test_rejects_bad_inputs(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(ValueError):
                state.seed(tmp, "no-guid", NOW - 60, ["Audit.General"], now=NOW)
            with self.assertRaises(ValueError):
                state.seed(tmp, TENANT, NOW - 60, ["../etc/passwd"], now=NOW)


if __name__ == "__main__":
    unittest.main()
