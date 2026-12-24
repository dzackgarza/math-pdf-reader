#!/usr/bin/env bash
# The bun suite with coverage in coverage/lcov.info. With QC_TEST_SHARD=INDEX/COUNT it runs one shard:
# the shard's cases of tests/library-e2e.test.ts (tests/shard.ts) and its share of the other files,
# which go largest first to the shard that has the fewest bytes, because a larger file takes longer.
set -euo pipefail

files=()
if [[ -n "${QC_TEST_SHARD:-}" ]]; then
    index=${QC_TEST_SHARD%/*}
    count=${QC_TEST_SHARD#*/}
    files=(./tests/library-e2e.test.ts)
    bytes=()
    for ((shard = 0; shard < count; shard++)); do bytes[shard]=0; done
    sizes=$(wc -c ./tests/*.test.ts | grep -v ' total$' | sort -k1,1nr -k2)
    while read -r size file; do
        if [[ "$file" == ./tests/library-e2e.test.ts ]]; then continue; fi
        least=0
        for ((shard = 1; shard < count; shard++)); do
            if ((bytes[shard] < bytes[least])); then least=$shard; fi
        done
        bytes[least]=$((bytes[least] + size))
        if ((least == index - 1)); then files+=("$file"); fi
    done <<<"$sizes"
fi
exec bun test --timeout 15000 --coverage --coverage-reporter=lcov --coverage-dir=coverage "${files[@]}"
