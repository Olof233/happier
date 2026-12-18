import * as React from 'react';
import {
    I18nManager,
    Pressable,
    ScrollView,
    View,
    type StyleProp,
    type TextStyle,
    type ViewStyle,
} from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import {
    resolvePetCompanionTrayItemIdentity,
    type PetCompanionTrayItem,
} from '@/components/pets/activity';
import { resolveVerticalScrollEdgeMaskStyle } from '@/components/ui/scroll/resolveScrollEdgeMaskStyle';
import { useScrollEdgeFades } from '@/components/ui/scroll/useScrollEdgeFades';
import { Text, TextInput } from '@/components/ui/text/Text';
import { normalizeKeyboardKeyPressEvent } from '@/keyboard/events';
import { t } from '@/text';
import { toTestIdSafeValue } from '@/utils/ui/toTestIdSafeValue';
import { applyPetCompanionCapsuleOpacityToColor } from '@/sync/domains/pets/companionCapsuleOpacity';

import { styles } from './petCompanionActivityTrayStyles';
import { Icon, type IconName } from '@/components/ui/icons/Icon';

const noDragProps = {
    'data-pet-no-drag': 'true',
    dataSet: { petNoDrag: 'true' },
    className: 'no-drag',
} as const;

type WebBackgroundFillStyle = ViewStyle & Readonly<{
    background?: string;
}>;

type StopPropagationEvent = Readonly<{
    stopPropagation?: () => void;
}>;

type WebStopPropagationProps = Readonly<{
    onClick: (event?: StopPropagationEvent) => void;
    onMouseDown: (event?: StopPropagationEvent) => void;
    onPointerDown: (event?: StopPropagationEvent) => void;
}>;

type QuickReplyKeyPressEvent = StopPropagationEvent & Readonly<{
    preventDefault?: () => void;
    nativeEvent?: Readonly<{
        key?: string;
        code?: string;
        shiftKey?: boolean;
        altKey?: boolean;
        ctrlKey?: boolean;
        metaKey?: boolean;
        repeat?: boolean;
        isComposing?: boolean;
    }>;
}>;

const REPLY_INPUT_LINE_HEIGHT_PX = 17;
const REPLY_INPUT_MAX_LINES = 4;
const REPLY_INPUT_VERTICAL_CHROME_PX = 13;
const REPLY_INPUT_MIN_VISUAL_HEIGHT_PX = 30;
const STACK_CARD_HEIGHT_PX = 56;
const STACK_LAYER_OFFSET_PX = 7;
const STACK_LAYER_INSET_PX = 6;
const STACK_MAX_VISIBLE_LAYERS = 3;
const webReplyInputControlStyle = {
    outlineStyle: 'none',
    resize: 'none',
} as unknown as TextStyle;

function resolveReplyInputLineCount(draft: string): number {
    return Math.min(REPLY_INPUT_MAX_LINES, draft.split(/\r\n|\r|\n/).length);
}

function resolveReplyInputHeight(draft: string): number {
    const lineCount = resolveReplyInputLineCount(draft);
    if (lineCount === 1) return REPLY_INPUT_MIN_VISUAL_HEIGHT_PX;
    return REPLY_INPUT_VERTICAL_CHROME_PX + (lineCount * REPLY_INPUT_LINE_HEIGHT_PX);
}

function resolveReplyInputNumberOfLines(draft: string): number {
    return resolveReplyInputLineCount(draft);
}

export type PetCompanionActivityTrayProps = Readonly<{
    items: readonly PetCompanionTrayItem[];
    open: boolean;
    expanded?: boolean;
    onExpandedChange?: (expanded: boolean) => void;
    onOpenItem: (item: PetCompanionTrayItem) => void | Promise<void>;
    onDismissItem: (item: PetCompanionTrayItem) => void;
    onQuickReply: (item: PetCompanionTrayItem, message: string) => void | Promise<void>;
    onInteractionLayoutChange?: () => void;
    externalActiveItemKey?: string | null;
    capsuleOpacity?: number;
    style?: StyleProp<ViewStyle>;
}>;

/**
 * The three resolvers below map a SESSION's attention state, not an agent-activity status, and are
 * deliberately not folded into `agentActivityToneStyle` / `AgentActivityStatusSlot`.
 *
 * The tray is keyed by `sessionId` and its statuses come from
 * `buildPetCompanionActivityModel` — pending permission/user-action requests, a projected turn
 * failure, `deriveSessionRuntimePresentationState().working`, unread messages. `review` has no
 * counterpart in the ten-value agent vocabulary at all, and a session is never `queued`,
 * `timedOut` or `cancelled`. Sharing the agent tables here would be the coincidental-similarity
 * kind of centralising: two different questions ("is an agent running" vs "does this session want
 * me") answered by one switch, which then cannot move for either of them.
 *
 * Its real neighbour is the session-list attention owner
 * (`components/sessions/shell/row/sessionRowAttentionColors.ts`), whose `SessionRowAttentionState`
 * covers the same ground with an extra `unread`/`quiet` distinction. Converging those two is a
 * session-attention change, not an agent-activity one.
 */
function resolveStatusLabel(status: PetCompanionTrayItem['status']): string {
    switch (status) {
        case 'waiting':
            return t('settingsPets.overlayStatusWaiting');
        case 'failed':
            return t('settingsPets.overlayStatusFailed');
        case 'review':
            return t('settingsPets.overlayStatusReview');
        case 'running':
            return t('settingsPets.overlayStatusRunning');
    }
}

function resolveStatusIcon(status: PetCompanionTrayItem['status']): IconName {
    switch (status) {
        case 'waiting':
            return 'clock';
        case 'failed':
            return 'warning';
        case 'review':
            return 'check-circle';
        case 'running':
            return 'circle';
    }
}

function resolveStatusColor(
    status: PetCompanionTrayItem['status'],
    theme: ReturnType<typeof useUnistyles>['theme'],
): string {
    switch (status) {
        case 'waiting':
            return theme.colors.status.actionRequired;
        case 'failed':
            return theme.colors.status.error;
        case 'review':
            return theme.colors.state.success.foreground;
        case 'running':
            return theme.colors.status.connected;
    }
}

function PetCompanionActivityTrayItemCard(props: Readonly<{
    item: PetCompanionTrayItem;
    itemKey: string;
    testIdSuffix: string;
    stacked?: boolean;
    expandAccessibilityLabel?: string;
    onExpand?: () => void;
    active: boolean;
    replyOpen: boolean;
    onActiveChange: (itemKey: string, active: boolean) => void;
    onReplyOpenChange: (itemKey: string, open: boolean) => void;
    onInteractionLayoutChange?: () => void;
    onOpen: (item: PetCompanionTrayItem) => void | Promise<void>;
    onDismiss: (item: PetCompanionTrayItem) => void;
    onQuickReply: (item: PetCompanionTrayItem, message: string) => void | Promise<void>;
    capsuleOpacity?: number;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const [draft, setDraft] = React.useState('');
    const safeItemId = props.testIdSuffix;
    const stacked = props.stacked === true;
    const statusLabel = resolveStatusLabel(props.item.status);
    const statusColor = resolveStatusColor(props.item.status, theme);
    const statusIcon = resolveStatusIcon(props.item.status);
    const baseBubbleTheme = theme.colors.desktopPetOverlay?.bubble ?? {
        background: theme.colors.surface.base,
        backgroundPressed: theme.colors.surface.pressed,
        text: theme.colors.text.primary,
        textSecondary: theme.colors.text.secondary,
        controlBackground: theme.colors.surface.base,
        controlBackgroundPressed: theme.colors.surface.pressed,
    };
    const bubbleTheme = {
        ...baseBubbleTheme,
        background: applyPetCompanionCapsuleOpacityToColor(baseBubbleTheme.background, props.capsuleOpacity),
        backgroundPressed: applyPetCompanionCapsuleOpacityToColor(baseBubbleTheme.backgroundPressed, props.capsuleOpacity),
        controlBackground: applyPetCompanionCapsuleOpacityToColor(baseBubbleTheme.controlBackground, props.capsuleOpacity),
        controlBackgroundPressed: applyPetCompanionCapsuleOpacityToColor(
            baseBubbleTheme.controlBackgroundPressed,
            props.capsuleOpacity,
        ),
    };
    const primaryButtonTheme = theme.colors.button.primary;
    const writingDirection = I18nManager.isRTL ? 'rtl' : 'ltr';
    const sourceColor = props.item.sourceColor && /^#[0-9a-f]{6}$/i.test(props.item.sourceColor)
        ? props.item.sourceColor
        : null;
    const canQuickReply = props.item.actions.quickReply !== false;
    const attentionMarker = props.item.unread === true
        ? 'unread'
        : props.item.waiting === true || props.item.status === 'waiting'
            ? 'waiting'
            : 'none';
    const { onInteractionLayoutChange } = props;
    const replyOpen = props.replyOpen;
    const active = props.active || replyOpen;
    const replyInputHeight = resolveReplyInputHeight(draft);
    const replyInputNumberOfLines = resolveReplyInputNumberOfLines(draft);
    const replyInputOverflowY = replyInputNumberOfLines >= REPLY_INPUT_MAX_LINES ? 'auto' : 'hidden';
    const trayItemDragProps = React.useMemo(() => ({
        'data-pet-tray-session-id': props.item.sessionId,
        'data-pet-tray-item-key': props.itemKey,
        'data-pet-tray-expand': stacked ? 'true' : undefined,
        dataSet: {
            petNoDrag: 'true',
            petTraySessionId: props.item.sessionId,
            petTrayItemKey: props.itemKey,
            petTrayOrigin: props.item.origin ?? 'managed',
            petAttention: attentionMarker,
            ...(props.item.sourceId ? { petSourceId: props.item.sourceId } : {}),
            ...(props.item.machineId ? { petMachineId: props.item.machineId } : {}),
            ...(props.item.runId ? { petRunId: props.item.runId } : {}),
            ...(stacked ? { petTrayExpand: 'true' } : {}),
        },
    } as const), [attentionMarker, props.item.machineId, props.item.origin, props.item.runId, props.item.sessionId, props.item.sourceId, props.itemKey, stacked]);
    const backgroundFillStyle = React.useMemo<WebBackgroundFillStyle>(() => ({
        background: bubbleTheme.background,
        backgroundColor: bubbleTheme.background,
    }), [bubbleTheme.background]);
    const handleSend = React.useCallback(async () => {
        if (stacked) return;
        const message = draft.trim();
        if (!message) return;
        await props.onQuickReply(props.item, message);
        setDraft('');
    }, [draft, props, stacked]);
    const stopEventPropagation = React.useCallback((event?: StopPropagationEvent) => {
        event?.stopPropagation?.();
    }, []);
    const claimResponder = React.useCallback(() => true, []);
    const webStopPropagationProps = React.useMemo<WebStopPropagationProps>(() => ({
        onClick: stopEventPropagation,
        onMouseDown: stopEventPropagation,
        onPointerDown: stopEventPropagation,
    }), [stopEventPropagation]);
    const handleReplyKeyPress = React.useCallback((event: QuickReplyKeyPressEvent) => {
        event.stopPropagation?.();
        const keyEvent = normalizeKeyboardKeyPressEvent({
            key: event.nativeEvent?.key ?? '',
            code: event.nativeEvent?.code,
            shiftKey: event.nativeEvent?.shiftKey,
            altKey: event.nativeEvent?.altKey,
            ctrlKey: event.nativeEvent?.ctrlKey,
            metaKey: event.nativeEvent?.metaKey,
            repeat: event.nativeEvent?.repeat,
            isComposing: event.nativeEvent?.isComposing,
        });
        if (!keyEvent || keyEvent.key !== 'Enter' || keyEvent.shiftKey || keyEvent.isComposing) return;
        event.preventDefault?.();
        void handleSend();
    }, [handleSend]);
    React.useEffect(() => onInteractionLayoutChange?.(), [onInteractionLayoutChange, replyInputHeight]);

    return (
        <Pressable
            {...noDragProps}
            {...trayItemDragProps}
            testID={`desktop-pet-overlay-tray-item-${safeItemId}`}
            data-pet-collapsed={active ? 'false' : 'true'}
            data-pet-reply-expanded={replyOpen ? 'true' : 'false'}
            data-pet-origin={props.item.origin ?? 'managed'}
            data-pet-attention={attentionMarker}
            data-pet-source-id={props.item.sourceId ?? undefined}
            data-pet-machine-id={props.item.machineId ?? undefined}
            data-pet-run-id={props.item.runId ?? undefined}
            accessibilityRole="button"
            accessibilityLabel={stacked
                ? props.expandAccessibilityLabel
                : `${statusLabel}: ${props.item.title}`}
            accessibilityState={stacked ? { expanded: false } : undefined}
            onHoverIn={() => props.onActiveChange(props.itemKey, true)}
            onHoverOut={() => props.onActiveChange(props.itemKey, false)}
            onFocus={() => props.onActiveChange(props.itemKey, true)}
            onBlur={() => props.onActiveChange(props.itemKey, false)}
            onPress={() => {
                if (stacked) {
                    props.onExpand?.();
                    return;
                }
                void props.onOpen(props.item);
            }}
            style={({ pressed }) => [
                styles.item,
                stacked ? styles.itemStacked : null,
                replyOpen ? styles.itemReplyOpen : null,
                {
                    background: pressed && !stacked ? bubbleTheme.backgroundPressed : bubbleTheme.background,
                    backgroundColor: pressed && !stacked ? bubbleTheme.backgroundPressed : bubbleTheme.background,
                },
            ]}
        >
            <View
                pointerEvents="none"
                testID={`desktop-pet-overlay-tray-surface-${safeItemId}`}
                style={[
                    styles.itemSurface,
                    backgroundFillStyle,
                ]}
            />
            {sourceColor ? (
                <View
                    pointerEvents="none"
                    testID={`desktop-pet-overlay-tray-source-accent-${safeItemId}`}
                    style={[styles.sourceAccent, { backgroundColor: sourceColor }]}
                />
            ) : null}
            <View
                {...noDragProps}
                {...({
                    dataSet: { petNoDrag: 'true', petStatusIcon: statusIcon },
                } as unknown as React.ComponentProps<typeof View> & Readonly<{ dataSet: Readonly<Record<string, string>> }>)}
                testID={`desktop-pet-overlay-tray-status-${safeItemId}`}
                data-pet-status-icon={statusIcon}
                accessibilityLabel={statusLabel}
                style={styles.statusBadge}
            >
                <Icon name={statusIcon} size={14} color={statusColor} />
            </View>
            {!stacked ? (
                <Pressable
                    {...noDragProps}
                    {...webStopPropagationProps}
                    testID={`desktop-pet-overlay-tray-dismiss-${safeItemId}`}
                    pointerEvents={active ? 'auto' : 'none'}
                    accessibilityRole="button"
                    accessibilityLabel={t('settingsPets.overlayDismissAction')}
                    onHoverIn={() => props.onActiveChange(props.itemKey, true)}
                    onHoverOut={() => props.onActiveChange(props.itemKey, false)}
                    onPressIn={stopEventPropagation}
                    onStartShouldSetResponder={claimResponder}
                    onPress={(event) => {
                        event?.stopPropagation?.();
                        if (replyOpen) {
                            setDraft('');
                            props.onReplyOpenChange(props.itemKey, false);
                            return;
                        }
                        props.onDismiss(props.item);
                    }}
                    style={({ pressed }) => [
                        styles.iconButton,
                        I18nManager.isRTL ? styles.iconButtonRtl : null,
                        active ? styles.visibleAction : styles.hiddenAction,
                        { backgroundColor: pressed ? bubbleTheme.controlBackgroundPressed : bubbleTheme.controlBackground },
                    ]}
                >
                    <Icon name="x" size={14} color={bubbleTheme.textSecondary} />
                </Pressable>
            ) : null}
            <View style={styles.copy}>
                <View style={styles.titleRow}>
                    <Text
                        numberOfLines={1}
                        style={[styles.title, { color: bubbleTheme.text, writingDirection, flexShrink: 1 }]}
                    >
                        {props.item.title}
                    </Text>
                    {props.item.unread === true ? (
                        <View
                            pointerEvents="none"
                            testID={`desktop-pet-overlay-tray-unread-dot-${safeItemId}`}
                            style={[styles.unreadDot, { backgroundColor: theme.colors.state.success.foreground }]}
                        />
                    ) : null}
                </View>
                {!stacked && props.item.subtitle ? (
                    <Text
                        testID={`desktop-pet-overlay-tray-subtitle-${safeItemId}`}
                        numberOfLines={replyOpen ? 2 : 1}
                        style={[
                            styles.subtitle,
                            { color: bubbleTheme.textSecondary, writingDirection },
                        ]}
                    >
                        {props.item.subtitle}
                    </Text>
                ) : null}
            </View>
            {!stacked && canQuickReply ? (
                <>
                                <Pressable
                                    {...noDragProps}
                                    {...webStopPropagationProps}
                                    testID={`desktop-pet-overlay-tray-reply-action-${safeItemId}`}
                                    pointerEvents={active && !replyOpen ? 'auto' : 'none'}
                                    accessibilityRole="button"
                                    accessibilityLabel={t('settingsPets.overlayReplyAction')}
                                    onHoverIn={() => props.onActiveChange(props.itemKey, true)}
                                    onHoverOut={() => props.onActiveChange(props.itemKey, false)}
                                    onPressIn={stopEventPropagation}
                                    onStartShouldSetResponder={claimResponder}
                                    onPress={(event) => {
                                        event?.stopPropagation?.();
                                        props.onReplyOpenChange(props.itemKey, true);
                                    }}
                                    style={({ pressed }) => [
                                        styles.replyAction,
                                        active && !replyOpen ? styles.visibleAction : styles.hiddenAction,
                                        { backgroundColor: pressed ? bubbleTheme.controlBackgroundPressed : bubbleTheme.controlBackground },
                                    ]}
                                >
                                    <Text
                                        disableUiFontScaling={true}
                                        style={[styles.replyActionText, { color: bubbleTheme.text }]}
                                    >
                                        {t('settingsPets.overlayReplyAction')}
                                    </Text>
                                </Pressable>
                                <View
                                    {...noDragProps}
                                    testID={`desktop-pet-overlay-tray-reply-row-${safeItemId}`}
                                    accessibilityElementsHidden={!replyOpen}
                                    importantForAccessibility={replyOpen ? 'auto' : 'no-hide-descendants'}
                                    style={[
                                        styles.replyRow,
                                        replyOpen ? styles.replyRowExpanded : styles.replyRowCollapsed,
                                        I18nManager.isRTL ? styles.rowReverse : null,
                                        replyOpen ? { maxHeight: replyInputHeight } : null,
                                    ]}
                                >
                                    {replyOpen ? (
                                        <Pressable
                                            {...noDragProps}
                                            {...webStopPropagationProps}
                                            testID={`desktop-pet-overlay-tray-reply-input-shell-${safeItemId}`}
                                            onPress={stopEventPropagation}
                                            onPressIn={stopEventPropagation}
                                            onStartShouldSetResponder={() => true}
                                            style={[
                                                styles.replyInputShell,
                                                {
                                                    height: replyInputHeight,
                                                    minHeight: replyInputHeight,
                                                    maxHeight: replyInputHeight,
                                                },
                                            ]}
                                        >
                                            <TextInput
                                                {...noDragProps}
                                                {...webStopPropagationProps}
                                                testID={`desktop-pet-overlay-tray-reply-input-${safeItemId}`}
                                                accessibilityLabel={t('settingsPets.overlayQuickReplyPlaceholder')}
                                                placeholder={t('settingsPets.overlayQuickReplyPlaceholder')}
                                                multiline={true}
                                                numberOfLines={replyInputNumberOfLines}
                                                blurOnSubmit={false}
                                                value={draft}
                                                onChangeText={setDraft}
                                                onKeyPress={handleReplyKeyPress}
                                                onPress={stopEventPropagation}
                                                onPressIn={stopEventPropagation}
                                                onSubmitEditing={(event) => {
                                                    stopEventPropagation(event);
                                                    void handleSend();
                                                }}
                                                returnKeyType="send"
                                                style={[
                                                    styles.replyInput,
                                                    I18nManager.isRTL ? styles.replyInputRtl : null,
                                                    webReplyInputControlStyle,
                                                    {
                                                        backgroundColor: bubbleTheme.controlBackground,
                                                        color: bubbleTheme.text,
                                                        borderColor: bubbleTheme.controlBackgroundPressed,
                                                        height: replyInputHeight,
                                                        minHeight: replyInputHeight,
                                                        maxHeight: replyInputHeight,
                                                        overflowY: replyInputOverflowY,
                                                        writingDirection,
                                                    } as unknown as TextStyle,
                                                ]}
                                                placeholderTextColor={bubbleTheme.textSecondary}
                                            />
                                            <Pressable
                                                {...noDragProps}
                                                {...webStopPropagationProps}
                                                testID={`desktop-pet-overlay-tray-reply-send-${safeItemId}`}
                                                accessibilityRole="button"
                                                accessibilityLabel={t('settingsPets.overlayQuickReplyAction')}
                                                disabled={!draft.trim()}
                                                onPressIn={stopEventPropagation}
                                                onStartShouldSetResponder={claimResponder}
                                                onPress={(event) => {
                                                    event?.stopPropagation?.();
                                                    void handleSend();
                                                }}
                                                style={({ pressed }) => [
                                                    styles.sendButton,
                                                    I18nManager.isRTL ? styles.sendButtonRtl : null,
                                                    {
                                                        backgroundColor: draft.trim()
                                                            ? primaryButtonTheme.background
                                                            : primaryButtonTheme.disabled,
                                                        opacity: pressed ? 0.72 : 1,
                                                    },
                                                ]}
                                            >
                                                <Icon
                                                    name="arrow-up"
                                                    size={14}
                                                    color={primaryButtonTheme.tint}
                                                />
                                            </Pressable>
                                        </Pressable>
                                    ) : null}
                                </View>
                </>
            ) : null}
        </Pressable>
    );
}

function resolveStackBackCardStyle(item: PetCompanionTrayItem, index: number, theme: ReturnType<typeof useUnistyles>['theme']) {
    const baseBubbleTheme = theme.colors.desktopPetOverlay?.bubble ?? {
        background: theme.colors.surface.base,
        backgroundPressed: theme.colors.surface.pressed,
        text: theme.colors.text.primary,
        textSecondary: theme.colors.text.secondary,
        controlBackground: theme.colors.surface.base,
        controlBackgroundPressed: theme.colors.surface.pressed,
    };
    const sourceColor = item.sourceColor && /^#[0-9a-f]{6}$/i.test(item.sourceColor)
        ? item.sourceColor
        : null;
    return {
        style: [
            styles.stackBack,
            {
                top: index * STACK_LAYER_OFFSET_PX,
                left: index * STACK_LAYER_INSET_PX,
                right: index * STACK_LAYER_INSET_PX,
                backgroundColor: baseBubbleTheme.background,
            },
        ],
        sourceColor,
    };
}

export function PetCompanionActivityTray(props: PetCompanionActivityTrayProps): React.ReactElement | null {
    const { theme } = useUnistyles();
    const [activeItemKey, setActiveItemKey] = React.useState<string | null>(null);
    const [replyItemKey, setReplyItemKey] = React.useState<string | null>(null);
    const [internalExpanded, setInternalExpanded] = React.useState(false);
    const deactivateTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const { onInteractionLayoutChange, onExpandedChange } = props;
    const expandedControlled = props.expanded !== undefined;
    const expanded = expandedControlled ? props.expanded === true : internalExpanded;
    const setExpanded = React.useCallback((next: boolean) => {
        if (!expandedControlled) setInternalExpanded(next);
        onExpandedChange?.(next);
    }, [expandedControlled, onExpandedChange]);
    const clearDeactivateTimer = React.useCallback(() => {
        if (deactivateTimerRef.current === null) return;
        clearTimeout(deactivateTimerRef.current);
        deactivateTimerRef.current = null;
    }, []);
    const handleActiveChange = React.useCallback((itemKey: string, active: boolean) => {
        if (active) {
            clearDeactivateTimer();
            setActiveItemKey(itemKey);
            return;
        }
        clearDeactivateTimer();
        deactivateTimerRef.current = setTimeout(() => {
            setActiveItemKey((current) => (current === itemKey ? null : current));
            deactivateTimerRef.current = null;
        }, 120);
    }, [clearDeactivateTimer]);
    const handleReplyOpenChange = React.useCallback((itemKey: string, open: boolean) => {
        clearDeactivateTimer();
        onInteractionLayoutChange?.();
        setReplyItemKey(open ? itemKey : null);
        if (open) {
            setActiveItemKey(itemKey);
        }
    }, [clearDeactivateTimer, onInteractionLayoutChange]);
    const scrollFades = useScrollEdgeFades({
        enabledEdges: { top: true, bottom: true },
        overflowThreshold: 2,
        edgeThreshold: 2,
    });
    const scrollMaskStyle = React.useMemo(
        () => resolveVerticalScrollEdgeMaskStyle(scrollFades.visibility, { fadeSize: 14 }),
        [scrollFades.visibility],
    );
    const itemKeys = React.useMemo(
        () => props.items.map((item) => resolvePetCompanionTrayItemIdentity(item)),
        [props.items],
    );
    const testIdSuffixes = React.useMemo(() => {
        const counts = new Map<string, number>();
        for (const item of props.items) {
            counts.set(item.sessionId, (counts.get(item.sessionId) ?? 0) + 1);
        }
        return props.items.map((item, index) => {
            const safeSessionId = toTestIdSafeValue(item.sessionId);
            return (counts.get(item.sessionId) ?? 0) > 1
                ? `${safeSessionId}-${toTestIdSafeValue(itemKeys[index] ?? item.sessionId)}`
                : safeSessionId;
        });
    }, [itemKeys, props.items]);
    React.useEffect(() => clearDeactivateTimer, [clearDeactivateTimer]);
    React.useEffect(() => {
        if (props.items.length <= 1 && !expandedControlled) {
            setInternalExpanded(false);
        }
    }, [expandedControlled, props.items.length]);
    if (props.items.length === 0) return null;
    const stacked = props.items.length > 1 && !expanded;
    const visibleItems = stacked ? props.items.slice(0, STACK_MAX_VISIBLE_LAYERS) : props.items;
    const stackHeight = STACK_CARD_HEIGHT_PX + Math.max(0, visibleItems.length - 1) * STACK_LAYER_OFFSET_PX;
    const expandLabel = t('settingsPets.overlayExpandTray', { count: props.items.length });
    const frontItem = props.items[0];
    const frontKey = itemKeys[0] ?? resolvePetCompanionTrayItemIdentity(frontItem);
    const frontTestIdSuffix = testIdSuffixes[0] ?? toTestIdSafeValue(frontItem.sessionId);
    const trayDataProps: React.ComponentProps<typeof View> & Readonly<{
        dataSet: Readonly<Record<string, string>>;
    }> = {
        dataSet: {
            petNoDrag: 'true',
            petTrayOpen: props.open ? 'true' : 'false',
            petTrayExpanded: stacked ? 'false' : 'true',
            petTrayStacked: stacked ? 'true' : 'false',
            petScrollFadeTop: scrollFades.visibility.top ? 'true' : 'false',
            petScrollFadeBottom: scrollFades.visibility.bottom ? 'true' : 'false',
        },
    };

    return (
        <View
            {...noDragProps}
            {...trayDataProps}
            testID="desktop-pet-overlay-tray"
            data-pet-tray-open={props.open ? 'true' : 'false'}
            data-pet-tray-expanded={stacked ? 'false' : 'true'}
            data-pet-tray-stacked={stacked ? 'true' : 'false'}
            data-pet-scroll-fade-top={scrollFades.visibility.top ? 'true' : 'false'}
            data-pet-scroll-fade-bottom={scrollFades.visibility.bottom ? 'true' : 'false'}
            pointerEvents={props.open ? 'auto' : 'none'}
            accessibilityElementsHidden={!props.open}
            importantForAccessibility={props.open ? 'auto' : 'no-hide-descendants'}
            accessibilityLiveRegion="polite"
            accessibilityLabel={t('settingsPets.overlayTrayTitle')}
            style={[
                styles.root,
                props.style,
                props.open ? styles.rootOpen : styles.rootCollapsed,
            ]}
        >
            {stacked ? (
                <View
                    {...noDragProps}
                    testID="desktop-pet-overlay-tray-stack"
                    style={[styles.stack, { height: stackHeight }]}
                >
                    {visibleItems.slice().reverse().map((item, reverseIndex) => {
                        const index = visibleItems.length - 1 - reverseIndex;
                        if (index === 0) return null;
                        const key = itemKeys[index] ?? resolvePetCompanionTrayItemIdentity(item);
                        const back = resolveStackBackCardStyle(item, index, theme);
                        return (
                            <View
                                key={`stack-back:${key}`}
                                pointerEvents="none"
                                accessibilityElementsHidden
                                importantForAccessibility="no-hide-descendants"
                                aria-hidden={true}
                                testID={`desktop-pet-overlay-tray-stack-back-${index}`}
                                style={[back.style, { pointerEvents: 'none' }]}
                            >
                                <View style={[styles.itemSurface, { backgroundColor: theme.colors.surface.base }]} />
                                {back.sourceColor ? (
                                    <View style={[styles.sourceAccent, { backgroundColor: back.sourceColor }]} />
                                ) : null}
                            </View>
                        );
                    })}
                    <View style={styles.stackFront}>
                        <PetCompanionActivityTrayItemCard
                            item={frontItem}
                            itemKey={frontKey}
                            testIdSuffix={frontTestIdSuffix}
                            stacked
                            expandAccessibilityLabel={expandLabel}
                            onExpand={() => setExpanded(true)}
                            active={activeItemKey === frontKey || props.externalActiveItemKey === frontKey}
                            replyOpen={false}
                            onActiveChange={handleActiveChange}
                            onReplyOpenChange={handleReplyOpenChange}
                            onInteractionLayoutChange={props.onInteractionLayoutChange}
                            onOpen={props.onOpenItem}
                            onDismiss={props.onDismissItem}
                            onQuickReply={props.onQuickReply}
                            capsuleOpacity={props.capsuleOpacity}
                        />
                    </View>
                </View>
            ) : (
                <ScrollView
                    {...noDragProps}
                    testID="desktop-pet-overlay-tray-scroll"
                    style={[styles.scroll, scrollMaskStyle]}
                    contentContainerStyle={styles.scrollContent}
                    showsVerticalScrollIndicator={false}
                    scrollEventThrottle={16}
                    onLayout={scrollFades.onViewportLayout}
                    onContentSizeChange={scrollFades.onContentSizeChange}
                    onScroll={scrollFades.onScroll}
                    onMomentumScrollEnd={scrollFades.onMomentumScrollEnd}
                >
                    {props.items.map((item, index) => {
                        const itemKey = itemKeys[index] ?? resolvePetCompanionTrayItemIdentity(item);
                        return (
                            <PetCompanionActivityTrayItemCard
                                key={itemKey}
                                item={item}
                                itemKey={itemKey}
                                testIdSuffix={testIdSuffixes[index] ?? toTestIdSafeValue(item.sessionId)}
                                active={activeItemKey === itemKey || props.externalActiveItemKey === itemKey}
                                replyOpen={replyItemKey === itemKey}
                                onActiveChange={handleActiveChange}
                                onReplyOpenChange={handleReplyOpenChange}
                                onInteractionLayoutChange={props.onInteractionLayoutChange}
                                onOpen={props.onOpenItem}
                                onDismiss={props.onDismissItem}
                                onQuickReply={props.onQuickReply}
                                capsuleOpacity={props.capsuleOpacity}
                            />
                        );
                    })}
                </ScrollView>
            )}
        </View>
    );
}
