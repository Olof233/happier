import { describe, expect, it } from 'vitest';

import { EXTERNAL_SOURCES_RPC_METHODS } from '@happier-dev/protocol';

import { createRpcHandlerManager } from '../rpc/RpcHandlerManager';
import { registerMachineRpcHandlers } from './rpcHandlers';

describe('registerMachineRpcHandlers external sources boundary', () => {
  it('does not expose local external-source state or outbox over remote machine RPC', () => {
    const rpcHandlerManager = createRpcHandlerManager({
      scopePrefix: '',
      encryptionKey: new Uint8Array(32),
      encryptionVariant: 'legacy',
      encryptionMode: 'plain',
      logger: () => {},
    });
    registerMachineRpcHandlers({
      rpcHandlerManager,
      handlers: {
        spawnSession: async () => ({ type: 'success', sessionId: 'session-1' }),
        stopSession: async () => true,
        requestShutdown: () => {},
      },
    });
    for (const method of Object.values(EXTERNAL_SOURCES_RPC_METHODS)) {
      expect(rpcHandlerManager.hasHandler(method), method).toBe(false);
    }
  });
});
