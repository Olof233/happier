import { normalizeAppPath } from './frontmostApp';
import { FocusWatch } from './focusWatch';
import type { SessionState, SourceConfig } from './types';

export type SourceFocusTrackerOptions = Readonly<{
  enabled: boolean;
  nowMs?: () => number;
  frontmostApplicationPath?: () => Promise<string | undefined>;
  resolveApplicationPath: (source: SourceConfig) => Promise<string | undefined>;
}>;

const FOCUS_ADAPTERS = new Set(['opencode', 'codex']);

/**
 * Mirrors the legacy desktop focus read model: a result is only considered watched when its
 * source application stayed in front for the entire run. Focus is sampled only while a tracked
 * run is active, and never for background/hidden automation where the helper supplies no probe.
 */
export class SourceFocusTracker {
  private watch = new FocusWatch();
  private readonly appPaths = new Map<string, { path?: string; at: number }>();
  private frontApp: { path?: string; at: number } = { at: 0 };
  private frontReading = false;
  private disposed = false;

  constructor(private readonly options: SourceFocusTrackerOptions) {}

  private nowMs(): number {
    return (this.options.nowMs ?? Date.now)();
  }

  private refreshFrontApp(): void {
    const now = this.nowMs();
    if (this.frontReading || now - this.frontApp.at < 900) return;
    const frontmost = this.options.frontmostApplicationPath;
    if (!frontmost) return;
    this.frontReading = true;
    void frontmost().then((path) => {
      if (!this.disposed) this.frontApp = { path, at: this.nowMs() };
    }).catch(() => undefined).finally(() => {
      this.frontReading = false;
    });
  }

  private sourceAppPath(source: SourceConfig): string | undefined {
    const now = this.nowMs();
    const cached = this.appPaths.get(source.id);
    if (!cached || now - cached.at > 60_000) {
      const entry = { path: cached?.path, at: now };
      this.appPaths.set(source.id, entry);
      void this.options.resolveApplicationPath(source).then((appPath) => {
        if (this.disposed) return;
        const current = this.appPaths.get(source.id);
        if (!current || current.at !== entry.at) return;
        current.path = appPath ? normalizeAppPath(appPath) : undefined;
      }).catch(() => undefined);
    }
    return cached?.path;
  }

  private sourceInFront(session: SessionState, sources: readonly SourceConfig[]): boolean | undefined {
    if (!this.options.enabled || this.disposed) return undefined;
    const source = sources.find((item) => item.id === session.sourceId && item.enabled);
    if (!source || !FOCUS_ADAPTERS.has(source.adapter)) return false;
    const appPath = this.sourceAppPath(source);
    const now = this.nowMs();
    if (!appPath || now - this.frontApp.at > 2500) return undefined;
    return this.frontApp.path === appPath;
  }

  observe(
    sessions: readonly SessionState[],
    sources: readonly SourceConfig[],
    archives: Readonly<Record<string, boolean>> = {},
  ): SessionState[] {
    if (!this.options.enabled || this.disposed) return [];
    const candidates = sessions.filter((session) => (
      !Object.hasOwn(archives, session.id)
      && !archives[session.id]
      && sources.some((source) => source.id === session.sourceId && source.enabled && FOCUS_ADAPTERS.has(source.adapter))
    ));
    const watched = this.watch.observe(candidates, (session) => this.sourceInFront(session, sources));
    if (this.watch.active) this.refreshFrontApp();
    return watched;
  }

  interrupt(): void {
    this.watch.interrupt();
  }

  reset(): void {
    this.watch = new FocusWatch();
    this.appPaths.clear();
    this.frontApp = { at: 0 };
  }

  dispose(): void {
    this.disposed = true;
    this.watch = new FocusWatch();
    this.appPaths.clear();
  }
}
