ai_review_ci_schema_version := "1"
ai_review_ci_profile := "bun-python"
ai_review_ci_ref := "main"
ai_review_ci_release_channel := "main"
ai_review_ci_workflow_template_version := "1"
ai_review_ci_local_delegation := "global-justfile"
ai_review_ci_default_branch := "main"

[doc("List available recipes.")]
[private]
default:
    @just --list

[doc("Run one test file or one literal test name, with complete logs and a 60-second process budget. Prepare compiled runtime inputs separately.")]
test-file file test_name="":
    #!/usr/bin/env bash
    set -euo pipefail
    file=$(realpath --relative-to . -- {{quote(file)}})
    name={{quote(test_name)}}
    runner=bun
    if [[ "$file" == *.py ]]; then
        python3 scripts/test-runtime.py check python
        runner=pytest
    fi
    args=(--runner "$runner" --file "$file")
    if [[ -n "$name" ]]; then args+=(--case "$name"); fi
    command=(ai-test-focus "${args[@]}")
    if [[ "$file" == tests/connector_workflow.py ]]; then
        exec unshare -rn sh -c 'ip link set lo up && exec xvfb-run -a dbus-run-session -- "$@"' sh "${command[@]}"
    fi
    if [[ "$file" == tests/desktop_workflow.py ]]; then
        exec unshare -rn sh -c 'ip link set lo up && exec dbus-run-session -- "$@"' sh "${command[@]}"
    fi
    exec "${command[@]}"

[doc("Prepare Python, server, web or desktop test assets once; reuse outputs until their own inputs change. Never installs or restarts the user's app.")]
[private]
test-prepare target="server":
    #!/usr/bin/env bash
    set -euo pipefail
    target={{quote(target)}}
    if [[ "$target" == web ]]; then python3 scripts/test-runtime.py prepare server; fi
    python3 scripts/test-runtime.py prepare "$target"

[doc("Prepare the Python, server and web assets that focused tests read. The workflow gates run it through prepare_focused.")]
[private]
_prepare-test:
    @just test-prepare web

[doc("Build the web bundle and desktop binary into dist/ and target/. The private `_provision-extensions` recipe builds the browser extensions.")]
[private]
build:
    @bun run build
    @cd desktop && NO_STRIP=true bunx @tauri-apps/cli build
    @just -f ~/ai-review-ci/justfiles/rust.just -d . _rust-sweep

[doc("Build the web bundle and the release app; install the app with its launcher, login autostart entry (pdf-bucket-desktop.desktop) and icons, and start it. The app is the bucket server and runs against its own copy of the runtime files ($XDG_DATA_HOME/pdf-bucket-app), so later changes to the checkout reach it only through the next provision.")]
[private]
provision:
    @scripts/provision.sh

[doc("What scripts/launch runs when the source changed since the last provision: the same build and install, with no start of the app, which the launch itself starts.")]
[private]
provision-for-launch:
    @scripts/provision.sh --for-launch

[private]
_provision-extensions:
    @scripts/provision-extensions.sh

[doc("Write the index export ($XDG_DATA_HOME/pdf-bucket-export/index.json): every stored item's provenance, filing and extraction record, and the collections, saved searches and reading sessions. Refuses to drop an item whose PDF is missing and that was not deleted, sent or forgotten.")]
[private]
export-index:
    @uv sync --locked --quiet
    @cargo run --quiet --package pdf-bucket --bin pdf-bucket -- export-index

[doc("Restore the filing (collections, tags, notes, saved searches) and the reading sessions from an index export into a data root whose filing holds nothing yet.")]
[private]
import-index file="":
    @cargo run --quiet --package pdf-bucket --bin pdf-bucket -- import-index {{file}}

[doc("Forget an item the index export lists whose PDF is gone for good: drop its filing and write the export without it.")]
[private]
forget key file="":
    @cargo run --quiet --package pdf-bucket --bin pdf-bucket -- forget {{key}} {{file}}

[doc("Re-download every PDF the index export lists and the data root lacks, into the same key; prints each item's outcome and fails when a URL is dead or now serves different bytes.")]
[private]
rebuild-cache:
    @uv sync --locked --quiet
    @cargo run --quiet --package pdf-bucket --bin pdf-bucket -- rebuild-cache

[doc("Build the web bundle the server serves: the library at / and the reader of /read/<key>.")]
[private]
build-web:
    @bunx vite build --config src/web/vite.config.ts

[doc("Merge the Firefox enterprise policy through which Firefox installs and updates the capture add-on from the bucket (scripts/firefox-policy.sh) into /etc/firefox/policies/policies.json, keeping the policies already there. Needs sudo, once; Firefox reads it at its next start. The private `_provision-extensions` recipe refuses to run without it.")]
[script("bash")]
[private]
firefox-policy:
    set -euo pipefail
    file=/etc/firefox/policies/policies.json
    have=$(if [[ -f "$file" ]]; then cat "$file"; else echo '{}'; fi)
    sudo install -d -m 755 "$(dirname "$file")"
    jq -n --argjson have "$have" --argjson ours "$(scripts/firefox-policy.sh)" '$have * $ours' \
        | sudo tee "$file" > /dev/null

[doc("Drive one named capture scenario against the fixture site; prepare the server once with test-prepare.")]
test-capture test_name:
    @just test-file "$(grep -lF -- {{quote(test_name)}} tests/capture-*.test.ts)" {{quote(test_name)}}

[doc("Run the mutating Zotero integration suite against the real local Zotero write API.")]
[private]
test-zotero-live:
    @bun run test:zotero-live

[doc("Verify the configured assistant can inspect a PDF and read newly added Markdown with its shell, in a private app and assistant server; the configured provider must be reachable.")]
[private]
test-assistant-live:
    @timeout 240 bun run test:assistant-live

[doc("Open the desktop app from source (`tauri dev`); it serves the configured bucket itself.")]
[private]
run: build-web
    @cd desktop && bunx @tauri-apps/cli dev

[doc("Drive one named desktop scenario through the desktop build of the `scenarios` Cargo profile in a private network namespace. It prepares that build first and reuses it while its inputs are unchanged.")]
test-desktop test_name:
    @just test-prepare desktop
    @just test-file tests/desktop_workflow.py {{quote(test_name)}}

[doc("Model-check one configuration of the reader-tab machine (specs/008-reader-workspace-architecture/ReaderTabs.tla) with TLC, with a 60-second bound. expected is TLC's exit code: 0 passes, 12 an invariant fails, 13 a property fails.")]
check-reader-tabs config expected="0":
    @just _check-machine specs/008-reader-workspace-architecture ReaderTabs {{quote(config)}} {{quote(expected)}}

[doc("Model-check one configuration of the Zotero send machine (specs/006-zotero-transfer/ZoteroSend.tla) as check-reader-tabs does.")]
check-zotero-send config expected="0":
    @just _check-machine specs/006-zotero-transfer ZoteroSend {{quote(config)}} {{quote(expected)}}

[doc("Run TLC on one configuration of a module and compare its exit code.")]
[private]
_check-machine directory module config expected:
    #!/usr/bin/env bash
    set -euo pipefail
    jar="$HOME/.cache/tla2tools/tla2tools-1.7.4.jar"
    if [[ ! -f "$jar" ]]; then
        mkdir -p "$(dirname "$jar")"
        curl -sSfL -o "$jar" https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar
    fi
    echo "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88  $jar" | sha256sum -c --quiet
    cd {{quote(directory)}}
    meta=$(mktemp -d)
    trap 'trash "$meta"' EXIT
    code=0
    timeout 60 java -Xmx1g -XX:+UseParallelGC -cp "$jar" tlc2.TLC -workers 2 -fp 0 -seed 0 -metadir "$meta/states" \
        -config {{quote(config)}}.cfg {{quote(module)}}.tla > "$meta/log" 2>&1 || code=$?
    if [[ "$code" != {{quote(expected)}} ]]; then cat "$meta/log"; fi
    echo {{quote(config)}}": exit $code, expected "{{quote(expected)}}
    [[ "$code" == {{quote(expected)}} ]]

[doc("Model-check one configuration of the paper removal, replacement and extraction with their recovery (specs/010-transactional-store/Publication.tla) as check-reader-tabs does.")]
machine config="Publication" expected="0":
    @just _check-machine specs/010-transactional-store Publication {{quote(config)}} {{quote(expected)}}

[doc("Fail when code under src, server, desktop, plugins or scripts names a prior repo (mathread, zotero-gui, zotero-library, zotero-library-tools).")]
[private]
check-prior-repo-names:
    @! grep -rnIE 'mathread|zotero-gui|zotero_gui|zotero-library|zotero_library' src server desktop plugins scripts --exclude-dir=node_modules --exclude-dir=target --exclude-dir=.venv || { echo 'code names a prior repo; AGENTS.md Reuse policy allows those names only in commit messages' >&2; exit 1; }

[doc("Check staged-file syntax and prepare changed server and web assets.")]
[private]
test-commit:
    @just -f ~/ai-review-ci/justfiles/bun-python.just -d . test-commit
    @just test-prepare web
    @git diff --exit-code -- src/pdfbucket/wire.py

[doc("Prepare the server and web test assets, then check changed-file syntax, the few tests that can refute the change and the TypeScript types before pushing; CI owns the complete suites and the desktop scenarios.")]
[private]
test-push:
    @just test-prepare web
    @just -f ~/ai-review-ci/justfiles/bun-python.just -d . test-push
    @bun run typecheck

[doc("Run CI acceptance QC through the central bun-python and Rust implementations, and the desktop workflow through the desktop app. CI runs it on every push to main, one QC_PART per parallel job (qc-push.yml); without QC_PART every part runs here in turn.")]
[private]
test-ci:
    #!/usr/bin/env bash
    set -euo pipefail
    part=${QC_PART:-all}
    case "$part" in
        all | checks | tests-*-of-*)
            if [[ "$part" != tests-* ]]; then just _ci-checks; fi
            if [[ "$part" != checks ]]; then just test-prepare web; fi
            just -f ~/ai-review-ci/justfiles/bun-python.just -d . test-ci
            if [[ "$part" != tests-* ]]; then just _ci-server; fi
            if [[ "$part" == all ]]; then just desktop-rust-checks _ci-desktop; fi
            ;;
        rust)
            just desktop-rust-checks
            just _ci-desktop
            ;;
        *)
            echo "unknown QC_PART: $part" >&2
            exit 2
            ;;
    esac

[doc("The generated Python models, the prior-name rule and the TLA+ machines.")]
[private]
_ci-checks:
    @python3 scripts/test-runtime.py prepare python
    @git diff --exit-code -- src/pdfbucket/wire.py
    @just check-prior-repo-names
    @just machine
    @just check-reader-tabs ReaderTabs
    @just check-reader-tabs RepeatedOpenings
    @just check-reader-tabs OpeningsEnd
    @just check-reader-tabs StaleFailure 13
    @just check-reader-tabs OpensWhileClosing 12
    @just check-reader-tabs AppendsOnWake 12
    @just check-zotero-send ZoteroSend
    @just check-zotero-send ForgetsReplacement 12
    @just check-zotero-send ForgetsHighlights 13

[doc("The contract that the server and the generated models share, and the cases that drive the development server through Zotero and the configured assistant. The case with the configured provider has three answers of a remote model; a push leaves it to the weekly run, because server-ai-chat and server-ai-turn drive the same assistant with a local model.")]
[private]
_ci-server:
    @just test-prepare web
    @just test-file tests/contract_propagation.py
    @just test-file tests/runtime_freshness.py 'test_embedded_configuration_invalidates_prepared_runtime[server]'
    @just test-file tests/connector_workflow.py test_connector_saves_bucket_title_and_pdf
    @just test-file tests/connector_workflow.py test_inspector_sends_pdf_to_selected_zotero_collection
    @if [ "${GITHUB_EVENT_NAME:-}" = push ]; then echo "Not run here, the weekly run has it: test-assistant-live"; else just test-assistant-live; fi

[doc("The desktop workflow through the app of the `scenarios` profile of Cargo.toml: the release build without link-time optimization, which takes four minutes of the build and changes no behaviour that the workflow asserts.")]
[private]
_ci-desktop:
    @just test-prepare desktop
    @just test-file tests/runtime_freshness.py 'test_embedded_configuration_invalidates_prepared_runtime[desktop]'
    @unshare -rn sh -c 'ip link set lo up && exec dbus-run-session -- "$@"' sh .venv/bin/python -m pytest tests/desktop_workflow.py --durations=0 --durations-min=1

[doc("rustfmt check, clippy with warnings denied, and cargo test on the server and desktop crates, from the central Rust implementation.")]
[private]
desktop-rust-checks:
    @just -f ~/ai-review-ci/justfiles/rust.just -d . _rustfmt
    @just -f ~/ai-review-ci/justfiles/rust.just -d . _clippy
    @just -f ~/ai-review-ci/justfiles/rust.just -d . _cargo-test

[doc("Provision the CI runner: Tauri's Linux build inputs, user namespaces for Chromium's sandbox and the desktop workflow's private network, which Ubuntu 24.04's AppArmor blocks (actions/runner-images issue 10443), Weston, WebKitWebDriver and at-spi2-core (the AT-SPI bus a dialog test reads) for the desktop workflow, direnv with the checkout's `.envrc` allowed (the app reads the plugins' environment through it), and a session bus for later steps: without one, Chromium's start retries the bus for seconds and can miss Puppeteer's 30 s launch limit. The packages are the lines of `.github/ci-apt-packages.txt` and, for every part that builds or drives a desktop program, of `.github/ci-apt-packages-desktop.txt`: most of the packages, which the browser and server tests do not use. Every part downloads both lists, because the parts share one cache of the archives, ~/.cache/ci-apt, and the first part to finish saves it; the workflow keeps it for a week, because one slow package mirror held a job for 30 minutes. The qc jobs run this recipe as their setup_recipe.")]
[private]
ci-setup:
    sudo apt-get update
    mkdir -p ~/.cache/ci-apt
    cat .github/ci-apt-packages.txt .github/ci-apt-packages-desktop.txt | xargs sudo apt-get -o Dir::Cache::archives="$HOME/.cache/ci-apt" install -y --download-only
    cat .github/ci-apt-packages.txt {{if env("QC_PART", "all") =~ '^tests-' { "" } else { ".github/ci-apt-packages-desktop.txt" } }} | xargs sudo apt-get -o Dir::Cache::archives="$HOME/.cache/ci-apt" install -y
    sudo rm -rf ~/.cache/ci-apt/partial ~/.cache/ci-apt/lock
    sudo chown -R "$USER" ~/.cache/ci-apt
    sudo mkdir -p /etc/firefox/policies
    curl -fsSL https://github.com/anomalyco/opencode/releases/download/v2.4.3/opencode-linux-x64.tar.gz -o "$RUNNER_TEMP/opencode.tar.gz"
    echo "1bf509e8055b00693bf14d1623fd74712a7c6c107565e2acf38044944e7535d7  $RUNNER_TEMP/opencode.tar.gz" | sha256sum -c -
    mkdir -p "$RUNNER_TEMP/reader-assistant"
    tar -xzf "$RUNNER_TEMP/opencode.tar.gz" -C "$RUNNER_TEMP/reader-assistant"
    echo "$RUNNER_TEMP/reader-assistant" >> "$GITHUB_PATH"
    curl -fsSL https://download.zotero.org/client/release/10.0.8/Zotero-10.0.8_linux-x86_64.tar.xz -o "$RUNNER_TEMP/zotero.tar.xz"
    mkdir -p "$RUNNER_TEMP/reader-zotero"
    tar -xf "$RUNNER_TEMP/zotero.tar.xz" --strip-components=1 -C "$RUNNER_TEMP/reader-zotero"
    echo "$RUNNER_TEMP/reader-zotero" >> "$GITHUB_PATH"
    curl -fsSL https://github.com/dzackgarza/zotero-local-write-api/releases/download/v3.11.2/local-write-api-3.11.2.xpi -o "$RUNNER_TEMP/local-write-api-3.11.2.xpi"
    echo "27fe68fcc1d888c2dd6e95a0779a4652618d3e1038d0c41245f9a67aa7190e4a  $RUNNER_TEMP/local-write-api-3.11.2.xpi" | sha256sum -c -
    echo "ZOTERO_WRITE_API_XPI=$RUNNER_TEMP/local-write-api-3.11.2.xpi" >> "$GITHUB_ENV"
    sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
    direnv allow .
    echo "DBUS_SESSION_BUS_ADDRESS=$(dbus-daemon --session --fork --print-address)" >> "$GITHUB_ENV"

[doc("Run a shipped extraction plugin with its real provider on a fixture PDF stored in a fresh root; print the outcome. The server serves until its standard input, the recipe's coprocess pipe, closes.")]
[script("bash")]
[private]
extraction-evidence plugin fixture="tests/fixtures/ten-page-notes.pdf":
    set -euo pipefail
    uv sync --locked --quiet
    cargo build --quiet --package pdf-bucket --bin pdf-bucket
    just -f ~/ai-review-ci/justfiles/rust.just -d . _rust-sweep
    root=$(mktemp -d --suffix=-pdf-bucket-evidence)
    key=$(basename "{{fixture}}" .pdf)
    coproc server { target/debug/pdf-bucket serve "$root" "$(jq -r .zotero.url pdf-bucket.config.json)" plugins/manifests/extractions.json --index-export "$root-export/index.json" --config pdf-bucket.config.json; }
    read -r origin <&"${server[0]}"
    curl --fail-with-body --silent --show-error -o /dev/null \
        -F "pdf=@{{fixture}};filename=$key.pdf;type=application/pdf" \
        -F "pdf_url=https://www.math.example.edu/~author/$key.pdf" \
        -F "title_hint=$key" "$origin/capture-bytes"
    echo "root: $root"
    curl --silent --show-error -X POST "$origin/api/items/$key/extractions/{{plugin}}"

[doc("Seed empty, broken and 1,000-PDF bucket stores; screenshot every library state into docs/m2 (Chromium at 1600x1000, WebKitGTK on a headless 1400x900 display, the desktop window size) and print the load timings.")]
[private]
library-screenshots: (test-prepare "web")
    @uv run --script scripts/library_screenshots.py docs/m2

[doc("Screenshot the send action's states (idle, sending, failed, sent, refused, remove) into docs/m3 against a two-item bucket whose Zotero is a closed port, so nothing reaches a real library.")]
[private]
send-screenshots: (test-prepare "web")
    @uv run --script scripts/library_screenshots.py send docs/m3

[doc("Screenshot the inspector's extraction runs (idle, running, succeeded, failed, rejected) into docs/m4 against the committed fixture extractor, so no provider is called.")]
[private]
extract-screenshots: (test-prepare "web")
    @uv run --script scripts/library_screenshots.py extract docs/m4

[doc("Export, wipe, import and rebuild a temporary store through the recipes above, then delete three PDFs (one at a URL the fixture publisher has taken down) and rebuild again; prints the transcript.")]
[private]
cache-evidence:
    @bun run cache-evidence
