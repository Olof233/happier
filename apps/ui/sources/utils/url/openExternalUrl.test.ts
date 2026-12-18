import { describe, expect, it, vi } from 'vitest';

const openUrlSpy = vi.fn(async (_url: string) => {});
const tauriInvokeSpy = vi.fn(async (_command: string, _args?: Record<string, unknown>) => {});
const tauriState = vi.hoisted(() => ({ isDesktop: false }));

vi.mock('@/utils/platform/tauri', () => ({
  isTauriDesktop: () => tauriState.isDesktop,
  invokeTauri: (...args: [string, Record<string, unknown>?]) => tauriInvokeSpy(...args),
}));

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock(
        {
                    Platform: {
                        OS: 'ios',
                    },
                    Linking: {
                        openURL: openUrlSpy,
                    },
                }
    );
});

describe('openExternalUrl', () => {
  it('refuses web links on local Tauri desktop without an opener plugin or webview fallback', async () => {
    tauriState.isDesktop = true;
    tauriInvokeSpy.mockClear();
    openUrlSpy.mockClear();
    const openSpy = vi.fn();
    const prev = (globalThis as any).open;
    (globalThis as any).open = openSpy;
    const { openExternalUrl } = await import('./openExternalUrl');
    try {
      await expect(openExternalUrl('https://example.com', { platformOS: 'web' })).resolves.toBe(false);
      expect(tauriInvokeSpy).not.toHaveBeenCalledWith('plugin:opener|open_url', expect.anything());
      expect(openSpy).not.toHaveBeenCalled();
      expect(openUrlSpy).not.toHaveBeenCalled();
    } finally {
      (globalThis as any).open = prev;
      tauriState.isDesktop = false;
    }
  });
  it('uses Linking.openURL on native', async () => {
    openUrlSpy.mockClear();
    const { openExternalUrl } = await import('./openExternalUrl');
    await openExternalUrl('https://example.com');
    expect(openUrlSpy).toHaveBeenCalledWith('https://example.com');
  });

  it('allows mailto links through the shared external-url flow', async () => {
    openUrlSpy.mockClear();
    const { openExternalUrl } = await import('./openExternalUrl');

    await openExternalUrl('mailto:person@example.com');

    expect(openUrlSpy).toHaveBeenCalledWith('mailto:person@example.com');
  });

  it('uses window.open on web when available', async () => {
    openUrlSpy.mockClear();
    const { openExternalUrl } = await import('./openExternalUrl');
    const prev = (globalThis as any).open;
    const openSpy = vi.fn();
    (globalThis as any).open = openSpy;
    try {
      await openExternalUrl('https://example.com', { platformOS: 'web' });
      expect(openSpy).toHaveBeenCalled();
      expect(openUrlSpy).not.toHaveBeenCalled();
    } finally {
      (globalThis as any).open = prev;
    }
  });

  it('rejects unsafe schemes', async () => {
    openUrlSpy.mockClear();
    const { openExternalUrl } = await import('./openExternalUrl');

    await expect(openExternalUrl('javascript:alert(1)')).resolves.toBe(false);
    expect(openUrlSpy).not.toHaveBeenCalled();
  });
});
