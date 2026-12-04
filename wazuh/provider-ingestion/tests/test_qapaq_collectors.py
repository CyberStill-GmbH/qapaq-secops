"""Unit tests for the shared QAPAQ collector runtime (common/qapaq_collector.py, no network)."""

from __future__ import annotations

import importlib.util
import io
import json
import pathlib
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "common"))


def load(name: str, relative: str):
    spec = importlib.util.spec_from_file_location(name, ROOT / relative)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


COMMON = load("qapaq_collector_test", "common/qapaq_collector.py")


class CommonTests(unittest.TestCase):
    def test_commit_batch_is_durable_and_recovers_complete_pending_batch(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            base = pathlib.Path(temp)
            output, state_path = base / "out.jsonl", base / "state.json"
            COMMON.commit_batch(output, state_path, {}, [{"a": 1}], {"cursor": "c1"})
            self.assertEqual(COMMON.read_state(state_path), {"cursor": "c1"})
            # Simulate a crash after append but before the final state commit.
            payload = COMMON.serialize_events([{"a": 2}])
            pending = {"offset": output.stat().st_size, "length": len(payload),
                       "sha256": __import__("hashlib").sha256(payload).hexdigest(), "next": {"cursor": "c2"}}
            COMMON.save_state(state_path, {"cursor": "c1", "pending": pending})
            COMMON.append_bytes(output, payload)
            state, recovered = COMMON.recover_pending(output, state_path, COMMON.read_state(state_path))
            self.assertTrue(recovered)
            self.assertEqual(state, {"cursor": "c2"})
            self.assertEqual(len(output.read_text().splitlines()), 2)

    def test_partial_append_is_truncated_and_cursor_kept(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            base = pathlib.Path(temp)
            output, state_path = base / "out.jsonl", base / "state.json"
            output.write_bytes(b'{"ok":1}\n{"partial')
            pending = {"offset": 9, "length": 30, "sha256": "0" * 64, "next": {"cursor": "new"}}
            COMMON.save_state(state_path, {"cursor": "old", "pending": pending})
            state, recovered = COMMON.recover_pending(output, state_path, COMMON.read_state(state_path))
            self.assertFalse(recovered)
            self.assertEqual(state, {"cursor": "old"})
            self.assertEqual(output.read_bytes(), b'{"ok":1}\n')

    def test_run_collector_preserves_state_and_hides_details_on_error(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            base = pathlib.Path(temp)
            config = base / "config.json"
            config.write_text(json.dumps({"output_file": str(base / "o.jsonl"), "state_file": str(base / "s.json")}))
            COMMON.save_state(base / "s.json", {"cursor": "keep"})

            def boom(_config, _state):
                raise COMMON.ProviderError("provider denied", 403)

            with patch("sys.stderr", new=io.StringIO()) as stderr:
                self.assertEqual(COMMON.run_collector("t", config, boom), 1)
            self.assertIn("HTTP 403", stderr.getvalue())
            self.assertEqual(COMMON.read_state(base / "s.json"), {"cursor": "keep"})
            # Only the heartbeat is written: failed run, permission refused, no provider text.
            lines = (base / "o.jsonl").read_text().splitlines()
            self.assertEqual(len(lines), 1)
            heartbeat = json.loads(lines[0])["qapaq"]["heartbeat"]
            self.assertEqual((heartbeat["outcome"], heartbeat["auth"], heartbeat["error_code"]),
                             ("failed", "denied", "auth_denied"))
            self.assertNotIn("provider denied", lines[0])

    def test_read_secret_rejects_multiline(self) -> None:
        with tempfile.TemporaryDirectory() as temp:
            path = pathlib.Path(temp) / "secret"
            path.write_text("a\nb")
            if hasattr(__import__("os"), "chmod"):
                path.chmod(0o600)
            with self.assertRaises(COMMON.ProviderError):
                COMMON.read_secret(path)


if __name__ == "__main__":
    unittest.main()
