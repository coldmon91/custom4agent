"""Exercise Codex catalog decoding independently of the host locale."""

import json
import subprocess
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from model_sources import codex  # noqa: E402
from model_sources.common import ModelSourceError  # noqa: E402


class CodexModelEncodingTest(unittest.TestCase):
    def list_models_with_output(self, output: bytes) -> list[dict]:
        run = subprocess.run

        def run_fake_codex(argv, **kwargs):
            self.assertEqual(argv, ["codex", "debug", "models"])
            if kwargs.get("text") and kwargs.get("encoding") is None:
                kwargs["encoding"] = "cp949"
            command = [sys.executable, "-c", f"import sys; sys.stdout.buffer.write({output!r})"]
            return run(command, **kwargs)

        options = SimpleNamespace(from_file=None, timeout=5, include_deprecated=False)
        with patch("model_sources.common.subprocess.run", side_effect=run_fake_codex):
            return codex.list_models(options)

    def test_utf8_catalog_with_cp949_python_default(self):
        description = "추론 모델 — GPT"
        catalog = {"models": [{"slug": "gpt-test", "visibility": "list", "description": description}]}
        rows = self.list_models_with_output(json.dumps(catalog, ensure_ascii=False).encode("utf-8"))
        self.assertEqual(rows[0]["description"], description)

    def test_invalid_utf8_is_reported_as_a_model_source_error(self):
        with self.assertRaisesRegex(ModelSourceError, "codex debug models.*utf-8"):
            self.list_models_with_output(b"\xff")
