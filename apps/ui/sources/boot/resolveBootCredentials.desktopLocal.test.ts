import { beforeEach, describe, expect, it, vi } from 'vitest';

const getCredentialsMock = vi.hoisted(() => vi.fn(async () => ({ token: 'old-token', secret: 'old-secret' })));
const getCredentialsForServerUrlMock = vi.hoisted(() => vi.fn(async () => ({ token: 'old-token', secret: 'old-secret' })));

vi.mock('@/utils/platform/tauri', () => ({
    isTauriDesktop: () => true,
}));

vi.mock('@/auth/storage/tokenStorage', () => ({
    TokenStorage: {
        getCredentials: () => getCredentialsMock(),
        getCredentialsForServerUrl: () => getCredentialsForServerUrlMock(),
    },
}));

vi.mock('@/sync/domains/server/serverRuntime', () => ({
    getActiveServerSnapshot: () => ({ serverId: 'old-server', serverUrl: 'https://old.example.test' }),
}));

describe('resolveBootCredentials desktop local mode', () => {
    beforeEach(() => {
        getCredentialsMock.mockClear();
        getCredentialsForServerUrlMock.mockClear();
    });

    it('starts unauthenticated without reading stored account credentials', async () => {
        const { resolveBootCredentials } = await import('./resolveBootCredentials');
        await expect(resolveBootCredentials('web')).resolves.toBeNull();
        expect(getCredentialsMock).not.toHaveBeenCalled();
        expect(getCredentialsForServerUrlMock).not.toHaveBeenCalled();
    });
});
