import { PDFViewer, type PDFViewerRef, type PluginRegistry } from "@embedpdf/react-pdf-viewer";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useReaderCommands } from "./commands";
import type { DocumentStorage } from "./documentStorage";
import { useControl, useDocuments, useReadingInput } from "./documents";
import {
  useAnnotationDelete,
  usePen,
  useSecondaryPress,
  useStylusModeReport,
} from "./pointerInput";
import { usePositions } from "./positions";
import {
  type Capabilities,
  newHost,
  type ReaderControl,
  type ReaderProjection,
  type TabEntry,
} from "./readerHost";
import {
  connectViewer,
  useSearchKeys,
  useViewerTheme,
  VIEWER_DISABLED,
  viewerConfig,
} from "./viewer";

const COPY_SELECTION = "selection-copy-to-clipboard";

function pageSelectionOutsideViewer(): boolean {
  const selection = document.getSelection();
  if (selection === null || selection.isCollapsed || selection.anchorNode === null) {
    return false;
  }
  const anchor =
    selection.anchorNode instanceof Element
      ? selection.anchorNode
      : selection.anchorNode.parentElement;
  return anchor !== null && anchor.closest("embedpdf-container") === null;
}

type ReaderProps = {
  shown: boolean;
  inTab: boolean;
  onControl: (control: ReaderControl) => void;
  onProjection?: (projection: ReaderProjection) => void;
  onPage?: (key: string, page: number) => void;
};

export function Reader({ shown, inTab, onControl, onProjection, onPage }: ReaderProps) {
  const viewerRef = useRef<PDFViewerRef>(null);
  const viewerRoot = useCallback(() => {
    const root = viewerRef.current?.container?.shadowRoot;
    if (root === null || root === undefined) {
      throw new Error("the reader's viewer has no shadow root");
    }
    return root;
  }, []);
  const [nightMode, setNightMode] = useState(false);
  const [, setDrawn] = useState(0);

  const shownRef = useRef(shown);
  shownRef.current = shown;
  const callbacks = useRef({ onProjection, onPage });
  callbacks.current = { onProjection, onPage };

  const host = useRef(newHost()).current;

  const caps = useCallback((): Capabilities => {
    if (host.caps === null) {
      throw new Error("the reader's viewer is not ready");
    }
    return host.caps;
  }, [host]);

  const isShown = useCallback(
    (key: string) =>
      shownRef.current &&
      document.visibilityState === "visible" &&
      host.caps?.documents.getActiveDocumentId() === key,
    [host],
  );

  const storageOf = useCallback(
    (key: string): DocumentStorage | null => {
      const held = host.held.get(key);
      return held?.status === "open" ? held.storage : null;
    },
    [host],
  );

  const activeDocumentId = useCallback(
    (): string | null => (host.caps === null ? null : host.caps.documents.getActiveDocumentId()),
    [host],
  );

  const projection = useCallback((): ReaderProjection => {
    const order = host.caps === null ? [] : host.caps.documents.getDocumentOrder();
    const awake = [
      ...order.filter((key) => host.held.has(key)),
      ...[...host.held.keys()].filter((key) => !order.includes(key)),
    ];
    const tabs: TabEntry[] = awake.map((key) => ({
      key,
      title: host.titles.get(key) ?? key,
      asleep: false,
    }));
    const asleep = [...host.bookmarks.entries()].sort(([, a], [, b]) => a.index - b.index);
    for (const [key, bookmark] of asleep) {
      tabs.splice(Math.min(bookmark.index, tabs.length), 0, {
        key,
        title: bookmark.title,
        asleep: true,
      });
    }
    return { tabs, active: host.focus };
  }, [host]);

  const changed = useCallback(() => {
    setDrawn((previous) => previous + 1);
    callbacks.current.onProjection?.(projection());
  }, [projection]);

  const { positionOf, placeOf, restore, restoreOnceSized, scrollToStart } = usePositions(
    host,
    caps,
  );

  const scopeShortcuts = useCallback(() => {
    const documentId = activeDocumentId();
    if (host.caps === null || documentId === null) {
      return;
    }
    const commands = host.caps.commands;
    if (shownRef.current) {
      commands.setDisabledCategories(
        pageSelectionOutsideViewer() ? [...VIEWER_DISABLED, COPY_SELECTION] : VIEWER_DISABLED,
      );
      return;
    }
    const categories = [...commands.getAllShortcuts().values()].flatMap((id) => {
      const found = commands.resolve(id, documentId).categories;
      if (found === undefined || found.length === 0) {
        throw new Error(`EmbedPDF's shortcut command ${id} has no category to disable`);
      }
      return found;
    });
    commands.setDisabledCategories([...VIEWER_DISABLED, ...categories]);
  }, [host, activeDocumentId]);

  useEffect(() => {
    document.addEventListener("selectionchange", scopeShortcuts);
    return () => document.removeEventListener("selectionchange", scopeShortcuts);
  }, [scopeShortcuts]);

  const documentContext = useMemo(
    () => ({ host, caps, changed, projection, storageOf, placeOf, setNightMode }),
    [host, caps, changed, projection, storageOf, placeOf],
  );
  const documents = useDocuments(documentContext);
  useControl(onControl, host, changed, documents);

  const commandsRef = useReaderCommands({
    host,
    storageOf,
    positionOf,
    restore,
    scopeShortcuts,
    setNightMode,
  });

  const onReady = (registry: PluginRegistry) =>
    connectViewer(registry, {
      host,
      viewerRef,
      viewerRoot,
      shownRef,
      onPage: () => callbacks.current.onPage,
      commandsRef,
      inTab,
      scopeShortcuts,
      restoreOnceSized,
      scrollToStart,
      storageOf,
      positionOf,
      isShown,
      changed,
      sleepDrowsy: documents.sleepDrowsy,
    });

  const activeStorage = useCallback((): DocumentStorage | null => {
    const key = activeDocumentId();
    return key === null ? null : storageOf(key);
  }, [storageOf, activeDocumentId]);

  const readingInput = useReadingInput(shown, activeStorage, isShown, scopeShortcuts);
  useSearchKeys(caps, viewerRoot);
  useSecondaryPress(viewerRef, host);
  useAnnotationDelete(shown, host);
  useStylusModeReport(shown, host);
  usePen(viewerRef, host);
  useViewerTheme(viewerRef, viewerRoot, nightMode);

  const config = useMemo(viewerConfig, []);

  const focus = host.focus;
  const focused = focus === null ? undefined : host.held.get(focus);
  const storage = focused?.status === "open" ? focused.storage : null;

  return (
    <div
      className="relative flex h-full flex-col bg-surface text-ink"
      data-reader-key={focus ?? undefined}
      data-night-mode={nightMode}
      onPointerDown={readingInput}
      onPointerMove={readingInput}
      onWheel={readingInput}
    >
      {storage?.conflict === true && focus !== null && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 border-b border-line bg-panel px-3 py-1.5 text-[0.8125rem] text-danger"
        >
          <span>
            This PDF was saved elsewhere after this reader opened it. The reader shows your copy.
          </span>
          <button
            type="button"
            onClick={() => {
              storage
                .keepMine()
                .catch((error: Error) => {
                  console.error(`Not saved: ${error.message}`);
                  storage.show({ text: `Not saved: ${error.message}`, failed: true });
                });
            }}
            className="h-7 rounded-md border border-line px-2.5 text-ink hover:bg-surface"
          >
            Save my copy over it
          </button>
          <button
            type="button"
            onClick={() => documents.reload(focus)}
            className="h-7 rounded-md border border-line px-2.5 text-ink hover:bg-surface"
          >
            Discard my copy
          </button>
        </div>
      )}
      <div className="relative min-h-0 flex-1">
        <PDFViewer
          ref={viewerRef}
          config={config}
          onReady={onReady}
          className="reader-viewer absolute inset-0"
        />
        {focused !== undefined && focused.status !== "open" && (
          <div className="absolute inset-0 bg-surface">
            {focused.status === "failed" && (
              <p role="alert" className="m-4 text-sm text-danger">
                The PDF could not be opened: {focused.message}
              </p>
            )}
          </div>
        )}
      </div>
      <span
        role="status"
        data-failed={storage?.status?.failed}
        className="pointer-events-none absolute bottom-3 left-3 rounded-md bg-panel/95 px-2.5 py-1 text-xs text-muted shadow empty:hidden data-[failed=true]:text-danger"
      >
        {storage?.status?.text}
      </span>
    </div>
  );
}
