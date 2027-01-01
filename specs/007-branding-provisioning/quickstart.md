# Quickstart: Identity and Provisioning Validation

`just test-ci` runs every case below. For one case, use
`just test-file FILE TEST_NAME` with the complete name. A desktop case first needs
`just test-prepare desktop`, and a browser or library case needs `just test-prepare web`.
No case installs, restarts or replaces the owner's app: the launch cases run in a scratch
checkout with a scratch home.

## US1: product name

Expected: each surface shows "Math PDF Reader", and none shows `pdf-bucket`,
`pdf-bucket-desktop` or `com.dzackgarza.pdfbucket` as a name or as a command to run.

| Surface | Case |
| --- | --- |
| Application menu entry | `tests/launch.test.ts`: `stamps the hash of the source it built from, installs the app and its Math PDF Reader entry, and builds no extension` |
| Tray title and menu | `tests/desktop_workflow.py`: `test_the_tray_item_and_its_menu_name_math_pdf_reader` |
| Window title and start failure | `tests/desktop_workflow.py`: `test_a_port_already_taken_shows_math_pdf_reader_is_not_serving_in_its_window` |
| Library title and its failures | `tests/library-status.test.ts`: `the library is titled Math PDF Reader, and an action it refuses, answers without its error document, or does not answer names Math PDF Reader` |
| Extension toolbar title and popup | `tests/capture-status.test.ts`: `the status page and the badge name Math PDF Reader, and the status page says no build of this extension is provisioned` |

## US2: launch the current build

All cases are in `tests/launch.test.ts`. The launcher cases run `scripts/launch` with a
substitute for the provision script. The provisioning cases run `scripts/provision.sh` with
substitutes for the compilers.

| Scenario | Case |
| --- | --- |
| A source edit rebuilds in the "Math PDF Reader - Building" terminal, then the new build starts | `with no app installed, and again after a source edit, it rebuilds in the build terminal and then starts the new build` |
| With no edit, the app starts with no rebuild | `with the source unchanged since the last build, it starts the installed build with no rebuild` |
| A failed build keeps its error in the terminal, notifies, and starts no app | `a failed rebuild keeps its output in a terminal that waits for Enter, sends a critical notification, exits 1 and starts no app` |
| The provision script stamps the source that it built | `stamps the hash of the source it built from, installs the app and its Math PDF Reader entry, and builds no extension` |
| The provision script stamps nothing when the build fails | `a failed build writes no stamp` |
| An extension edit does not change the application input, so it causes no rebuild | `an edit to the extension input src/extension/bucket-status.ts leaves it unchanged` |

## US3: separate browser integrations

| Scenario | Case |
| --- | --- |
| The extension recipe builds and installs both extensions, and does nothing with unchanged input | `tests/launch.test.ts`: `with both browsers ready it installs both builds, and with the input unchanged it builds nothing` (the signing service is a substitute) |
| A stale build shows `OLD`, This build, Provisioned and Replacement, and stores nothing | `tests/capture-status.test.ts`: `a build other than the provisioned one shows OLD with its replacement and refuses a PDF link and Send tabs; the link is stored once the provisioned build is the loaded one` |
| After the provisioned build replaces the loaded one, the same link is stored and its reader opens | `tests/capture-status.test.ts`: `with the provisioned version unchanged, a loaded build of another version refuses a PDF link; after the provisioned build is loaded, the same link is stored and its reader opens` |
| `/status` gives both versions, and Firefox is offered the signed build | `tests/server-status.test.ts`: `a provisioned bucket reports its extension builds and offers Firefox the signed one` |

The browser cases run in Chromium and in Firefox. In Chromium the extension reloads itself
when the new build is written over the loaded one. In Firefox the case installs the new
build itself. Firefox's own update check, which `scripts/firefox-policy.sh` sets to every
120 s, does not run in a case.
