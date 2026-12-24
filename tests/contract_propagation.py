"""A temporary schema edit reaches both generated consumers, a stale model file is seen, and the wheel
runs without the generator. `just test-ci` runs this file by name after the preparation."""

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
WIRE = Path("src/pdfbucket/wire.py")
STORE = Path("src/contract/store.ts")
STORED = ROOT / "tests/fixtures/stored-by-cli"
SERVER_BUILD = (
    "cargo",
    "build",
    "--locked",
    "--package",
    "pdf-bucket",
    "--bin",
    "pdf-bucket",
    "--features",
    "arxiv-fixtures",
    "--message-format=json",
)


def run(*command: str | Path, cwd: Path = ROOT, **environment: str) -> str:
    return subprocess.run(command, cwd=cwd, env={**os.environ, **environment}, check=True, capture_output=True, text=True).stdout


def checkout_copy(directory: Path) -> Path:
    for name in ("src/contract", "scripts"):
        shutil.copytree(ROOT / name, directory / name)
    for name in ("package.json", "pyproject.toml", "pdf-bucket.config.json"):
        shutil.copy(ROOT / name, directory / name)
    (directory / "server").mkdir()
    (directory / "src/pdfbucket").mkdir()
    for name in ("__init__.py", "scalars.py"):
        source = ROOT / "src/pdfbucket" / name
        if source.exists():
            shutil.copy(source, directory / "src/pdfbucket" / name)
    for name in ("node_modules", ".venv"):
        (directory / name).symlink_to(ROOT / name)
    return directory


def edit_schema(checkout: Path) -> None:
    store = (checkout / STORE).read_text()
    edited = store.replace(
        "  pages: z.int().min(1),\n",
        '  pages: z.int().min(1),\n  reading_level: z.enum(["survey", "research"]),\n',
    ).replace('"invalid_metadata"]', '"invalid_metadata", "password_required"]')
    assert edited.count("reading_level") == edited.count("password_required") == 1
    (checkout / STORE).write_text(edited)


def rust_types(checkout: Path, output: Path) -> str:
    artifacts = [json.loads(line) for line in run(*SERVER_BUILD, CARGO_TARGET_DIR=str(ROOT / "target")).splitlines()]
    [build_script] = [
        artifact["filenames"][0]
        for artifact in artifacts
        if artifact["reason"] == "compiler-artifact"
        and artifact["target"]["kind"] == ["custom-build"]
        and Path(artifact["manifest_path"]) == ROOT / "server/Cargo.toml"
    ]
    output.mkdir()
    run(build_script, cwd=checkout / "server", CARGO_MANIFEST_DIR=str(checkout / "server"), OUT_DIR=str(output))
    return (output / "contract.rs").read_text()


def test_a_schema_field_and_an_enum_value_reach_the_generated_python_and_rust_types(tmp_path: Path) -> None:
    checkout = checkout_copy(tmp_path / "checkout")
    run(checkout / "scripts/generate-wire.sh")
    assert (checkout / WIRE).read_text() == (ROOT / WIRE).read_text()
    before = rust_types(checkout, tmp_path / "before")
    assert "reading_level" not in before and "PasswordRequired" not in before

    edit_schema(checkout)
    run(checkout / "scripts/generate-wire.sh")
    after = rust_types(checkout, tmp_path / "after")

    assert "pub reading_level:" in after and "PasswordRequired" in after
    reader = """
from pdfbucket.wire import PdfRecord, StoreFailure
print(StoreFailure(kind="password_required", message="locked").kind, PdfRecord.model_fields["reading_level"].is_required())
"""
    printed = run(sys.executable, "-c", reader, PYTHONPATH=str(checkout / "src"))
    assert printed.split() == ["password_required", "True"]


@pytest.mark.parametrize("path", (STORE, WIRE), ids=("schema", "models"))
def test_an_edit_makes_the_prepared_models_stale(path: Path) -> None:
    check = [sys.executable, ROOT / "scripts/test-runtime.py", "check", "python"]
    subprocess.run(check, cwd=ROOT, check=True, capture_output=True)
    original = (ROOT / path).read_bytes()
    try:
        (ROOT / path).write_bytes(original + b"\n")
        stale = subprocess.run(check, cwd=ROOT, capture_output=True, text=True, check=False)
    finally:
        (ROOT / path).write_bytes(original)

    assert stale.returncode == 1 and "missing or stale" in stale.stderr
    subprocess.run(check, cwd=ROOT, check=True, capture_output=True)


def test_the_wheel_reads_a_stored_pdf_without_bun_or_the_generator(tmp_path: Path) -> None:
    run("uv", "build", "--wheel", "--out-dir", tmp_path)
    [wheel] = tmp_path.glob("pdfbucket-*.whl")
    requirements = tmp_path / "requirements.txt"
    run("uv", "export", "--locked", "--no-dev", "--no-emit-project", "--format", "requirements-txt", "--output-file", requirements)
    venv = tmp_path / "venv"
    run("uv", "venv", "--python", "3.14", venv)
    run("uv", "pip", "install", "--python", venv / "bin/python", "--requirement", requirements, wheel)

    listed = subprocess.run(
        [venv / "bin/pdfbucket", "read", "--", STORED / "canonical.pdf"],
        cwd=tmp_path,
        env={"PATH": str(tmp_path / "empty")},
        check=True,
        capture_output=True,
    )
    generator = subprocess.run([venv / "bin/python", "-c", "import datamodel_code_generator"], capture_output=True, text=True, check=False)

    [expected, *_] = json.loads((STORED / "records.json").read_text())
    assert json.loads(listed.stdout) == [expected]
    assert "ModuleNotFoundError" in generator.stderr
