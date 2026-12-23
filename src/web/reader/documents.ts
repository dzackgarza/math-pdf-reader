import { useCallback, useEffect } from "react";
import {
  type BucketItem,
  LibraryPayloadSchema,
  type Preferences,
  type SavedTab,
} from "../../contract/library";
import { request, requestError } from "../useLibraryApi";
import {
  DocumentStorage,
  entityTag,
  pdfEdition,
  type Position,
  viewerZoom,
} from "./documentStorage";
import {
  type Capabilities,
  type OpenAt,
  type Opening,
  openTab,
  type PageAsked,
  type PaperTab,
  type ReaderControl,
  type ReaderHost,
  type SleepingTab,
  type TabState,
  tabOf,
} from "./readerHost";

const AWAKE_READERS = 5;

type Loaded = {
  item: BucketItem;
  preferences: Preferences;
  bytes: ArrayBuffer;
  tag: string;
  edition: BucketItem["provenance"];
};

async function load(key: string): Promise<Loaded> {
  const library = await request(LibraryPayloadSchema, "GET", "/api/library");
  const item = library.items.find((candidate) => candidate.id === key);
  if (item === undefined) {
    throw new Error(`the library holds no PDF ${key}`);
  }
  const response = await fetch(`/pdf/${encodeURIComponent(key)}.pdf`);
  if (!response.ok) {
    throw await requestError(response);
  }
  return {
    item,
    preferences: library.preferences,
    bytes: await response.arrayBuffer(),
    tag: entityTag(response),
    edition: pdfEdition(response),
  };
}

type Context = {
  host: ReaderHost;
  caps: () => Capabilities;
  changed: () => void;
  placeOf: (key: string) => Position;
  setNightMode: (on: boolean) => void;
};

function isCurrent(host: ReaderHost, tab: PaperTab, opening: Opening): boolean {
  const { state } = tab;
  return (
    host.tabs.includes(tab) &&
    (state.status === "loading" || state.status === "open") &&
    state.opening === opening
  );
}

function openTabs(host: ReaderHost) {
  return host.tabs.flatMap(({ state }) => (state.status === "open" ? [state] : []));
}

function drowsy(host: ReaderHost): PaperTab[] {
  const shown = host.tabs.flatMap((tab) =>
    tab.state.status === "open" && tab.state.lastShown !== null
      ? [{ tab, lastShown: tab.state.lastShown }]
      : [],
  );
  return shown
    .sort((a, b) => b.lastShown - a.lastShown)
    .slice(AWAKE_READERS)
    .map(({ tab }) => tab);
}

function documentGone(documents: Capabilities["documents"], key: string): Promise<void> {
  return new Promise((resolve) => {
    if (!documents.isDocumentOpen(key)) {
      resolve();
      return;
    }
    const stop = documents.onDocumentClosed(() => {
      if (!documents.isDocumentOpen(key)) {
        stop();
        resolve();
      }
    });
  });
}

function closeDocument({ host, caps, changed }: Context, key: string) {
  caps()
    .documents.closeDocument(key)
    .toPromise()
    .catch((error: Error) => {
      const waiting = tabOf(host, key);
      if (waiting?.state.status === "loading") {
        waiting.state = {
          status: "failed",
          opening: waiting.state.opening,
          message: error.message,
        };
        changed();
      }
      throw new Error(`Close the PDF ${key}: ${error.message}`, { cause: error });
    });
}

function shownAfter(host: ReaderHost, tab: PaperTab): PaperTab | undefined {
  const others = host.tabs.filter((other) => other !== tab);
  return host.focus === tab.key
    ? others[Math.min(host.tabs.indexOf(tab), others.length - 1)]
    : others.find((other) => other.key === host.focus);
}

function documentHeld(documents: Capabilities["documents"], key: string, state: TabState): boolean {
  return state.status === "open"
    ? state.opening.documentLoaded
    : documents.getDocumentState(key)?.status === "error";
}

function releaseDocument(
  context: Context,
  key: string,
  state: TabState,
  next: PaperTab | undefined,
) {
  if (state.status !== "open" && state.status !== "failed") {
    return;
  }
  const { documents } = context.caps();
  if (state.status === "open") {
    state.storage.dispose();
  }
  if (next?.state.status === "open") {
    documents.setActiveDocument(next.key);
  }
  if (documentHeld(documents, key, state)) {
    closeDocument(context, key);
  }
}

function placeAmongDocuments(host: ReaderHost, order: string[], tab: PaperTab): number {
  const later = new Set(
    host.tabs
      .slice(host.tabs.indexOf(tab) + 1)
      .flatMap(({ key, state }) => (state.status === "open" ? [key] : [])),
  );
  const next = order.findIndex((key) => later.has(key));
  return next === -1 ? order.length : next;
}

function placeAsked(at: PageAsked | undefined): OpenAt {
  if (at === undefined) {
    return null;
  }
  return typeof at === "number" ? { page: at } : at;
}

async function openLoaded(
  context: Context,
  tab: PaperTab,
  opening: Opening,
  loaded: Loaded,
): Promise<void> {
  const { host, changed } = context;
  const { key } = tab;
  const { documents, exporter, annotations } = context.caps();
  await documentGone(documents, key);
  if (!isCurrent(host, tab, opening)) {
    return;
  }
  const storage = new DocumentStorage(
    key,
    loaded.tag,
    loaded.edition,
    () => exporter.forDocument(key).saveAsCopy().toPromise(),
    async () => {
      const scope = annotations.forDocument(key);
      console.info("reader annotation commit", {
        key,
        stage: "start",
        pending: scope.getState().hasPendingChanges,
      });
      await scope.commit().toPromise();
      console.info("reader annotation commit", {
        key,
        stage: "task-resolved",
        pending: scope.getState().hasPendingChanges,
      });
      await new Promise<void>((resolve) => {
        if (!scope.getState().hasPendingChanges) {
          resolve();
          return;
        }
        const stop = scope.onStateChange((state) => {
          console.info("reader annotation state", {
            key,
            pending: state.hasPendingChanges,
          });
          if (!state.hasPendingChanges) {
            stop();
            resolve();
          }
        });
      });
      console.info("reader annotation commit", { key, stage: "complete" });
    },
    changed,
  );
  tab.state = {
    status: "open",
    opening,
    storage,
    item: loaded.item,
    preferences: loaded.preferences,
    laidOut: false,
    parked: null,
    lastShown: null,
  };
  if (host.nightMode !== loaded.preferences.readerNightMode) {
    host.nightMode = loaded.preferences.readerNightMode;
    context.setNightMode(host.nightMode);
  }
  console.info("reader document open", { key, stage: "opening" });
  const place = placeAmongDocuments(host, documents.getDocumentOrder(), tab);
  const requested = documents.openDocumentBuffer({
    buffer: loaded.bytes,
    name: `${key}.pdf`,
    documentId: key,
    autoActivate: host.focus === key,
  });
  documents.moveDocument(key, place);
  const response = await requested.toPromise();
  if (response.documentId !== key) {
    throw new Error(`EmbedPDF opened ${key} as document ${response.documentId}`);
  }
  console.info("reader document open", { key, stage: "waiting-for-task" });
  try {
    await response.task.toPromise();
  } finally {
    opening.documentLoaded = true;
    if (!isCurrent(host, tab, opening)) {
      closeDocument(context, key);
    }
  }
  console.info("reader document open", { key, stage: "complete" });
  changed();
}

export function useDocuments(context: Context) {
  const { host, caps, changed, placeOf } = context;

  const begin = useCallback(
    (tab: PaperTab, at: OpenAt) => {
      const { key } = tab;
      const opening: Opening = { at, documentLoaded: false };
      tab.state = { status: "loading", opening };
      host.focus = key;
      changed();
      const ready = new Promise<void>((resolve) =>
        host.caps === null ? host.whenReady.push(resolve) : resolve(),
      );
      console.info("reader document requested", { key });
      ready
        .then(() => load(key))
        .then((loaded) => openLoaded(context, tab, opening, loaded))
        .catch((error: Error) => {
          console.error(`The PDF ${key} could not be opened: ${error.message}`);
          if (!isCurrent(host, tab, opening)) {
            return;
          }
          if (tab.state.status === "open") {
            tab.state.storage.dispose();
          }
          tab.state = { status: "failed", opening, message: error.message };
          changed();
        });
    },
    [host, changed, context],
  );

  const show = useCallback(
    (tab: PaperTab, asked: OpenAt) => {
      const { state } = tab;
      if (state.status === "sleeping") {
        const slept = state.at !== null && "position" in state.at;
        begin(tab, slept ? state.at : (asked ?? state.at));
        return;
      }
      host.focus = tab.key;
      if (state.status === "open") {
        caps().documents.setActiveDocument(tab.key);
      }
      changed();
    },
    [host, caps, changed, begin],
  );

  const activate = useCallback(
    (key: string) => {
      const tab = tabOf(host, key);
      if (tab === undefined) {
        throw new Error(`the reader holds no PDF ${key}`);
      }
      show(tab, null);
    },
    [host, show],
  );

  const open = useCallback(
    (key: string, title: string, at?: PageAsked) => {
      let tab = tabOf(host, key);
      if (tab === undefined) {
        tab = { key, title, state: { status: "sleeping", at: null } };
        host.tabs.push(tab);
      }
      tab.title = title;
      show(tab, placeAsked(at));
    },
    [host, show],
  );

  const leave = useCallback(
    (tab: PaperTab, sleeping: SleepingTab | null) => {
      const { key, state } = tab;
      const next = shownAfter(host, tab);
      if (sleeping === null) {
        host.tabs = host.tabs.filter((other) => other !== tab);
      } else {
        tab.state = sleeping;
      }
      host.focus = next === undefined ? null : next.key;
      releaseDocument(context, key, state, next);
      changed();
      if (next?.state.status === "sleeping") {
        show(next, null);
      }
    },
    [host, changed, show, context],
  );

  const placeKept = useCallback(
    (tab: PaperTab): OpenAt => {
      const { state } = tab;
      switch (state.status) {
        case "sleeping":
          return state.at;
        case "loading":
        case "failed":
          return state.opening.at;
        case "open":
          return state.laidOut ? { position: placeOf(tab.key) } : state.opening.at;
      }
    },
    [placeOf],
  );

  const sleepReader = useCallback(
    async (key: string, automatic: boolean) => {
      const tab = tabOf(host, key);
      const state = openTab(host, key);
      if (tab === undefined || state === null) {
        return;
      }
      await state.storage.settle();
      if (automatic && !drowsy(host).includes(tab)) {
        return;
      }
      if (!host.tabs.includes(tab) || tab.state !== state) {
        return;
      }
      leave(tab, { status: "sleeping", at: placeKept(tab) });
    },
    [host, placeKept, leave],
  );

  const sleepDrowsy = useCallback(() => {
    for (const { key } of drowsy(host)) {
      sleepReader(key, true).catch((error: Error) =>
        console.error(`Sleep reader ${key}: ${error.message}`),
      );
    }
  }, [host, sleepReader]);

  const discard = useCallback(
    (key: string) => {
      const tab = tabOf(host, key);
      if (tab !== undefined) {
        leave(tab, null);
      }
    },
    [host, leave],
  );

  const close = useCallback(
    async (key: string) => {
      console.info("reader document close", { key, stage: "settling" });
      const tab = tabOf(host, key);
      await openTab(host, key)?.storage.settle();
      const held = tab !== undefined && host.tabs.includes(tab);
      console.info("reader document close", { key, stage: "settled", held });
      if (held) {
        leave(tab, null);
        console.info("reader document close", { key, stage: "removed" });
      }
    },
    [host, leave],
  );

  const reload = useCallback(
    (key: string) => {
      const tab = tabOf(host, key);
      if (tab === undefined) {
        throw new Error(`the reader holds no PDF ${key}`);
      }
      host.focus = null;
      leave(tab, { status: "sleeping", at: placeKept(tab) });
      show(tab, null);
    },
    [host, leave, placeKept, show],
  );

  const saved = useCallback(
    (): SavedTab[] =>
      host.tabs.map((tab) => {
        const at = placeKept(tab);
        return {
          key: tab.key,
          title: tab.title,
          position: at !== null && "position" in at ? at.position : null,
        };
      }),
    [host, placeKept],
  );

  const restore = useCallback(
    (tabs: SavedTab[]) => {
      for (const { key, title, position } of tabs) {
        if (tabOf(host, key) !== undefined) {
          continue;
        }
        const at: OpenAt =
          position === null
            ? null
            : { position: { ...position, zoom: viewerZoom(position.zoom) } };
        host.tabs.push({ key, title, state: { status: "sleeping", at } });
      }
      changed();
    },
    [host, changed],
  );

  return { activate, open, sleepReader, sleepDrowsy, close, discard, reload, saved, restore };
}

export function useControl(
  onControl: (control: ReaderControl) => void,
  host: ReaderHost,
  changed: () => void,
  documents: ReturnType<typeof useDocuments>,
) {
  const { open, activate, close, discard, sleepReader, saved, restore } = documents;
  useEffect(() => {
    onControl({
      open,
      activate,
      close,
      discard,
      sleep: (key) => sleepReader(key, false),
      retitle: (key, title) => {
        const tab = tabOf(host, key);
        if (tab !== undefined) {
          tab.title = title;
          changed();
        }
      },
      settleAll: async () => {
        await Promise.all(openTabs(host).map(({ storage }) => storage.settle()));
      },
      saved,
      restore,
    });
  }, [onControl, open, activate, close, discard, sleepReader, saved, restore, changed, host]);

  useEffect(() => {
    const leaving = (event: BeforeUnloadEvent) => {
      if (openTabs(host).some(({ storage }) => storage.unsaved())) {
        event.preventDefault();
      }
    };
    const hidden = () => {
      for (const { storage } of openTabs(host)) {
        storage.leaving();
      }
    };
    window.addEventListener("beforeunload", leaving);
    window.addEventListener("pagehide", hidden);
    return () => {
      window.removeEventListener("beforeunload", leaving);
      window.removeEventListener("pagehide", hidden);
    };
  }, [host]);
}

export function useReadingInput(
  shown: boolean,
  activeStorage: () => DocumentStorage | null,
  isShown: (key: string) => boolean,
  scopeShortcuts: () => void,
) {
  useEffect(() => {
    const storage = activeStorage();
    if (storage !== null) {
      if (shown) {
        storage.session.start(storage.page, isShown(storage.key));
      } else {
        storage.session.hidden();
      }
    }
    scopeShortcuts();
  }, [shown, activeStorage, isShown, scopeShortcuts]);

  useEffect(() => {
    const changedVisibility = () => {
      const storage = activeStorage();
      if (storage === null) {
        return;
      }
      if (isShown(storage.key)) {
        storage.session.start(storage.page, true);
      } else {
        storage.session.hidden();
      }
    };
    document.addEventListener("visibilitychange", changedVisibility);
    return () =>
      document.removeEventListener("visibilitychange", changedVisibility);
  }, [activeStorage, isShown]);

  const readingInput = useCallback(() => {
    const storage = activeStorage();
    if (storage !== null) {
      storage.session.input(storage.page, isShown(storage.key));
    }
  }, [activeStorage, isShown]);
  useEffect(() => {
    if (!shown) {
      return;
    }
    document.addEventListener("keydown", readingInput);
    return () => document.removeEventListener("keydown", readingInput);
  }, [shown, readingInput]);

  return readingInput;
}
