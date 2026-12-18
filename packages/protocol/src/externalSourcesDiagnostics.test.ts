import { describe, expect, it } from 'vitest';

import {
    EXTERNAL_SOURCES_RPC_METHODS,
    ExternalSourcesDiagnosticsResponseV1Schema,
    ExternalSourcesExportDiagnosticsRequestV1Schema,
    ExternalSourcesExportDiagnosticsResponseV1Schema,
} from './externalSources';

describe('external sources diagnostics export protocol', () => {
    it('keeps the preview report additive and accepts an optional preview export token', () => {
        const report = {
            schemaVersion: 1 as const,
            generatedAt: '2026-01-01T00:00:00.000Z',
            version: '1.2.3',
            platform: 'darwin',
            arch: 'arm64',
            sources: [],
            sessions: [],
            counts: {},
            errors: [],
        };
        expect(ExternalSourcesDiagnosticsResponseV1Schema.safeParse({ ok: true, report }).success).toBe(true);
        const withToken = ExternalSourcesDiagnosticsResponseV1Schema.safeParse({
            ok: true,
            report,
            exportToken: 'token-123',
        });
        expect(withToken.success).toBe(true);
        if (withToken.success && withToken.data.ok) expect(withToken.data.exportToken).toBe('token-123');
        expect(ExternalSourcesDiagnosticsResponseV1Schema.safeParse({
            ok: true,
            report,
            exportToken: 'x'.repeat(201),
        }).success).toBe(false);
    });

    it('strictly validates one-time export requests and bounded responses', () => {
        expect(EXTERNAL_SOURCES_RPC_METHODS.EXPORT_DIAGNOSTICS).toBe('externalSources.exportDiagnostics');
        expect(ExternalSourcesExportDiagnosticsRequestV1Schema.safeParse({
            token: 'token-123',
            directory: '/synthetic/exports',
        }).success).toBe(true);
        expect(ExternalSourcesExportDiagnosticsRequestV1Schema.safeParse({
            token: 'token-123',
            directory: '/synthetic/exports',
            extra: true,
        }).success).toBe(false);
        expect(ExternalSourcesExportDiagnosticsRequestV1Schema.safeParse({
            token: '',
            directory: '/synthetic/exports',
        }).success).toBe(false);
        expect(ExternalSourcesExportDiagnosticsResponseV1Schema.safeParse({
            ok: true,
            fileName: 'happier-diagnostics.json',
        }).success).toBe(true);
        expect(ExternalSourcesExportDiagnosticsResponseV1Schema.safeParse({
            ok: false,
            errorCode: 'output_unavailable',
            error: 'Unable to write diagnostics export.',
        }).success).toBe(true);
        expect(ExternalSourcesExportDiagnosticsResponseV1Schema.safeParse({
            ok: false,
            errorCode: 'secret',
            error: 'x',
        }).success).toBe(false);
    });
});
