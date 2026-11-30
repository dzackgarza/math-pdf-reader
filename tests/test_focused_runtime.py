import os
import shutil
import subprocess
from pathlib import Path


def test_extension_predicate_runs_without_python_or_rust_tools(tmp_path: Path) -> None:
    bun = shutil.which("bun")
    assert bun is not None
    run = subprocess.run(
        [bun, "test", "--no-orphans", "./tests/interception.test.ts"],
        cwd=Path(__file__).resolve().parents[1],
        env={**os.environ, "PATH": str(tmp_path), "TMPDIR": str(tmp_path)},
        capture_output=True,
        text=True,
        timeout=10,
    )
    assert run.returncode == 0, run.stdout + run.stderr
    assert list(tmp_path.iterdir()) == []
