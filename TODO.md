# TODO

## Ownership: Zotero owns bibliographic metadata

This app must not create or send BibTeX. Zotero owns how to get bibliographic information from a source.
"Send to Zotero" passes the item's PDF URL to the local write API's `import_from_url`, and nothing else.
When Zotero must understand more kinds of URL, the write API absorbs that work, not this app.
The roadmap's Decision Log records this decision (2026-09-28).

## Outstanding work

State on 2026-12-24 at `966d9fe`. The GitHub issues own the scope and acceptance of each item.
The issue tree under [#61](https://github.com/dzackgarza/math-pdf-reader/issues/61) gives the order.

1. [#65](https://github.com/dzackgarza/math-pdf-reader/issues/65): the shared chunk execution is on `main`. Two acceptance items are open, and both need calls to a live provider: the comparison with the old extractor on representative real documents (one 12-page document so far), and a live long-document check in CI.
2. [#80](https://github.com/dzackgarza/math-pdf-reader/issues/80): tests that capture a PDF send it to the live MinerU Flash service, which needs no key. Each Push QC run does this.
3. [#76](https://github.com/dzackgarza/math-pdf-reader/issues/76): Push QC concludes success while `bun-tests-and-coverage` fails, because the workflow runs with `enforcement: none`. The issue also records two intermittent cases whose cause is not established.
4. [#77](https://github.com/dzackgarza/math-pdf-reader/issues/77): highlights added after a refused later send step do not reach Zotero. Read in the code, not reproduced.
5. [#78](https://github.com/dzackgarza/math-pdf-reader/issues/78): the details pane disables its send controls for an unfinished Send PDF Only. Read in the code, not reproduced.
6. [#73](https://github.com/dzackgarza/math-pdf-reader/issues/73): enroll the repository in native Git checkpoints.

### Unfinished workflow runs

- `413737c0` ([#64](https://github.com/dzackgarza/math-pdf-reader/issues/64), closed) and `76f755ed`: open at their audit gate. The third review of each has one holding finding, that other issues of the list were not finished; the gate of `owner-sdd` has no outcome for that case ([ai#158](https://github.com/dzackgarza/ai/issues/158)).
- `6e98f14e` ([#68](https://github.com/dzackgarza/math-pdf-reader/issues/68), closed): failed at `prepare-focused` after a correction unit was added ([ai#158](https://github.com/dzackgarza/ai/issues/158)). Its state is in the worktree `agent-a61af373383c73d9b`.
- `cc6738b4` ([#60](https://github.com/dzackgarza/math-pdf-reader/issues/60), closed) and `ea4820e0` ([#59](https://github.com/dzackgarza/math-pdf-reader/issues/59), closed): failed at `check-delivery`, which calls a script that `dzackgarza/ai` removed ([ai#158](https://github.com/dzackgarza/ai/issues/158)). Their state is in the worktrees `agent-a6e303d50e300849a` and `agent-a76daf391316e88c8`.
- `70b4b80f` ([#76](https://github.com/dzackgarza/math-pdf-reader/issues/76)): paused at the isolation gate, in the worktree `agent-a12e2701439a7edc0`.
