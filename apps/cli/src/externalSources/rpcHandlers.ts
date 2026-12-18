import { resolveCliHappyHomeDir } from '@/utils/path/resolveCliHappyHomeDir';
import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import {
  EXTERNAL_SOURCES_RPC_METHODS,
  ExternalSourcesSnapshotRequestV1Schema,
  ExternalSourcesTakeNoticesRequestV1Schema,
} from '@happier-dev/protocol';

import { defaultExternalSourcesRoot, ExternalSourcesService, type ExternalSourcesServiceDeps } from './service';

export function registerExternalSourcesRpcHandlers(params: Readonly<{
  rpcHandlerManager: RpcHandlerManager;
  root?: string;
  deps?: ExternalSourcesServiceDeps;
}>): ExternalSourcesService {
  const root = params.root
    ?? process.env.HAPPIER_EXTERNAL_SOURCES_ROOT
    ?? defaultExternalSourcesRoot(resolveCliHappyHomeDir(process.env));
  let service!: ExternalSourcesService;
  service = new ExternalSourcesService(root, {
    ...params.deps,
    deliverNotice: params.deps?.deliverNotice ?? ((notice) => service.enqueueNotice(notice)),
  });
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.GET_SNAPSHOT, async (raw: unknown) => {
    if (!ExternalSourcesSnapshotRequestV1Schema.safeParse(raw ?? {}).success) {
      return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
    }
    return await service.getSnapshot();
  });
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.OPEN_SESSION, async (raw: unknown) => (
    await service.openSession(raw)
  ));
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.MARK_READ, async (raw: unknown) => (
    await service.markRead(raw)
  ));
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.MANUAL_END, async (raw: unknown) => (
    await service.manualEnd(raw)
  ));
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.CLEAR_MANUAL_END, async (raw: unknown) => (
    await service.clearManualEnd(raw)
  ));
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.GET_DIAGNOSTICS, async () => (
    await service.getDiagnostics()
  ));
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.EXPORT_DIAGNOSTICS, async (raw: unknown) => (
    await service.exportDiagnostics(raw)
  ));
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.LIST_BACKUPS, async () => (
    await service.listBackups()
  ));
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.RESTORE_BACKUP, async (raw: unknown) => (
    await service.restoreBackup(raw)
  ));
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.SAVE_NOTIFICATIONS, async (raw: unknown) => (
    await service.saveNotifications(raw)
  ));
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.TAKE_NOTICES, async (raw: unknown) => {
    if (!ExternalSourcesTakeNoticesRequestV1Schema.safeParse(raw ?? {}).success) {
      return { ok: false, errorCode: 'invalid_request', error: 'invalid_request' };
    }
    return await service.takeNotices();
  });
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.SAVE_SOURCES, async (raw: unknown) => (
    await service.saveSources(raw)
  ));
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.SAVE_SOURCE_INBOX, async (raw: unknown) => (
    await service.saveSourceInbox(raw)
  ));
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.SAVE_STALE_AFTER, async (raw: unknown) => (
    await service.saveStaleAfter(raw)
  ));
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.SAVE_SOURCE_PROFILE, async (raw: unknown) => (
    await service.saveSourceProfile(raw)
  ));
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.SET_ALIAS, async (raw: unknown) => (
    await service.setAlias(raw)
  ));
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.CHECK_SOURCE, async (raw: unknown) => (
    await service.checkSource(raw)
  ));
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.SET_LAUNCH_APP, async (raw: unknown) => (
    await service.setLaunchApp(raw)
  ));
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.VERIFY_LAUNCH_APP, async (raw: unknown) => (
    await service.verifyLaunchApp(raw)
  ));
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.PREPARE_SESSION_JUMP, async (raw: unknown) => (
    await service.prepareSessionJump(raw)
  ));
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.CONFIRM_SESSION_JUMP, async (raw: unknown) => (
    await service.confirmSessionJump(raw)
  ));
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.EXPORT_SOURCE_CONFIG, async (raw: unknown) => (
    await service.exportSourceConfig(raw)
  ));
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.PREVIEW_LEGACY_MIGRATION, async (raw: unknown) => (
    await service.previewLegacyMigration(raw)
  ));
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.APPLY_LEGACY_MIGRATION, async (raw: unknown) => (
    await service.applyLegacyMigration(raw)
  ));
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.GET_LEGACY_MIGRATION_STATE, async (raw: unknown) => (
    await service.getLegacyMigrationState(raw ?? {})
  ));
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.ROLLBACK_LEGACY_MIGRATION, async (raw: unknown) => (
    await service.rollbackLegacyMigration(raw ?? {})
  ));
  params.rpcHandlerManager.registerHandler(EXTERNAL_SOURCES_RPC_METHODS.MIGRATE_LEGACY_HOOK_CONFIG, async (raw: unknown) => (
    await service.migrateLegacyHookConfig(raw)
  ));
  return service;
}
