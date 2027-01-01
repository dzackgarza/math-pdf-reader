const STATE_EVENTS = ["index-export", "zotero", "extraction"];

type Listener = (event: MessageEvent<string>) => void;

let stream: EventSource | null = null;
const listeners = new Map<string, Set<Listener>>();
const latest = new Map<string, MessageEvent<string>>();

function open(): void {
  const opened = new EventSource("/api/events");
  for (const type of STATE_EVENTS) {
    opened.addEventListener(type, (event: MessageEvent<string>) => latest.set(type, event));
  }
  for (const [type, set] of listeners) {
    for (const listener of set) {
      opened.addEventListener(type, listener);
    }
  }
  stream = opened;
}

function close(): void {
  stream?.close();
  stream = null;
  latest.clear();
}

window.addEventListener("pagehide", close);
window.addEventListener("pageshow", (event) => {
  if (event.persisted && listeners.size > 0) {
    open();
  }
});

export function onBucketEvent(type: string, listener: Listener): () => void {
  const set = listeners.get(type) ?? new Set();
  listeners.set(type, set);
  set.add(listener);
  if (stream === null) {
    open();
  } else {
    stream.addEventListener(type, listener);
    const current = latest.get(type);
    if (current !== undefined) {
      listener(current);
    }
  }
  return () => {
    set.delete(listener);
    stream?.removeEventListener(type, listener);
    if (set.size === 0) {
      listeners.delete(type);
    }
    if (listeners.size === 0) {
      close();
    }
  };
}
