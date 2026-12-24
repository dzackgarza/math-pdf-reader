#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
bun scripts/python-wire-schema.ts | .venv/bin/datamodel-codegen --output src/pdfbucket/wire.py
