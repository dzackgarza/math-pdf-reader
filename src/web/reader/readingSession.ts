import type { z } from "zod";
import { ReadingSessionReportSchema } from "../../contract/library";
import { requestError } from "../useLibraryApi";

const REPORT_EVERY_MS = 30_000;

type Stretch = { page: number; since: number };

export class ReadingSession {
  private readonly id = crypto.randomUUID();
  private readonly openedAt = new Date().toISOString();
  private readonly readMs = new Map<number, number>();
  private stretch: Stretch | null = null;
  private lastInput = Date.now();
  private lastRead: number | null = null;
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(
    private readonly key: string,
    private readonly idleMs: number,
    private readonly minPageMs: number,
    private readonly onFailure: (message: string) => void,
  ) {
    this.timer = setInterval(() => this.sendShowingFailure(), REPORT_EVERY_MS);
  }

  private readingUntil(): number {
    return Math.min(Date.now(), this.lastInput + this.idleMs);
  }

  private stretchMs(): number {
    return this.stretch === null ? 0 : this.readingUntil() - this.stretch.since;
  }

  private endStretch(): void {
    if (this.stretch !== null && this.stretchMs() >= this.minPageMs) {
      const { page } = this.stretch;
      this.readMs.set(page, (this.readMs.get(page) ?? 0) + this.stretchMs());
      this.lastRead = this.readingUntil();
    }
    this.stretch = null;
  }

  start(page: number, shown: boolean): void {
    this.endStretch();
    this.stretch = shown ? { page, since: Date.now() } : null;
  }

  input(page: number, shown: boolean): void {
    if (Date.now() - this.lastInput > this.idleMs) {
      this.endStretch();
      this.lastInput = Date.now();
      this.start(page, shown);
      return;
    }
    this.lastInput = Date.now();
  }

  pageChanged(page: number, shown: boolean): void {
    this.start(page, shown);
    this.sendShowingFailure();
  }

  hidden(): void {
    this.endStretch();
    this.send(true).catch((error: Error) => {
      console.error(`Reading not recorded: ${error.message}`);
      this.onFailure(`Reading not recorded: ${error.message}`);
    });
  }

  private report(): z.infer<typeof ReadingSessionReportSchema> | null {
    const pages = new Map(this.readMs);
    let until = this.lastRead;
    if (this.stretch !== null && this.stretchMs() >= this.minPageMs) {
      const { page } = this.stretch;
      pages.set(page, (pages.get(page) ?? 0) + this.stretchMs());
      until = this.readingUntil();
    }
    if (pages.size === 0 || until === null) {
      return null;
    }
    return ReadingSessionReportSchema.parse({
      id: this.id,
      key: this.key,
      openedAt: this.openedAt,
      lastSeenAt: new Date(until).toISOString(),
      pages: [...pages].map(([page, ms]) => ({ page, seconds: Math.round(ms / 1000) })),
    });
  }

  async send(keepalive: boolean): Promise<void> {
    const report = this.report();
    if (report === null) {
      return;
    }
    const response = await fetch("/api/reading-sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(report),
      keepalive,
    });
    if (!response.ok) {
      throw await requestError(response);
    }
  }

  private sendShowingFailure(): void {
    this.send(false).catch((error: Error) => {
      console.error(`Reading not recorded: ${error.message}`);
      this.onFailure(`Reading not recorded: ${error.message}`);
    });
  }

  async close(): Promise<void> {
    clearInterval(this.timer);
    await this.send(true);
  }
}
