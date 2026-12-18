import * as React from 'react';
import { Pressable } from 'react-native';

import type { SessionHandoffContextV1 } from '@happier-dev/protocol';

import type { AgentInputExtraActionChip } from '@/components/sessions/agentInput/agentInputContracts';
import { normalizeNodeForView } from '@/components/ui/rendering/normalizeNodeForView';
import { hapticsLight } from '@/components/ui/theme/haptics';
import { Icon } from '@/components/ui/icons/Icon';
import { t } from '@/text';
import type { TrustedSessionHandoffFacts } from '@/sync/domains/session/input/sessionHandoffContextDraft';
import { AGENT_INPUT_CHIP_ICON_SIZE_PX, AGENT_INPUT_CHIP_ICON_STYLE, AGENT_INPUT_MENU_ICON_SIZE_PX } from './agentInputChipIconMetrics';
import { SessionHandoffNotesContent } from './SessionHandoffNotesContent';

const HANDOFF_NOTES_CHIP_KEY = 'session-handoff-notes';

export function createHandoffNotesActionChip(params: Readonly<{
    value: SessionHandoffContextV1 | null | undefined;
    snapshot: TrustedSessionHandoffFacts;
    editable: boolean;
    onChange: (next: SessionHandoffContextV1 | undefined) => void;
}>): AgentInputExtraActionChip {
    const label = t('session.agentContinuation.handoffNotes.chipLabel');
    return {
        key: HANDOFF_NOTES_CHIP_KEY,
        controlId: 'handoffNotes',
        labelPolicy: 'auto-hide',
        collapsedContentPopover: {
            title: t('session.agentContinuation.handoffNotes.title'),
            label,
            icon: (tint: string) => normalizeNodeForView(<Icon name="file-text" color={tint} size={AGENT_INPUT_MENU_ICON_SIZE_PX} />),
            maxWidthCap: 560,
            maxHeightCap: 600,
            reserveKeyboardInset: true,
            renderContent: ({ requestClose }) => (
                <SessionHandoffNotesContent
                    value={params.value}
                    snapshot={params.snapshot}
                    editable={params.editable}
                    onSave={params.onChange}
                    requestClose={requestClose}
                />
            ),
        },
        render: ({ chipStyle, iconColor, chipAnchorRef, toggleCollapsedPopover }) => (
            <Pressable
                ref={chipAnchorRef}
                testID="agent-input-handoff-notes-chip"
                accessibilityRole="button"
                accessibilityLabel={label}
                accessibilityState={{ disabled: !params.editable }}
                onPress={() => {
                    hapticsLight();
                    toggleCollapsedPopover?.(HANDOFF_NOTES_CHIP_KEY);
                }}
                hitSlop={{ top: 8, bottom: 10, left: 4, right: 4 }}
                style={({ pressed }) => chipStyle(Boolean(pressed))}
            >
                {normalizeNodeForView(<Icon name="file-text" color={iconColor} size={AGENT_INPUT_CHIP_ICON_SIZE_PX} style={AGENT_INPUT_CHIP_ICON_STYLE} />)}
            </Pressable>
        ),
    };
}
