import { beforeEach, describe, expect, it, vi } from 'vitest';

const readCredentialsMock = vi.hoisted(() => vi.fn(async () => {
  throw new Error('local runtime must not read account credentials');
}));
vi.mock('@/persistence', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/persistence')>();
  return {
    ...actual,
    readCredentials: readCredentialsMock,
  };
});

const getExecutionRunBackendDescriptorMock = vi.hoisted(() => vi.fn());

vi.mock('@/agent/executionRuns/registry/executionRunBackendRegistry', () => ({
  getExecutionRunBackendDescriptor: getExecutionRunBackendDescriptorMock,
}));

function createStubBackend() {
  return {
    startSession: vi.fn(async () => ({ sessionId: 'local-session-1' })),
    sendPrompt: vi.fn(async () => undefined),
    cancel: vi.fn(async () => undefined),
    onMessage: vi.fn(),
    dispose: vi.fn(async () => undefined),
    waitForResponseComplete: vi.fn(async () => undefined),
  };
}

describe('createExecutionRunBackend (desktop local runtime)', () => {
  let capturedFactoryOptions: Record<string, any> | null = null;

  beforeEach(() => {
    capturedFactoryOptions = null;
    readCredentialsMock.mockClear();
    getExecutionRunBackendDescriptorMock.mockReset();
    getExecutionRunBackendDescriptorMock.mockReturnValue({
      factory: vi.fn((options: Record<string, any>) => {
        capturedFactoryOptions = options;
        return createStubBackend();
      }),
    });
  });

  it('keeps every native permission interactive and never reads credentials or Happier MCP context', async () => {
    const { createExecutionRunBackend } = await import('./createExecutionRunBackend');
    const interactiveHandler = {
      handleToolCall: vi.fn(async () => ({ decision: 'approved' as const })),
    };
    const backend = createExecutionRunBackend({
      cwd: '/synthetic/work',
      backendId: 'codex',
      permissionMode: 'default',
      nativePermissions: true,
      localRuntime: true,
      runtimeEnv: {
        PATH: '/synthetic/bin:/usr/bin',
        HAPPIER_LOCAL_CHAT_NO_RUNTIME_DOWNLOAD: '1',
      },
      accountSettings: {},
      resolveMcpServers: async () => ({}),
      interactivePermissionHandler: interactiveHandler,
      start: null,
    });
    expect(backend).toBeTruthy();
    expect(capturedFactoryOptions).not.toBeNull();
    expect(capturedFactoryOptions!.nativePermissions).toBe(true);
    expect(capturedFactoryOptions!.isolation).toEqual({
      env: expect.objectContaining({
        PATH: '/synthetic/bin:/usr/bin',
        HAPPIER_LOCAL_CHAT_NO_RUNTIME_DOWNLOAD: '1',
      }),
    });
    const permissionHandler = capturedFactoryOptions!.permissionHandler;
    expect(permissionHandler.getImmediateDecision).toBeUndefined();
    await expect(permissionHandler.handleToolCall('read-1', 'read', { file_path: 'README.md' }))
      .resolves.toEqual({ decision: 'approved' });
    expect(interactiveHandler.handleToolCall).toHaveBeenCalledWith(
      'read-1',
      'read',
      { file_path: 'README.md' },
      undefined,
    );
    await expect(capturedFactoryOptions!.resolveMcpServers()).resolves.toEqual({});
    expect(readCredentialsMock).not.toHaveBeenCalled();
  });
});
