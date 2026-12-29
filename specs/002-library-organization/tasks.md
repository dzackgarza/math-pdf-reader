<!-- GENERATED FROM plan.json — DO NOT EDIT -->

# Tasks: Library Organization

- **Feature:** `002-library-organization`
- **Workflow:** `owner-sdd`

## Milestone v1.0: Tasks: Library Organization
- **Deliverable:** Tasks: Library Organization
- **Inspect:** `see plan.md`
- **Acceptance:** `just test`
- **Budget:** 42h

### U01 (T001) — 1h [standard]
- [x] T001 Define the library contract (`BucketItemSchema`, `CollectionSchema`, `RuleSchema`, `SavedSearchSchema`, `ActivitySchema`, `LibraryPayloadSchema`) in `src/contract/library.ts`
  - Acceptance: see spec.md and plan.md

### U02 (T002) — 1h [standard]
- [x] T002 Persist the filing in `organization.json` across a server restart, and keep every PDF and its provenance when the filing file is lost, in `server/src/organization.rs`
  - Acceptance: see spec.md and plan.md

### U03 (T003) — 1h [standard]
- [x] T003 [FR-001] List every stored PDF under its store key with its reading state, and show the reading state in the table, in `server/src/library.rs` and `src/web/components/LibraryTable.tsx`
  - Acceptance: see spec.md and plan.md

### U04 (T004) — 1h [standard]
- [x] T004 [US1] [FR-002] Show exactly the matching papers for the Unread and Unfiled quick filters, with counts, and clear a filter on a second click, in `src/web/librarySelectors.ts` and `src/web/components/LibraryBar.tsx` (US1/AC1)
  - Acceptance: see spec.md and plan.md

### U05 (T005) — 1h [standard]
- [x] T005 [US1] [FR-002] Show exactly the papers whose PDF URL fails and no mirror serves for the Offline filter, in `src/web/librarySelectors.ts` (US1/AC1)
  - Acceptance: see spec.md and plan.md

### U06 (T006) — 1h [standard]
- [x] T006 [US1] [FR-002] List lost PDFs under Needs Re-fetch until Rebuild restores them, in `src/web/components/MissingList.tsx` and `src/web/Workspace.tsx`
  - Acceptance: see spec.md and plan.md

### U07 (T007) — 1h [standard]
- [x] T007 [US1] [FR-002] Show exactly the papers captured in the last 7 days for Added This Week, in `src/web/librarySelectors.ts` (US1/AC1)
  - Acceptance: see spec.md and plan.md

### U08 (T008) — 1h [standard]
- [x] T008 [US1] [FR-002] Include a paper in no collection in the unfiled view (US1/AC3)
  - Acceptance: see spec.md and plan.md

### U09 (T009) — 1h [standard]
- [x] T009 [US1] Explain an empty quick filter in the table's empty state, in `src/web/components/EmptyTable.tsx` (US1/AC2). See T033.
  - Acceptance: see spec.md and plan.md

### U10 (T010) — 1h [standard]
- [x] T010 [US1] [SC-002] Prove for every quick filter that the displayed IDs equal the expected set, including the empty set. See T034.
  - Acceptance: see spec.md and plan.md

### U11 (T012) — 1h [standard]
- [x] T012 [US2] [FR-003] Create nested collections and refuse an unknown parent, in `server/src/library.rs`
  - Acceptance: see spec.md and plan.md

### U12 (T013) — 1h [standard]
- [x] T013 [US2] [FR-003] File a paper into a collection from the inspector, the row menu and the selection bar; the paper stays in the library (US2/AC1)
  - Acceptance: see spec.md and plan.md

### U13 (T014) — 1h [standard]
- [x] T014 [US2] [FR-004] Add and remove tags as deltas on one or many papers, in `server/src/library.rs`
  - Acceptance: see spec.md and plan.md

### U14 (T015) — 1h [standard]
- [x] T015 [US2] [FR-004] Show all papers that carry a selected tag (US2/AC2)
  - Acceptance: see spec.md and plan.md

### U15 (T016) — 1h [standard]
- [x] T016 [US2] [FR-005] Define, edit, store and use saved searches with rules combined by all or any
  - Acceptance: see spec.md and plan.md

### U16 (T017) — 1h [standard]
- [x] T017 [US2] [FR-006] Give collections rules through smart collections (saved searches with rules), per the roadmap Decision Log label mapping
  - Acceptance: see spec.md and plan.md

### U17 (T018) — 1h [standard]
- [x] T018 [US2] [FR-006] Store and show a collection's description, pin, Keep offline and activity history, in `server/src/organization.rs`, `src/web/screens/OrganizationScreen.tsx` and `src/web/components/CollectionCards.tsx`
  - Acceptance: see spec.md and plan.md

### U18 (T019) — 1h [standard]
- [x] T019 [US2] [FR-006] Keep a paper in the bucket after a send to Zotero when a Keep offline collection holds it
  - Acceptance: see spec.md and plan.md

### U19 (T020) — 1h [standard]
- [x] T020 [US2] [FR-005] Repair saved searches that name a deleted collection or subcollection, in `server/src/organization.rs`
  - Acceptance: see spec.md and plan.md

### U20 (T021) — 1h [standard]
- [x] T021 [US2] [SC-005] Update smart-collection membership when paper metadata changes (US2/AC3)
  - Acceptance: see spec.md and plan.md

### U21 (T022) — 1h [standard]
- [x] T022 [US3] [FR-007] Show the PDF URL's site, the capture date, the file size, the PDF URL with its last check, and the mirrors in the inspector (US3/AC1, source and mirror parts)
  - Acceptance: see spec.md and plan.md

### U22 (T023) — 1h [standard]
- [x] T023 [US3] [FR-007] Show the original SHA-256 in the inspector (US3/AC1, hash). See T035.
  - Acceptance: see spec.md and plan.md

### U23 (T024) — 1h [standard]
- [x] T024 [US3] [FR-007] Show the cache state (Cached or Offline) in the inspector (US3/AC1, cache). See T036.
  - Acceptance: see spec.md and plan.md

### U24 (T025) — 1h [standard]
- [x] T025 [US3] [FR-007] Show the stored file's path in the inspector (US3/AC1, file). See T037.
  - Acceptance: see spec.md and plan.md

### U25 (T026) — 1h [standard]
- [x] T026 [US3] [FR-008] Show a failed metadata retrieval explicitly, with the reason
  - Acceptance: see spec.md and plan.md

### U26 (T027) — 1h [standard]
- [x] T027 [US3] [FR-008] [SC-004] Mark missing authors, year and abstract as missing in the inspector (US3/AC2). See T038.
  - Acceptance: see spec.md and plan.md

### U27 (T028) — 1h [standard]
- [x] T028 A paper may belong to multiple collections and to none. Code: `BucketItemSchema.collections` is a list. No test files one paper into two collections and checks both views. See T041.
  - Acceptance: see spec.md and plan.md

### U28 (T029) — 1h [standard]
- [x] T029 A tag may be removed while a saved search still references it. See T042.
  - Acceptance: see spec.md and plan.md

### U29 (T030) — 1h [standard]
- [x] T030 An empty result is distinguishable from a failed library load. Code: `src/web/App.tsx:45-57` (alert "The library could not be loaded"). No test drives a failed load. See T043.
  - Acceptance: see spec.md and plan.md

### U30 (T031) — 1h [standard]
- [x] T031 Keep offline is a retention preference, not a library view
  - Acceptance: see spec.md and plan.md

### U31 (T033) — 1h [standard]
- [x] T033 Explain an empty quick filter or tag, collection or saved-search view in `src/web/components/EmptyTable.tsx` and its caller at `src/web/Workspace.tsx:422`: name the view and state that no PDF matches it, in place of the generic "Empty", per US1/AC2 (partial). Test first in `tests/library-e2e.test.ts` with a filter that matches nothing.
  - Acceptance: see spec.md and plan.md

### U32 (T034) — 1h [standard]
- [x] T034 Add one e2e test in `tests/library-e2e.test.ts` that seeds its own items and, for each of Unread, Unfiled, Added This Week, Offline and Needs Re-fetch, asserts the row keys equal the expected set, once with a non-empty set and once with the empty set (Needs Re-fetch empty shows "Every PDF is in the library."), per SC-002, FR-002 and US1/AC1 (partial). The existing test covers only Unread and Unfiled with non-empty sets.
  - Acceptance: see spec.md and plan.md

### U33 (T035) — 1h [standard]
- [x] T035 Show the original SHA-256 from `item.provenance.original_sha256` in the inspector's details in `src/web/components/InspectorPanel.tsx`, with an e2e test that reads it, per FR-007 and US3/AC1 (missing).
  - Acceptance: see spec.md and plan.md

### U34 (T036) — 1h [standard]
- [x] T036 Show the cache state (Cached or Offline, from `availability`) in the inspector in `src/web/components/InspectorPanel.tsx`, with the e2e test at `tests/library-e2e.test.ts:2862` extended to read it there, per FR-007 and US3/AC1 (partial). The state shows only in the table's Status column.
  - Acceptance: see spec.md and plan.md

### U35 (T037) — 1h [standard]
- [x] T037 Show the stored file's path (`item.file.path`) in the inspector in `src/web/components/InspectorPanel.tsx`, with an e2e test, per FR-007 and US3/AC1 (partial). The inspector shows the size only; the path is reachable only through Show in folder.
  - Acceptance: see spec.md and plan.md

### U36 (T038) — 1h [standard]
- [x] T038 Mark missing authors, year and abstract as missing in the inspector header in `src/web/components/InspectorPanel.tsx:699-709`, in place of hiding them, with an e2e test on an item whose metadata has none, per FR-008, SC-004 and US3/AC2 (partial).
  - Acceptance: see spec.md and plan.md

### U37 (T039) — 1h [standard]
- [x] T039 Add an e2e test in `tests/library-e2e.test.ts` that builds smart collections with title, author and tag rules, edits each item's metadata or tags through the details pane, and asserts the smart collection's rows follow each edit without a reload, per SC-005 and US2/AC3 (partial).
  - Acceptance: see spec.md and plan.md

### U38 (T040) — 1h [standard]
- [x] T040 Add an e2e test in `tests/library-e2e.test.ts` that opens `#/organization/tags/<tag>` from the Tags page for a tag on several papers and asserts the rows equal the papers that carry it, per FR-004 and US2/AC2 (partial).
  - Acceptance: see spec.md and plan.md

### U39 (T041) — 1h [standard]
- [x] T041 Add a test that files one paper into two collections and asserts it shows in both collection views and not in Unfiled, then removes both and asserts it shows in Unfiled, per the edge case "multiple collections and no collection" and FR-003 (partial).
  - Acceptance: see spec.md and plan.md

### U40 (T042) — 1h [standard]
- [x] T042 Add a test that removes a tag from its last paper while a saved search names it, and asserts the saved search stays, opens without error and shows the empty-result state from T033, per the edge case "tags removed while saved searches reference them" and FR-005 (partial).
  - Acceptance: see spec.md and plan.md

### U41 (T043) — 1h [standard]
- [x] T043 Add an e2e test that makes `GET /api/library` fail and asserts the alert "The library could not be loaded" with Reload, and that an empty library shows "No PDFs yet" with no alert, per the edge case "empty result distinguishable from a failed load" (partial). Code: `src/web/App.tsx:45-57`, `src/web/components/EmptyTable.tsx:26`.
  - Acceptance: see spec.md and plan.md

### U42 (T044) — 1h [standard]
- [x] T044 Add a test in `tests/server-send.test.ts` that sends an item held by a Keep offline collection (directly and through a subcollection) to the fake Zotero and asserts the item stays in the library, and that an item outside such a collection leaves, per FR-006 offline retention (partial). Code: `server/src/send.rs:326`.
  - Acceptance: see spec.md and plan.md
