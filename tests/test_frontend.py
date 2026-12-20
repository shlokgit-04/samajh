"""Run the browser-script regression suite with Node's built-in test runner."""
import shutil
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parent.parent


def test_frontend_js_regressions():
    node = shutil.which("node")
    if not node:
        pytest.skip("Node.js is not available to run frontend script tests")
    result = subprocess.run(
        [node, "--test", str(ROOT / "tests" / "frontend.test.mjs")],
        cwd=ROOT,
        capture_output=True,
        text=True,
        timeout=120,
    )
    assert result.returncode == 0, result.stdout + "\n" + result.stderr
