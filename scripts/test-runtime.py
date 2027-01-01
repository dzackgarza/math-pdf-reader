import argparse
import fcntl
import hashlib
import os
import subprocess
from dataclasses import dataclass, field
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
STAMPS = ROOT / "target/test-runtime"


@dataclass(frozen=True)
class Target:
    sources: tuple[str, ...]
    outputs: tuple[str, ...]
    command: tuple[str, ...]
    directory: str = "."
    dependencies: tuple[str, ...] = ()
    environment: tuple[str, ...] = field(default=(), repr=False)


RUST_SOURCES = (
    "server",
    "src/contract",
    "scripts/contract-export.ts",
    "scripts/contract-schema.ts",
    "pdf-bucket.config.json",
    "Cargo.toml",
    "Cargo.lock",
    "package.json",
    "bun.lock",
)
TARGETS = {
    "environment": Target(
        ("pyproject.toml", "uv.lock"),
        (".venv/bin/python", ".venv/bin/pdfbucket", ".venv/bin/datamodel-codegen"),
        ("uv", "sync", "--locked"),
    ),
    "python": Target(
        (
            "src/contract",
            "scripts/contract-export.ts",
            "scripts/python-wire-schema.ts",
            "scripts/generate-wire.sh",
            "pyproject.toml",
            "uv.lock",
            "package.json",
            "bun.lock",
        ),
        ("src/pdfbucket/wire.py",),
        ("scripts/generate-wire.sh",),
        dependencies=("environment",),
    ),
    "server": Target(
        RUST_SOURCES,
        ("target/debug/pdf-bucket",),
        (
            "cargo",
            "build",
            "--locked",
            "--package",
            "pdf-bucket",
            "--bin",
            "pdf-bucket",
            "--features",
            "arxiv-fixtures",
        ),
        dependencies=("python",),
    ),
    "web": Target(
        (
            "src/web",
            "src/contract",
            "package.json",
            "bun.lock",
            "tsconfig.json",
            "tsconfig.base.json",
        ),
        ("dist/web",),
        ("env", "NODE_ENV=production", "bun", "run", "build"),
    ),
    "desktop": Target(
        (*RUST_SOURCES, "desktop"),
        ("target/scenarios/pdf-bucket-desktop",),
        (
            "bunx",
            "@tauri-apps/cli",
            "build",
            "--no-bundle",
            "--",
            "--profile",
            "scenarios",
        ),
        directory="desktop",
        dependencies=("python", "web"),
        environment=("PATH",),
    ),
}


def digest(paths: list[Path]) -> str:
    result = hashlib.sha256(str(ROOT).encode())
    for path in sorted(set(paths)):
        result.update(str(path.relative_to(ROOT)).encode() + b"\0")
        if not path.exists():
            result.update(b"missing\0")
            continue
        with path.open("rb") as stream:
            for block in iter(lambda: stream.read(1024 * 1024), b""):
                result.update(block)
    return result.hexdigest()


def sources(target: Target) -> str:
    listed = (
        subprocess.run(
            [
                "git",
                "ls-files",
                "-co",
                "--exclude-standard",
                "-z",
                "--",
                *target.sources,
            ],
            cwd=ROOT,
            check=True,
            capture_output=True,
        )
        .stdout.decode()
        .split("\0")
    )
    paths = [ROOT / name for name in listed if name and not name.endswith(".md")]
    inputs = digest(paths) + repr(target)
    for name in target.environment:
        inputs += repr((name, os.environ[name]))
    return hashlib.sha256(inputs.encode()).hexdigest()


def snapshot(target: Target) -> str | None:
    outputs = [ROOT / name for name in target.outputs]
    if not all(path.exists() for path in outputs):
        return None
    files = [
        file
        for path in outputs
        for file in (path.rglob("*") if path.is_dir() else [path])
        if file.is_file()
    ]
    if not files:
        return None
    return sources(target) + "\n" + digest(files) + "\n"


def current(name: str) -> bool:
    stamp = STAMPS / name
    return stamp.is_file() and stamp.read_text() == snapshot(TARGETS[name])


def visit(name: str, prepare: bool, requested: str) -> None:
    target = TARGETS[name]
    for dependency in target.dependencies:
        visit(dependency, prepare, requested)
    if current(name):
        if prepare:
            print(f"{name}: current", flush=True)
        return
    if not prepare:
        if requested in {"server", "web"}:
            raise SystemExit(
                f"{name} test runtime is missing or stale; commit the build inputs "
                f"to prepare the {requested} runtime, then run the focused test"
            )
        raise SystemExit(
            f"{name} test runtime is missing or stale; run `just test-prepare {requested}`"
        )
    before = sources(target)
    stamp = STAMPS / name
    stamp.unlink(missing_ok=True)
    print(f"{name}: {' '.join(target.command)}", flush=True)
    subprocess.run(
        target.command,
        cwd=ROOT / target.directory,
        check=True,
        env={
            **os.environ,
            "CARGO_TARGET_DIR": str(ROOT / "target"),
            "UV_PROJECT_ENVIRONMENT": str(ROOT / ".venv"),
        },
    )
    if name in {"server", "desktop"}:
        subprocess.run(["just", "-f", str(Path.home() / "ai-review-ci/justfiles/rust.just"), "-d", ".", "_rust-sweep"], cwd=ROOT, check=True)
    prepared = snapshot(target)
    if prepared is None or not prepared.startswith(before + "\n"):
        raise SystemExit(
            f"{name} inputs changed or outputs are incomplete; rerun `just test-prepare {requested}`"
        )
    stamp.write_text(prepared)


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Prepare or verify checkout test assets without installing the desktop app."
    )
    parser.add_argument("operation", choices=("prepare", "check"))
    parser.add_argument("target", choices=TARGETS)
    args = parser.parse_args()
    if args.operation == "prepare":
        STAMPS.mkdir(parents=True, exist_ok=True)
        with (STAMPS / ".lock").open("w") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            visit(args.target, True, args.target)
    else:
        visit(args.target, False, args.target)


if __name__ == "__main__":
    main()
