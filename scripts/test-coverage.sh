#!/usr/bin/env bash
# The bun suite with coverage in coverage/lcov.info. With QC_TEST_SHARD=INDEX/COUNT it runs one shard:
# the shard's cases of tests/library-e2e.test.ts (tests/shard.ts) and every COUNT-th other file.
set -euo pipefail

files=()
if [[ -n "${QC_TEST_SHARD:-}" ]]; then
    index=${QC_TEST_SHARD%/*}
    count=${QC_TEST_SHARD#*/}
    files=(./tests/library-e2e.test.ts)
    position=0
    for file in ./tests/*.test.ts; do
        if [[ "$file" == ./tests/library-e2e.test.ts ]]; then continue; fi
        if (( position % count == index - 1 )); then files+=("$file"); fi
        position=$((position + 1))
    done
fi
exec bun test --timeout 15000 --coverage --coverage-reporter=lcov --coverage-dir=coverage "${files[@]}"
