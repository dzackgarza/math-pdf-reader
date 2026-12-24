# TODO

## Ownership: Zotero owns bibliographic metadata

This app must not create or send BibTeX. Zotero owns how to get bibliographic information from a source.
"Send to Zotero" passes the item's PDF URL to the local write API's `import_from_url`, and nothing else.
When Zotero must understand more kinds of URL, the write API absorbs that work, not this app.
The roadmap's Decision Log records this decision (2026-09-28).
