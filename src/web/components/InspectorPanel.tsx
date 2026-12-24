import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import * as Tabs from "@radix-ui/react-tabs";
import {
  AlertTriangle,
  BookOpen,
  Check,
  ChevronDown,
  CircleDashed,
  FileText,
  LoaderCircle,
  Pencil,
  RefreshCw,
  Search,
  Send,
  Trash2,
  X,
} from "lucide-react";
import prettyBytes from "pretty-bytes";
import { type ReactNode, useState } from "react";
import type {
  ArxivMatch,
  ArxivPromotionResponse,
  ArxivSearchResponse,
  BucketItem,
  Collection,
  Extraction,
  ItemNote,
  ManualMetadataRequest,
  SourceCheck,
} from "../../contract/library";
import {
  dateTime,
  isTopic,
  shortDate,
  sourceCheckText,
  sourceDomain,
  thumbnailPath,
  topicName,
  topicTag,
} from "../format";
import type { ItemSourceActions, SendAttempt, SendWay } from "../libraryActions";
import { availability, type Related } from "../librarySelectors";
import { BucketRequestError } from "../useLibraryApi";
import { CollectionChip, TagChip } from "./Chips";
import ExtractionRunner, { type ItemExtractionActions } from "./ExtractionRunner";
import { FilingPicker } from "./FilingEditors";

export type ItemFilingActions = {
  addTag: (tag: string) => void;
  removeTag: (tag: string) => void;
  fileIn: (collectionId: string) => void;
  unfile: (collectionId: string) => void;
  fileInNewCollection: (name: string) => void;
  addNote: (note: string) => Promise<void>;
  deleteNote: (note: ItemNote) => void;
};

export type NoteDraft = { text: string; onChange: (text: string) => void };

export type ItemSendActions = {
  attempt: SendAttempt | undefined;
  onSend: (way: SendWay) => void;
};

export type ItemMetadataActions = {
  save: (metadata: ManualMetadataRequest) => Promise<void>;
};

export type ItemArxivActions = {
  search: () => Promise<ArxivSearchResponse>;
  promote: (match: ArxivMatch) => Promise<ArxivPromotionResponse>;
};

type InspectorPanelProps = {
  item: BucketItem;
  related: Related[];
  onSelectItem: (id: string) => void;
  collections: Collection[];
  knownTags: string[];
  filing: ItemFilingActions;
  metadata: ItemMetadataActions;
  arxiv: ItemArxivActions;
  onPromoted: (result: ArxivPromotionResponse) => void;
  noteDraft: NoteDraft;
  sources: ItemSourceActions & { verifying: boolean };
  send: ItemSendActions;
  extraction: ItemExtractionActions;
  onOpenReader: () => void;
  onClose: () => void;
};

function ArtifactRow({ name, path, sizeBytes }: { name: string; path: string; sizeBytes: number }) {
  return (
    <li className="flex items-center gap-2" title={path}>
      <FileText aria-hidden className="h-3.5 w-3.5 shrink-0 text-muted" />
      <span className="min-w-0 truncate font-mono text-xs">{name}</span>
      <span className="ml-auto shrink-0 text-xs text-muted">{prettyBytes(sizeBytes)}</span>
    </li>
  );
}

function ExtractionFiles({ extraction }: { extraction: Extraction }) {
  if (extraction.status === "none") {
    return null;
  }
  return (
    <ul className="w-full space-y-1">
      {extraction.markdown && <ArtifactRow {...extraction.markdown} />}
      {extraction.files.map((file) => (
        <ArtifactRow key={file.name} {...file} />
      ))}
    </ul>
  );
}

const CHECK_MARKS: Record<SourceCheck["status"], { icon: ReactNode; label: string }> = {
  unchecked: {
    icon: <CircleDashed className="h-3.5 w-3.5 text-faint" />,
    label: "Not verified",
  },
  accessible: {
    icon: <Check className="h-3.5 w-3.5 text-ok" />,
    label: "Serves the PDF",
  },
  changed: {
    icon: <AlertTriangle className="h-3.5 w-3.5 text-warning" />,
    label: "Serves other bytes",
  },
  dead: {
    icon: <X className="h-3.5 w-3.5 text-danger" />,
    label: "Serves nothing",
  },
};

function SourceLine({
  url,
  check,
  onRemove,
}: {
  url: string;
  check: SourceCheck;
  onRemove?: () => void;
}) {
  const mark = CHECK_MARKS[check.status];
  return (
    <li className="group flex min-w-0 items-center gap-1.5" title={sourceCheckText(check)}>
      <span aria-label={mark.label} className="shrink-0">
        {mark.icon}
      </span>
      <a
        href={url}
        target="_blank"
        rel="noreferrer"
        className="min-w-0 truncate text-xs text-accent hover:underline"
      >
        {url}
      </a>
      {onRemove !== undefined && (
        <button
          type="button"
          aria-label={`Remove mirror ${url}`}
          onClick={onRemove}
          className="ml-auto shrink-0 rounded p-0.5 text-muted opacity-0 group-hover:opacity-100 hover:bg-surface"
        >
          <X className="h-3 w-3" />
        </button>
      )}
    </li>
  );
}

function Sources({
  item,
  sources,
  arxiv,
  onPromoted,
}: {
  item: BucketItem;
  sources: InspectorPanelProps["sources"];
  arxiv: ItemArxivActions;
  onPromoted: (result: ArxivPromotionResponse) => void;
}) {
  const [draft, setDraft] = useState("");
  const [failure, setFailure] = useState<string | null>(null);
  const [matches, setMatches] = useState<ArxivSearchResponse | null>(null);
  const [searching, setSearching] = useState(false);
  const [promoting, setPromoting] = useState<string | null>(null);
  return (
    <div className="w-full space-y-2">
      <ul className="space-y-1">
        <SourceLine url={item.provenance.pdf_url} check={item.sourceCheck} />
        {item.sourceLineage !== undefined && (
          <li className="space-y-0.5 text-xs">
            <span className="text-muted">Original capture</span>
            <a
              href={item.sourceLineage.originalProvenance.pdf_url}
              target="_blank"
              rel="noreferrer"
              className="block min-w-0 truncate text-accent hover:underline"
            >
              {item.sourceLineage.originalProvenance.pdf_url}
            </a>
          </li>
        )}
        {item.mirrors.map((mirror) => (
          <SourceLine
            key={mirror.url}
            url={mirror.url}
            check={mirror.check}
            onRemove={() => sources.removeMirror(mirror.url)}
          />
        ))}
      </ul>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          setFailure(null);
          sources.addMirror(draft).then(
            () => setDraft(""),
            (error: Error) => {
              console.error(`Add mirror: ${error.message}`);
              setFailure(error.message);
            },
          );
        }}
      >
        <input
          type="url"
          aria-label="Mirror URL"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="Add mirror URL"
          className="w-full rounded-md border border-line px-2 py-1 text-xs outline-none placeholder:text-faint focus:border-accent"
        />
      </form>
      {failure !== null && (
        <p role="alert" className="text-xs break-words text-danger">
          {failure}
        </p>
      )}
      <button
        type="button"
        onClick={() => {
          setSearching(true);
          setFailure(null);
          arxiv
            .search()
            .then(setMatches, (error: Error) => {
              console.error(`arXiv search: ${error.message}`);
              setFailure(error.message);
            })
            .finally(() => setSearching(false));
        }}
        disabled={searching}
        className="inline-flex items-center gap-1.5 rounded-md border border-line px-2.5 py-1 text-xs font-medium hover:bg-surface disabled:opacity-60"
      >
        <Search aria-hidden className={`h-3.5 w-3.5 ${searching ? "animate-pulse" : ""}`} />
        {searching ? "Searching arXiv…" : "Find on arXiv"}
      </button>
      {matches !== null && (
        <div className="space-y-2 rounded-md border border-line bg-surface/40 p-2 text-xs">
          {matches.matches.length === 0 ? (
            <p className="text-muted">arXiv has no paper with the words of this title.</p>
          ) : (
            <>
              <p className="font-medium text-muted">Possible arXiv matches</p>
              <p className="text-muted">
                Replacing this PDF removes the captured copy. A failed download keeps the current
                PDF.
              </p>
              <ul className="space-y-2">
                {matches.matches.map((match) => (
                  <li key={`${match.id}v${match.version}`} className="space-y-0.5">
                    <a
                      href={match.absUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="font-medium text-accent hover:underline"
                    >
                      {match.title}
                    </a>
                    <p className="text-muted">
                      {match.authors.join(", ")}
                      {match.year === null ? "" : ` · ${match.year}`}
                      {` · ${(match.score * 100).toFixed(0)}%`}
                    </p>
                    <a
                      href={match.pdfUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-accent hover:underline"
                    >
                      arXiv:{match.id}v{match.version}
                    </a>
                    <button
                      type="button"
                      onClick={() => {
                        const candidate = `${match.id}v${match.version}`;
                        setPromoting(candidate);
                        setFailure(null);
                        arxiv
                          .promote(match)
                          .then(
                            (result) => {
                              setMatches(null);
                              onPromoted(result);
                            },
                            (error: Error) => {
                              console.error(`Replace with arXiv PDF: ${error.message}`);
                              setFailure(
                                error instanceof BucketRequestError &&
                                  error.kind === "no_pdf_at_url"
                                  ? `The current PDF remains available. ${error.message}`
                                  : `Could not confirm replacement. ${error.message}`,
                              );
                            },
                          )
                          .finally(() => setPromoting(null));
                      }}
                      disabled={promoting !== null}
                      className="ml-2 rounded-md border border-line px-2 py-0.5 font-medium hover:bg-panel disabled:opacity-60"
                    >
                      {promoting === `${match.id}v${match.version}`
                        ? "Fetching…"
                        : "Replace with arXiv PDF"}
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
      <button
        type="button"
        aria-label="Verify sources"
        onClick={sources.verify}
        disabled={sources.verifying}
        className="inline-flex items-center gap-1.5 rounded-md border border-line px-2.5 py-1 text-xs font-medium hover:bg-surface disabled:opacity-60"
      >
        <RefreshCw
          aria-hidden
          className={`h-3.5 w-3.5 ${sources.verifying ? "animate-spin" : ""}`}
        />
        Verify
      </button>
    </div>
  );
}

function Missing({ children }: { children: ReactNode }) {
  return <span className="text-muted italic">{children}</span>;
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="pt-0.5 text-muted">{label}</dt>
      <dd className="flex min-w-0 flex-wrap items-center gap-1.5">{children}</dd>
    </>
  );
}

function MetadataEditor({
  item,
  metadata,
  onClose,
}: {
  item: BucketItem;
  metadata: ItemMetadataActions;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(item.title);
  const [authors, setAuthors] = useState(item.authors.join("\n"));
  const [year, setYear] = useState(item.year?.toString() ?? "");
  const [abstract, setAbstract] = useState(item.abstract ?? "");
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const input =
    "w-full rounded-md border border-line bg-panel px-2.5 py-1.5 text-sm outline-none focus:border-accent";

  return (
    <form
      className="space-y-3 px-4 py-4"
      onSubmit={(event) => {
        event.preventDefault();
        setSaving(true);
        setFailure(null);
        metadata
          .save({
            title: title.trim(),
            authors: authors
              .split(/\r?\n/)
              .map((name) => name.trim())
              .filter(Boolean),
            year: year.trim() === "" ? null : Number(year),
            abstract: abstract.trim() || null,
          })
          .then(onClose, (error: Error) => {
            console.error(`Save metadata: ${error.message}`);
            setFailure(error.message);
          })
          .finally(() => setSaving(false));
      }}
    >
      <label className="block space-y-1 text-xs text-muted">
        <span>Title</span>
        <input
          aria-label="Title"
          required
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          className={input}
        />
      </label>
      <label className="block space-y-1 text-xs text-muted">
        <span>Authors, one per line</span>
        <textarea
          aria-label="Authors, one per line"
          rows={3}
          value={authors}
          onChange={(event) => setAuthors(event.target.value)}
          className={`${input} resize-y`}
        />
      </label>
      <label className="block space-y-1 text-xs text-muted">
        <span>Year</span>
        <input
          aria-label="Year"
          type="number"
          step="1"
          value={year}
          onChange={(event) => setYear(event.target.value)}
          className={input}
        />
      </label>
      <label className="block space-y-1 text-xs text-muted">
        <span>Abstract</span>
        <textarea
          aria-label="Abstract"
          rows={4}
          value={abstract}
          onChange={(event) => setAbstract(event.target.value)}
          className={`${input} resize-y`}
        />
      </label>
      {failure !== null && (
        <p role="alert" className="text-xs break-words text-danger">
          {failure}
        </p>
      )}
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={saving || title.trim() === ""}
          className="rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40"
        >
          {saving ? "Saving…" : "Save metadata"}
        </button>
        <button
          type="button"
          onClick={onClose}
          disabled={saving}
          className="rounded-md border border-line px-3 py-1.5 text-xs font-medium hover:bg-surface disabled:opacity-40"
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

function Details({
  item,
  collections,
  knownTags,
  filing,
  extraction,
  editing,
  onEditorClose,
  ...props
}: Omit<InspectorPanelProps, "send" | "onOpenReader" | "onClose" | "noteDraft"> & {
  editing: boolean;
  onEditorClose: () => void;
}) {
  const names = new Map(collections.map((collection) => [collection.id, collection.name]));
  const topics = item.tags.filter(isTopic);
  const tags = item.tags.filter((tag) => !isTopic(tag));
  const asOptions = (values: string[]) => values.map((value) => ({ id: value, name: value }));

  return (
    <>
      <img
        src={`${thumbnailPath(item.id, 640)}&revision=${item.provenance.original_sha256}`}
        alt="First page"
        className={`mx-4 mt-4 w-[calc(100%-2rem)] rounded border border-line bg-panel object-cover object-top ${editing ? "h-32" : "h-64"}`}
      />
      {editing ? (
        <MetadataEditor item={item} metadata={props.metadata} onClose={onEditorClose} />
      ) : (
        <dl className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-3 gap-y-3 px-4 py-4 text-sm">
          <Row label="Collections">
            {item.collections.map((id) => (
              <CollectionChip key={id} id={id} names={names} onRemove={() => filing.unfile(id)} />
            ))}
            <FilingPicker
              label="collection"
              options={collections.filter(
                (collection) => !item.collections.includes(collection.id),
              )}
              onPick={filing.fileIn}
              onCreate={filing.fileInNewCollection}
            />
          </Row>
          <Row label="Topics">
            {topics.map((tag) => (
              <TagChip key={tag} tag={tag} onRemove={() => filing.removeTag(tag)} />
            ))}
            <FilingPicker
              label="topic"
              options={asOptions(
                knownTags
                  .filter(isTopic)
                  .filter((tag) => !topics.includes(tag))
                  .map(topicName),
              )}
              onPick={(name) => filing.addTag(topicTag(name))}
              onCreate={(name) => filing.addTag(topicTag(name))}
            />
          </Row>
          <Row label="Tags">
            {tags.map((tag) => (
              <TagChip key={tag} tag={tag} onRemove={() => filing.removeTag(tag)} />
            ))}
            <FilingPicker
              label="tag"
              options={asOptions(knownTags.filter((tag) => !isTopic(tag) && !tags.includes(tag)))}
              onPick={filing.addTag}
              onCreate={filing.addTag}
            />
          </Row>
          <Row label="Sources">
            <Sources
              item={item}
              sources={props.sources}
              arxiv={props.arxiv}
              onPromoted={props.onPromoted}
            />
          </Row>
          <Row label="Cache status">
            <span title={sourceCheckText(item.sourceCheck)}>
              {availability(item) === "offline" ? "Offline" : "Cached"}
            </span>
          </Row>
          <Row label="File path">
            <span className="font-mono text-xs break-all">{item.file.path}</span>
          </Row>
          <Row label="SHA-256">
            <span className="font-mono text-xs break-all">{item.provenance.original_sha256}</span>
          </Row>
          <Row label="Extraction">
            <div className="w-full space-y-2">
              <ExtractionFiles extraction={item.extraction} />
              <ExtractionRunner {...extraction} />
            </div>
          </Row>
        </dl>
      )}
    </>
  );
}

function Notes({
  item,
  filing,
  draft,
}: {
  item: BucketItem;
  filing: ItemFilingActions;
  draft: NoteDraft;
}) {
  const [saving, setSaving] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  return (
    <div className="space-y-3 px-4 py-4">
      {item.notes.map((note) => (
        <article key={note.id} className="group rounded-lg bg-note px-3.5 py-3 text-sm">
          <p className="whitespace-pre-wrap text-ink">{note.note}</p>
          <footer className="mt-2 flex items-center justify-between text-xs text-muted">
            <time dateTime={note.dateAdded}>{dateTime(note.dateAdded)}</time>
            <button
              type="button"
              aria-label="Delete note"
              onClick={() => filing.deleteNote(note)}
              className="rounded p-1 opacity-0 group-hover:opacity-100 hover:bg-note-hover"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </footer>
        </article>
      ))}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          setSaving(true);
          setFailure(null);
          filing
            .addNote(draft.text)
            .then(
              () => draft.onChange(""),
              (error: Error) => {
                console.error(`Add note: ${error.message}`);
                setFailure(error.message);
              },
            )
            .finally(() => setSaving(false));
        }}
        className="space-y-2"
      >
        <textarea
          aria-label="New note"
          value={draft.text}
          onChange={(event) => draft.onChange(event.target.value)}
          rows={3}
          className="w-full resize-y rounded-lg border border-line px-3 py-2 text-sm outline-none focus:border-accent"
        />
        {failure !== null && (
          <p role="alert" className="text-sm break-words text-danger">
            {failure}
          </p>
        )}
        <button
          type="submit"
          disabled={draft.text.trim().length === 0 || saving}
          className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white disabled:opacity-40"
        >
          Add note
        </button>
      </form>
    </div>
  );
}

function RelatedList({
  related,
  collections,
  onSelect,
}: {
  related: Related[];
  collections: Collection[];
  onSelect: (id: string) => void;
}) {
  if (related.length === 0) {
    return (
      <p className="px-4 py-6 text-sm text-muted">
        No other PDF shares an author, collection, topic or tag.
      </p>
    );
  }
  const names = new Map(collections.map((collection) => [collection.id, collection.name]));
  return (
    <ul className="divide-y divide-line">
      {related.map((entry) => (
        <li key={entry.item.id}>
          <button
            type="button"
            data-related-id={entry.item.id}
            onClick={() => onSelect(entry.item.id)}
            className="w-full px-4 py-2.5 text-left hover:bg-surface"
          >
            <span className="block truncate text-sm font-medium text-ink">{entry.item.title}</span>
            <span className="mt-1 flex flex-wrap gap-1">
              {entry.authors.map((author) => (
                <span key={author} className="text-xs text-muted">
                  {author}
                </span>
              ))}
              {entry.collections.map((id) => (
                <CollectionChip key={id} id={id} names={names} />
              ))}
              {entry.tags.map((tag) => (
                <TagChip key={tag} tag={tag} />
              ))}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function SendNotice({ attempt }: { attempt: SendAttempt | undefined }) {
  if (attempt?.kind !== "refused" && attempt?.kind !== "failed") {
    return null;
  }
  return (
    <p
      role="alert"
      className="flex items-start gap-2 rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger"
    >
      <AlertTriangle aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
      <span className="min-w-0 break-words">{attempt.message}</span>
    </p>
  );
}

const SEND_MENU_ITEM =
  "flex cursor-default items-center gap-2 rounded px-2.5 py-1.5 outline-none data-highlighted:bg-accent-soft";

const TAB_CLASSES =
  "border-b-2 border-transparent px-1 pb-2 text-sm font-medium text-muted data-[state=active]:border-accent data-[state=active]:text-accent";

export default function InspectorPanel(props: InspectorPanelProps) {
  const { item, send, onOpenReader, onClose } = props;
  const [tab, setTab] = useState("details");
  const [editing, setEditing] = useState(false);
  const sending = send.attempt?.kind === "sending";
  const sent = item.zotero.status === "sent" ? item.zotero : null;
  const unfinished =
    sent !== null && (sent.pending.length > 0 || sent.record.pendingCollectionKey !== undefined);
  const inZotero = sent !== null && !unfinished;
  const finishesPdfOnly = unfinished && sent.record.method === "standalone_attachment";
  const sendLabel = finishesPdfOnly ? "Finish Send PDF Only" : "Send to Zotero";
  return (
    <aside
      aria-label="Item details"
      className="flex h-full min-h-0 flex-col border-l border-line bg-panel"
    >
      <header className="flex items-start gap-2 px-4 pt-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-base leading-snug font-semibold text-ink">{item.title}</h2>
          <p className="mt-0.5 text-sm text-ink/80">
            {item.authors.length > 0 ? item.authors.join(", ") : <Missing>No authors</Missing>}
            {" · "}
            {item.year ?? <Missing>No year</Missing>}
          </p>
          {item.abstract === null ? (
            <p className="mt-1.5 text-xs">
              <Missing>No abstract</Missing>
            </p>
          ) : (
            <details className="mt-1.5 text-sm">
              <summary className="cursor-pointer text-xs font-medium text-accent">Abstract</summary>
              <p className="mt-1 max-h-48 overflow-y-auto text-ink/80">{item.abstract}</p>
            </details>
          )}
          <p className="mt-1 flex items-center gap-1.5 text-xs text-muted">
            <a
              href={item.provenance.pdf_url}
              target="_blank"
              rel="noreferrer"
              title={item.provenance.pdf_url}
              className="text-accent hover:underline"
            >
              {sourceDomain(item.provenance.pdf_url)}
            </a>
            <span aria-hidden>·</span>
            <span title={dateTime(item.dateAdded)}>{shortDate(item.dateAdded)}</span>
            <span aria-hidden>·</span>
            <span>{prettyBytes(item.file.sizeBytes)}</span>
          </p>
        </div>
        <button
          type="button"
          aria-label="Edit metadata"
          onClick={() => {
            setTab("details");
            setEditing(true);
          }}
          className="rounded p-1 text-muted hover:bg-surface hover:text-ink"
        >
          <Pencil className="h-4 w-4" />
        </button>
        <button
          type="button"
          aria-label="Close details"
          onClick={onClose}
          className="rounded p-1 text-muted hover:bg-surface hover:text-ink"
        >
          <X className="h-4 w-4" />
        </button>
      </header>
      <Tabs.Root
        value={tab}
        onValueChange={(next) => {
          setTab(next);
          if (next !== "details") {
            setEditing(false);
          }
        }}
        className="flex min-h-0 flex-1 flex-col"
      >
        <Tabs.List className="mt-3 flex gap-4 border-b border-line px-4">
          <Tabs.Trigger value="details" className={TAB_CLASSES}>
            Details
          </Tabs.Trigger>
          <Tabs.Trigger value="notes" className={TAB_CLASSES}>
            Notes{item.notes.length > 0 && ` (${item.notes.length})`}
          </Tabs.Trigger>
          <Tabs.Trigger value="related" className={TAB_CLASSES}>
            Related ({props.related.length})
          </Tabs.Trigger>
        </Tabs.List>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <Tabs.Content value="details">
            <Details {...props} editing={editing} onEditorClose={() => setEditing(false)} />
          </Tabs.Content>
          <Tabs.Content value="notes">
            <Notes item={item} filing={props.filing} draft={props.noteDraft} />
          </Tabs.Content>
          <Tabs.Content value="related">
            <RelatedList
              related={props.related}
              collections={props.collections}
              onSelect={props.onSelectItem}
            />
          </Tabs.Content>
        </div>
      </Tabs.Root>
      <footer className="space-y-2 border-t border-line px-4 py-3">
        <SendNotice attempt={send.attempt} />
        <div className="flex gap-2">
          <button
            type="button"
            onClick={onOpenReader}
            className="inline-flex items-center gap-2 rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700"
          >
            <BookOpen className="h-4 w-4" /> Open
          </button>
          <div className="inline-flex rounded-md border border-line">
            <button
              type="button"
              onClick={() => send.onSend(finishesPdfOnly ? "pdf_only" : "item")}
              disabled={sending || inZotero}
              className="inline-flex items-center gap-2 rounded-l-md px-3 py-1.5 text-sm font-medium hover:bg-surface disabled:opacity-60"
            >
              {sending ? (
                <LoaderCircle aria-hidden className="h-4 w-4 animate-spin text-accent" />
              ) : (
                <Send className="h-4 w-4" />
              )}
              {inZotero ? "In Zotero" : sendLabel}
            </button>
            <DropdownMenu.Root>
              <DropdownMenu.Trigger
                aria-label="Other sends"
                disabled={sending || inZotero || finishesPdfOnly}
                className="inline-flex items-center rounded-r-md border-l border-line px-1.5 hover:bg-surface disabled:opacity-60"
              >
                <ChevronDown aria-hidden className="h-4 w-4" />
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  align="end"
                  sideOffset={4}
                  className="z-50 min-w-52 rounded-lg border border-line bg-panel p-1 text-sm shadow-lg"
                >
                  <DropdownMenu.Item
                    onSelect={() => send.onSend("extracted")}
                    className={SEND_MENU_ITEM}
                  >
                    Send to Zotero and Extract
                  </DropdownMenu.Item>
                  <DropdownMenu.Item
                    onSelect={() => send.onSend("pdf_only")}
                    className={SEND_MENU_ITEM}
                  >
                    Send PDF Only to Zotero
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>
        </div>
      </footer>
    </aside>
  );
}
