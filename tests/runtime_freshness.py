import json
import os
import subprocess
import sys
from pathlib import Path

import pytest


@pytest.mark.parametrize("target", ("server", "desktop"))
def test_embedded_configuration_invalidates_prepared_runtime(target: str) -> None:
    root = Path(__file__).resolve().parents[1]
    command = [sys.executable, str(root / "scripts/test-runtime.py"), "check", target]
    subprocess.run(command, cwd=root, check=True, capture_output=True, timeout=15)
    config = root / "pdf-bucket.config.json"
    original = config.read_bytes()
    changed = json.loads(original)
    changed["server"]["port"] += 1
    try:
        config.write_text(json.dumps(changed, indent=2) + "\n")
        stale = subprocess.run(
            command, cwd=root, capture_output=True, text=True, timeout=15
        )
    finally:
        config.write_bytes(original)
    assert stale.returncode == 1, stale.stdout + stale.stderr
    subprocess.run(command, cwd=root, check=True, capture_output=True, timeout=15)

    if target == "desktop":
        stale = subprocess.run(
            command,
            cwd=root,
            env={**os.environ, "PATH": "/usr/bin:" + os.environ["PATH"]},
            capture_output=True,
            text=True,
            timeout=15,
        )
        assert stale.returncode == 1, stale.stdout + stale.stderr
        subprocess.run(command, cwd=root, check=True, capture_output=True, timeout=15)
