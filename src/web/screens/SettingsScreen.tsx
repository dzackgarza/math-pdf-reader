import { FolderOpen, LoaderCircle } from "lucide-react";
import { type ReactNode, useState } from "react";
import {
  type Preferences,
  type Settings,
  THEMES,
  type Theme,
  ThemeSchema,
} from "../../contract/library";
import { type ActionFailure, type ActionRejection, actionFailure } from "../actionFailure";
import { appBuildSentence } from "../appBuild";
import Switch from "../components/Switch";
import { showInFolder } from "../desktop";
import {
  keybindings,
  resetKeybindings,
  SHORTCUT_ACTIONS,
  type ShortcutAction,
  saveKeybinding,
  shortcutFromEvent,
  shortcutLabel,
} from "../keyboardShortcuts";
import type { BucketStatus, StatusRead } from "../useBucketStatus";

const THEME_LABELS: Record<Theme, string> = {
  system: "Match the system",
  light: "Light",
  dark: "Dark",
};

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-4 border-b border-line py-3">
      <dt className="w-32 shrink-0 text-muted">{label}</dt>
      <dd className="flex min-w-0 flex-1 items-center gap-2">{children}</dd>
    </div>
  );
}

function LibraryFolder({
  settings,
  onFailure,
}: {
  settings: Settings;
  onFailure: (failure: ActionFailure) => void;
}) {
  const reveal = showInFolder();
  return (
    <>
      <span className="min-w-0 truncate font-mono text-xs" title={settings.root}>
        {settings.root}
      </span>
      {reveal !== null && (
        <button
          type="button"
          aria-label="Show in folder"
          title="Show in folder"
          onClick={() => {
            reveal(settings.root).then(
              () => undefined,
              (rejection: ActionRejection) => {
                const failure = actionFailure(rejection);
                console.error(`Show in folder: ${failure.message}`);
                onFailure(failure);
              },
            );
          }}
          className="rounded p-1 text-muted hover:bg-surface hover:text-ink"
        >
          <FolderOpen className="h-4 w-4" />
        </button>
      )}
    </>
  );
}

function Reported({
  read,
  value,
}: {
  read: StatusRead;
  value: (status: BucketStatus) => ReactNode;
}) {
  switch (read.kind) {
    case "checking":
      return <LoaderCircle aria-label="Checking" className="h-4 w-4 animate-spin text-muted" />;
    case "failed":
      return (
        <span role="alert" className="text-danger">
          Math PDF Reader's status could not be read: {read.message}
        </span>
      );
    case "read":
      return value(read.status);
  }
}

function extensionBuild(version: string | null): string {
  return version ?? "None: Math PDF Reader offers no build of this extension";
}

function Keybindings() {
  const [bindings, setBindings] = useState(keybindings);
  const [recording, setRecording] = useState<ShortcutAction | null>(null);
  const [error, setError] = useState("");
  return (
    <div className="mt-6 max-w-2xl text-sm">
      <div className="mb-2 flex items-center justify-between">
        <h2 className="font-semibold">Keybindings</h2>
        <button
          type="button"
          className="text-accent hover:underline"
          onClick={() => {
            resetKeybindings();
            setBindings(keybindings());
            setRecording(null);
            setError("");
          }}
        >
          Reset defaults
        </button>
      </div>
      <p className="mb-3 text-muted">Select a command, then press its new key combination.</p>
      {SHORTCUT_ACTIONS.map(({ action, label }) => (
        <div
          key={action}
          className="flex items-center justify-between gap-4 border-b border-line py-2"
        >
          <span>{label}</span>
          <button
            type="button"
            data-keybinding-recorder={recording === action ? "true" : undefined}
            className="min-w-28 rounded-md border border-line bg-panel px-2 py-1 text-ink focus-visible:ring-2 focus-visible:ring-accent"
            onClick={() => {
              setRecording(action);
              setError("");
            }}
            onBlur={() => setRecording(null)}
            onKeyDown={(event) => {
              if (recording === action) {
                event.preventDefault();
                event.stopPropagation();
                if (event.key === "Escape") {
                  setRecording(null);
                  return;
                }
                const shortcut = shortcutFromEvent(event.nativeEvent);
                if (shortcut !== null) {
                  try {
                    saveKeybinding(action, shortcut);
                    setBindings(keybindings());
                    setRecording(null);
                    setError("");
                  } catch (failure) {
                    const message = failure instanceof Error ? failure.message : String(failure);
                    console.error(`Save shortcut: ${message}`);
                    setError(message);
                  }
                }
              }
            }}
          >
            {recording === action ? "Press keys…" : shortcutLabel(bindings[action])}
          </button>
        </div>
      ))}
      {error && (
        <p role="alert" className="mt-2 text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

export default function SettingsScreen({
  read,
  onFailure,
  preferences,
  onPreferences,
}: {
  read: StatusRead;
  onFailure: (failure: ActionFailure) => void;
  preferences: Preferences;
  onPreferences: (update: Partial<Preferences>) => void;
}) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
      <dl className="max-w-2xl text-sm">
        <Row label="Library folder">
          <Reported
            read={read}
            value={(status) => <LibraryFolder settings={status.settings} onFailure={onFailure} />}
          />
        </Row>
        <Row label="Reader">
          <Switch
            label="Open the outline when a PDF opens"
            on={preferences.outlineOnOpen}
            onChange={(outlineOnOpen) => onPreferences({ outlineOnOpen })}
          />
          <span>Open the outline when a PDF opens</span>
        </Row>
        <Row label="Night mode">
          <Switch
            label="Show the PDF's pages in dark colours when the theme is dark"
            on={preferences.readerNightMode}
            onChange={(readerNightMode) => onPreferences({ readerNightMode })}
          />
          <span>Show the PDF's pages in dark colours when the theme is dark</span>
        </Row>
        <Row label="Theme">
          <select
            aria-label="Theme"
            value={preferences.theme}
            onChange={(event) => onPreferences({ theme: ThemeSchema.parse(event.target.value) })}
            className="rounded-md border border-line bg-panel px-2 py-1 text-ink"
          >
            {THEMES.map((theme) => (
              <option key={theme} value={theme}>
                {THEME_LABELS[theme]}
              </option>
            ))}
          </select>
        </Row>
        <Row label="Version">
          <Reported read={read} value={(status) => status.service.version} />
        </Row>
        <Row label="App build">
          <Reported read={read} value={(status) => appBuildSentence(status.appBuild)} />
        </Row>
        <Row label="Chrome extension">
          <Reported read={read} value={(status) => extensionBuild(status.extensions.chrome)} />
        </Row>
        <Row label="Firefox extension">
          <Reported read={read} value={(status) => extensionBuild(status.extensions.firefox)} />
        </Row>
      </dl>
      <Keybindings />
    </div>
  );
}
