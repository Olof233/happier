import { Linking, Platform } from 'react-native';
import { isTauriDesktop } from '@/utils/platform/tauri';

const SAFE_EXTERNAL_URL_SCHEME_PATTERN = /^(https?:\/\/|mailto:)/i;

export async function openExternalUrl(
  url: string,
  opts?: Readonly<{ platformOS?: string }>,
): Promise<boolean> {
  const normalized = String(url ?? '').trim();
  if (!SAFE_EXTERNAL_URL_SCHEME_PATTERN.test(normalized)) return false;

  const platformOS = String(opts?.platformOS ?? Platform.OS ?? '').toLowerCase();
  if (platformOS === 'web' && isTauriDesktop()) {
    // Local desktop builds do not ship a remote URL opener and never navigate to remote links
    // implicitly. Callers keep their local UI intact; the request is refused without side effects.
    return false;
  }
  if (platformOS === 'web') {
    try {
      const openFn = (globalThis as unknown as { open?: unknown }).open;
      if (typeof openFn === 'function') {
        (openFn as (url: string, target?: string, features?: string) => unknown)(
          normalized,
          '_blank',
          'noopener,noreferrer',
        );
        return true;
      }
    } catch {
      // fall through
    }
  }

  try {
    await Linking.openURL(normalized);
    return true;
  } catch {
    return false;
  }
}
