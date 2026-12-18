import * as React from 'react';
import { StyleSheet } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import {
    resolvePetCompanionTrayItemIdentity,
    type PetCompanionTrayItem,
} from '@/components/pets/activity';
import { toTestIdSafeValue } from '@/utils/ui/toTestIdSafeValue';

vi.mock('react-native', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-native')>();
    return {
        ...actual,
        I18nManager: {
            ...(actual as unknown as { I18nManager?: Record<string, unknown> }).I18nManager,
            isRTL: false,
        },
    };
});

import { PetCompanionActivityTray } from './PetCompanionActivityTray';

const externalItem: PetCompanionTrayItem = {
    id: 'external:codex:native-1',
    dismissKey: 'external:codex:native-1',
    sessionId: 'native-1',
    status: 'review',
    priority: 2,
    title: 'External task',
    subtitle: null,
    activityAtMs: 100,
    expiresAtMs: null,
    actions: { open: true, dismiss: true, quickReply: false },
    origin: 'external',
    sourceId: 'codex',
    sourceName: 'Codex',
    sourceColor: '#68a879',
    unread: true,
    waiting: false,
};

describe('PetCompanionActivityTray external indicators', () => {
    afterEach(() => {
        standardCleanup();
    });

    it('renders source color accent, unread green dot and hides quick reply for read-only external sessions', async () => {
        const screen = await renderScreen(
            <PetCompanionActivityTray
                items={[externalItem]}
                open
                onOpenItem={() => {}}
                onDismissItem={() => {}}
                onQuickReply={() => {}}
            />,
        );

        const item = screen.findByTestId('desktop-pet-overlay-tray-item-native-1');
        expect(item?.props['data-pet-origin']).toBe('external');
        expect(item?.props['data-pet-attention']).toBe('unread');
        expect(item?.props['data-pet-source-id']).toBe('codex');
        expect(item?.props['data-pet-run-id']).toBeUndefined();

        const accent = screen.findByTestId('desktop-pet-overlay-tray-source-accent-native-1');
        expect(StyleSheet.flatten(accent?.props.style)?.backgroundColor).toBe('#68a879');
        const dot = screen.findByTestId('desktop-pet-overlay-tray-unread-dot-native-1');
        expect(StyleSheet.flatten(dot?.props.style)?.borderRadius).toBeGreaterThan(0);
        expect(screen.findByTestId('desktop-pet-overlay-tray-reply-action-native-1')).toBeNull();
        expect(screen.findByTestId('desktop-pet-overlay-tray-reply-row-native-1')).toBeNull();
    });

    it('marks waiting attention without mislabelling it as unread', async () => {
        const waitingItem: PetCompanionTrayItem = {
            ...externalItem,
            id: 'external:waiting',
            dismissKey: 'external:waiting',
            sessionId: 'native-waiting',
            status: 'waiting',
            waiting: true,
            unread: false,
        };
        const screen = await renderScreen(
            <PetCompanionActivityTray
                items={[waitingItem]}
                open
                onOpenItem={() => {}}
                onDismissItem={() => {}}
                onQuickReply={() => {}}
            />,
        );
        expect(screen.findByTestId('desktop-pet-overlay-tray-item-native-waiting')?.props['data-pet-attention'])
            .toBe('waiting');
        expect(screen.findByTestId('desktop-pet-overlay-tray-unread-dot-native-waiting')).toBeNull();
        expect(screen.findByTestId('desktop-pet-overlay-tray-status-native-waiting')?.props['data-pet-status-icon'])
            .toBe('clock');
    });

    it('keeps same-id tasks from different sources and machines separate with their own indicators', async () => {
        const sourceA: PetCompanionTrayItem = {
            ...externalItem,
            id: 'external:machine-a:source-a:shared',
            dismissKey: 'external:machine-a:source-a:shared',
            sessionId: 'shared-session',
            machineId: 'machine-a',
            sourceId: 'source-a',
            sourceAdapter: 'codex',
            nativeSessionId: 'shared-session',
            runId: 'run-a',
            sourceName: 'Codex A',
            sourceColor: '#aa3300',
            status: 'waiting',
            waiting: true,
            unread: false,
            actions: { open: true, dismiss: true, quickReply: false },
        };
        const sourceB: PetCompanionTrayItem = {
            ...sourceA,
            id: 'external:machine-b:source-b:shared',
            dismissKey: 'external:machine-b:source-b:shared',
            machineId: 'machine-b',
            sourceId: 'source-b',
            sourceAdapter: 'claude-code',
            runId: 'run-b',
            sourceName: 'Claude B',
            sourceColor: '#3366cc',
            status: 'review',
            waiting: false,
            unread: true,
            actions: { open: true, dismiss: true, quickReply: false },
        };
        const keyA = resolvePetCompanionTrayItemIdentity(sourceA);
        const keyB = resolvePetCompanionTrayItemIdentity(sourceB);
        expect(keyA).not.toBe(keyB);
        const suffixA = `shared-session-${toTestIdSafeValue(keyA)}`;
        const suffixB = `shared-session-${toTestIdSafeValue(keyB)}`;
        const screen = await renderScreen(
            <PetCompanionActivityTray
                items={[sourceA, sourceB]}
                open
                expanded
                onOpenItem={() => {}}
                onDismissItem={() => {}}
                onQuickReply={() => {}}
            />,
        );

        expect(screen.findByTestId(`desktop-pet-overlay-tray-item-${suffixA}`)?.props['data-pet-source-id']).toBe('source-a');
        expect(screen.findByTestId(`desktop-pet-overlay-tray-item-${suffixA}`)?.props['data-pet-machine-id']).toBe('machine-a');
        expect(screen.findByTestId(`desktop-pet-overlay-tray-item-${suffixB}`)?.props['data-pet-source-id']).toBe('source-b');
        expect(screen.findByTestId(`desktop-pet-overlay-tray-item-${suffixB}`)?.props['data-pet-machine-id']).toBe('machine-b');
        expect(screen.findByTestId(`desktop-pet-overlay-tray-status-${suffixA}`)?.props['data-pet-status-icon']).toBe('clock');
        expect(screen.findByTestId(`desktop-pet-overlay-tray-status-${suffixB}`)?.props['data-pet-status-icon']).toBe('check-circle');
        expect(screen.findByTestId(`desktop-pet-overlay-tray-unread-dot-${suffixA}`)).toBeNull();
        expect(screen.findByTestId(`desktop-pet-overlay-tray-unread-dot-${suffixB}`)).not.toBeNull();
        expect(
            StyleSheet.flatten(screen.findByTestId(`desktop-pet-overlay-tray-source-accent-${suffixA}`)?.props.style)?.backgroundColor,
        ).toBe('#aa3300');
        expect(
            StyleSheet.flatten(screen.findByTestId(`desktop-pet-overlay-tray-source-accent-${suffixB}`)?.props.style)?.backgroundColor,
        ).toBe('#3366cc');
    });
});
