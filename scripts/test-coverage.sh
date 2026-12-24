#!/usr/bin/env bash
set -euo pipefail

exec bun test --timeout 15000 --coverage --coverage-reporter=lcov --coverage-dir=coverage ${QC_TEST_SHARD:+--shard="$QC_TEST_SHARD"}
