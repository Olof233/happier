import type { SourceConfig } from './types';

/** Clean-install presets mirroring the legacy SourcePet source list. They are opt-in until changed. */
export const DEFAULT_EXTERNAL_SOURCE_PRESETS: readonly SourceConfig[] = Object.freeze([
  { id: 'codex', name: 'Codex', color: '#68A879', adapter: 'codex', enabled: false },
  { id: 'claude-code', name: 'Claude Code', color: '#D28B66', adapter: 'claude-code', enabled: false },
  { id: 'claude-cowork', name: 'Claude Cowork', color: '#9A84BC', adapter: 'claude-cowork', enabled: false },
  { id: 'opencode', name: 'OpenCode', color: '#689DC2', adapter: 'opencode', enabled: false },
]);

export function defaultExternalSourcePresetSources(): SourceConfig[] {
  return DEFAULT_EXTERNAL_SOURCE_PRESETS.map((source) => ({ ...source }));
}
