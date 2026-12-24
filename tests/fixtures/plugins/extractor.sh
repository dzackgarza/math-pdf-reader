#!/bin/sh
set -eu
mode=$1
pdf=$2
output=$3
case "$mode" in
read-only-output)
	printf '# New extraction\n' >"$output/extraction.md"
	mkdir "$output/artifacts"
	chmod 0555 "$output"
	;;
record)
	printf '%s\n' "$@" >"$output/extraction.md"
	mkdir "$output/artifacts"
	cp "$pdf" "$output/artifacts/source.pdf"
	;;
markdown)
	printf '# Extracted by the markdown mode\n' >"$output/extraction.md"
	;;
source)
	mkdir "$output/artifacts"
	printf 'Native TeX source\n' >"$output/artifacts/source.eprint"
	;;
misnamed)
	printf '# Extracted\n' >"$output/$(basename "$pdf" .pdf).md"
	;;
provider-keys)
	for name in MISTRAL_API_KEY MINERU_API_KEY MINERU_API_TOKEN GEMINI_API_KEY; do
		if printenv "$name" >/dev/null; then state=set; else state=unset; fi
		printf '%s: %s\n' "$name" "$state"
	done >"$output/extraction.md"
	;;
fail)
	printf '# partial\n' >"$output/extraction.md"
	mkdir "$output/artifacts"
	printf 'provider quota exhausted for this token\n' >&2
	exit 3
	;;
fail-on-release)
	release="$(dirname "$(dirname "$pdf")")/extraction-release"
	attempt=0
	while [ ! -e "$release" ] && [ "$attempt" -lt 400 ]; do
		attempt=$((attempt + 1))
		sleep 0.05
	done
	exit 3
	;;
hang)
	sleep 3
	printf '# Extracted after the time limit\n' >"$output/extraction.md"
	: >"$(dirname "$pdf")/hang-survived"
	;;
esac
