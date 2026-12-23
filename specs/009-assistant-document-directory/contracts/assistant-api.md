# Contracts: Assistant Document Directory

## Bucket API

`POST /api/ai/session` keeps its existing request and response:

```json
{ "key": "1603.04246" }
```

The response still contains `pairUrl` and `sessionUrl`. Before responding, the server
ensures the stored paper's document directory exists and its chat is located there.

For reader page context see the [page-context contract](../../005-assistant-page-context/contracts/assistant-api.md).

## Private OpenCode API

New chat:

```http
POST /api/session
Content-Type: application/json

{
  "location": { "directory": "/absolute/store/root/1603.04246" },
  "title": "Paper title",
  "agent": "reader"
}
```

Existing chat at another location:

```http
POST /api/session/{sessionID}/move
Content-Type: application/json

{ "directory": "/absolute/store/root/1603.04246", "delivery": "steer" }
```

A missing existing session is created again under the same key mapping. A move failure
is an assistant availability error; the bucket does not silently reuse the old location.

## Reader agent capabilities

The session's location is the paper directory. The assistant chooses its own file
and shell tools to inspect the PDF, Markdown, LaTeX or other files there. A file
added later is available on the next turn without an instruction update.

The reader supplies the displayed page number through `GET /api/ai/view/{key}`.
When the page index of `<key>.md` lists the displayed page N, the view
names `<key>.md` and the line range of that page's section
([page-context spec](../../005-assistant-page-context/spec.md), FR-017). Otherwise
its optional text-layer snippet is a labeled search hint; the assistant uses the
hint to locate a passage and reads the paper artifact before answering.

## Extraction lifecycle

Successful placement writes into the existing document directory. The bucket does not
call an OpenCode refresh endpoint. The existing chat discovers current files by reading
its working directory on a later turn.

The bucket checks the input PDF's embedded provenance before it publishes an
extraction. If another paper now has the same key, the request returns
`409 store_failed`. If publication fails, the previous complete extraction and
any Markdown remain available. The commit in the records database decides which
result stays. A process stop before that commit restores the previous complete
result on startup. A process stop after the commit, or a failure to move the
replaced files to the trash, keeps the new result.

A chat belongs to the captured paper. Reopening that paper retains its chat.
Deleting it and capturing a different paper under the same key starts a new chat.
A legacy mapping that contains only a session ID gives no evidence of paper
identity. The first open creates a conversation bound to the current PDF's
provenance. The earlier conversation stays in OpenCode. Page updates go only to
a conversation whose recorded provenance matches the current paper.

## Source and hint failures

Session open returns `404 unknown_item` for a missing current PDF and
`422 unreadable_pdf` with the file diagnostic for a damaged current PDF. When only
the optional hint fails, the view and chat entry retain the exact recorded page
and identify the hint failure. Opening the session still succeeds.

## Edition change at a stable key

After replacement commits, the next session open returns a fresh conversation for the arXiv PDF. Page updates can reach only a session bound to the current edition, including before that first open. After a failed replacement the captured edition keeps its conversation and page updates. A repeat selection of the current arXiv version reuses its conversation. Successful extraction makes its published files available on the next turn in the same session.
