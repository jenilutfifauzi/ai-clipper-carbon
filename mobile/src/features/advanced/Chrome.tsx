// Ported from frontend/src/pages/job/advanced/Chrome.tsx (keep in step with the web), as a phone has
// it: the web's compact (phone) top bar, the phone's Toolbar and bottom Sheet, the player panel's
// header, the Playback sheet, and the timeline's and the deck's buttons. The desktop's ShortcutsSheet
// and Workspace controls have no phone counterpart and are left out; AssetTabs and ASSET_TABS live in
// AssetPanel.tsx.
import {
  AlertCircle,
  ArrowLeft,
  ArrowLeftToLine,
  ArrowRightToLine,
  AudioWaveform,
  Check,
  ClipboardCopy,
  ClipboardPaste,
  Copy,
  Ellipsis,
  FastForward,
  FoldHorizontal,
  Gauge,
  Layers2,
  ListChecks,
  Loader2,
  Redo2,
  Scaling,
  Scissors,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Snowflake,
  SquareSplitHorizontal,
  StepBack,
  StepForward,
  SunMedium,
  SwatchBook,
  Trash2,
  Type,
  Undo2,
  Volume2,
  VolumeX,
  X,
  type LucideIcon,
} from "lucide-react-native";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Animated,
  BackHandler,
  Easing,
  Keyboard,
  KeyboardAvoidingView,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { formatPrecise } from "@/shared/format";
import type { Freezer, ItemActions, Muter, Splitter } from "@/shared/pages/job/advanced/actions";
import type { Commands } from "@/shared/pages/job/advanced/commands";
import type { AdvancedEdits } from "@/shared/pages/job/advanced/edits";
import { itemsOf, onlyItem, type Pick } from "@/shared/pages/job/advanced/pick";
import { lastFrame, onFrame } from "@/shared/pages/job/advanced/playhead";
import { nextEditPoint, previousEditPoint } from "@/shared/pages/job/advanced/timelineView";
import type { EditHistory } from "@/shared/pages/job/advanced/useEditHistory";
import type { LoopRegion } from "@/shared/pages/job/editor/loop";
import { RATES, usePlayback, type Playback } from "@/shared/pages/job/editor/playback";
import { Button, glass, Segmented, Spin, T, useReducedMotion } from "@/ui/components";
import { RADIUS, useTokens } from "@/ui/theme";
import { PHONE_ASSET_TABS, type AssetTab } from "./AssetPanel";

export type { AssetTab } from "./AssetPanel";

/** A thin rule between groups of buttons, in the top bar's tray. */
export function ToolDivider() {
  const t = useTokens();
  return <View style={{ marginHorizontal: 4, height: 24, width: StyleSheet.hairlineWidth * 2, flexShrink: 0, backgroundColor: t.border }} />;
}

/**
 * The Advanced Edit's top bar, as the web's `compact` (phone) bar: Back on the left; the Candidate's
 * title and its save status beside it; on the right More, which shows the document `actions`
 * (Downloads, Save Frame, Revision History, Save as Template) in a row under the bar, then the
 * `primary` action, Export, set off by a divider. Undo and redo are the timeline toolbar's.
 */
export function TopBar({
  title,
  status,
  actions,
  primary,
  onClose,
}: {
  title: string;
  status: ReactNode;
  // Document actions, such as the Revision History: behind More.
  actions?: ReactNode;
  // The editor's main action, such as Export: last, set off by a divider.
  primary?: ReactNode;
  onClose: () => void;
}) {
  const t = useTokens();
  const insets = useSafeAreaInsets();
  const [more, setMore] = useState(false);
  return (
    <View style={{ borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.border, paddingTop: insets.top }}>
      <View style={{ minHeight: 56, flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 8 }}>
        <Button variant="ghost" size="icon" onPress={onClose} accessibilityLabel="Back to the clip editor">
          <ArrowLeft size={18} color={t.muted} />
        </Button>
        <View style={{ flex: 1, minWidth: 0 }}>
          <T size="sm" weight="600" role="header" numberOfLines={1}>
            {title}
          </T>
          {status}
        </View>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
          {actions ? (
            <Button
              variant="ghost"
              size="icon"
              onPress={() => setMore((open) => !open)}
              accessibilityLabel="More actions"
              style={more ? { borderRadius: 22, backgroundColor: t.fill } : undefined}
            >
              <Ellipsis size={18} color={more ? t.text : t.muted} />
            </Button>
          ) : null}
          {primary ? (
            <>
              {actions ? <ToolDivider /> : null}
              {primary}
            </>
          ) : null}
        </View>
      </View>
      {actions && more ? (
        <View accessibilityLabel="More actions" style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 4, paddingHorizontal: 8, paddingBottom: 6 }}>
          {actions}
        </View>
      ) : null}
    </View>
  );
}

/**
 * The bar's save status: an error (with `action`, such as Reload, beside it), Reconnecting… while the
 * live connection is down, Saving…, All changes saved, or the editor's name.
 */
export function SaveStatus({
  saving,
  saved,
  error,
  offline = false,
  action,
}: {
  saving: boolean;
  saved: boolean;
  error: string | null;
  // The live connection to the backend dropped: changes made elsewhere aren't seen until it is back.
  offline?: boolean;
  // Offered beside the error, such as reloading a Candidate changed elsewhere.
  action?: ReactNode;
}) {
  const t = useTokens();
  const row = { flexDirection: "row", alignItems: "center", gap: 4, minWidth: 0 } as const;
  return (
    <View accessibilityLiveRegion="polite" style={row}>
      {error ? (
        <>
          <AlertCircle size={13} color={t.danger} />
          <T size="xs" tone="danger" numberOfLines={1} style={{ flexShrink: 1 }}>
            {error}
          </T>
          {action}
        </>
      ) : offline ? (
        <>
          <Spin icon={Loader2} size={13} color={t.muted} />
          <T size="xs" tone="muted" numberOfLines={1}>
            Reconnecting…
          </T>
        </>
      ) : saving ? (
        <>
          <Spin icon={Loader2} size={13} color={t.muted} />
          <T size="xs" tone="muted" numberOfLines={1}>
            Saving…
          </T>
        </>
      ) : saved ? (
        <>
          <Check size={13} color={t.success} />
          <T size="xs" tone="muted" numberOfLines={1}>
            All changes saved
          </T>
        </>
      ) : (
        <T size="xs" tone="muted" numberOfLines={1}>
          Advanced Edit
        </T>
      )}
    </View>
  );
}

/**
 * The phone's bottom bar: the asset tabs and Pick, or what can be done to the picked items (with
 * Transform, for an Overlay or a Segment picked alone, opening the Transform sheet, and Speed, for a
 * Segment or a video Overlay picked alone, the Speed sheet; Filters and Adjust, for the picked
 * Segments, Overlays and Adjustment Layers or with nothing picked the whole Clip, their sheets: with
 * nothing picked, Filters is the asset tab's; Audio effects, for the picked items with sound, its
 * sheet). Freeze frame sits beside Split. In picking mode (`picking`, started by Pick), a tap adds an
 * item to the Pick or takes it out, and the bar counts them and offers what can be done to them all,
 * Paste while the Clipboard holds something (`paste`), and Done. It scrolls sideways.
 */
export function Toolbar({
  pick,
  actions,
  splitter,
  freezer,
  playback,
  picking,
  paste,
  mute,
  onAsset,
  onInspect,
  onTransform,
  onSpeed,
  onFilters = null,
  onAdjust = null,
  onAudioEffects = null,
  onCompare = null,
  onMeters = null,
  onTracks,
  onPlayback,
  onPicking,
  onDeselect,
}: {
  pick: Pick;
  actions: ItemActions | null;
  splitter: Splitter;
  freezer: Freezer;
  playback: Playback;
  picking: boolean;
  paste: (() => void) | null;
  // Mute or unmute the Pick, by M's rule (actions.ts' `muter`): null, and shown off, when it has no sound.
  mute: Muter | null;
  onAsset: (tab: AssetTab) => void;
  onInspect: () => void;
  // Opens the Transform sheet: the picked picture's Transform, Crop and Background or decoration.
  onTransform: () => void;
  // Opens the Speed sheet of the Segment or video Overlay picked alone: null for any other pick.
  onSpeed: (() => void) | null;
  // Open the Filters and Adjust sheets of the Pick's Grades (or the Candidate's, with nothing picked):
  // null while the Pick has none.
  onFilters?: (() => void) | null;
  onAdjust?: (() => void) | null;
  // Opens the Audio effects sheet of the Pick's items with sound: null while it has none.
  onAudioEffects?: (() => void) | null;
  // Opens the preview's server Compare render controls.
  onCompare?: (() => void) | null;
  // Opens the preview's audio Meters.
  onMeters?: (() => void) | null;
  // Opens the Tracks sheet: their buttons, and the Magnetic timeline's switch.
  onTracks: () => void;
  // Opens the Playback sheet: the rate, the Loop Region and the Edit Point jumps.
  onPlayback: () => void;
  onPicking: () => void;
  onDeselect: () => void;
}) {
  const t = useTokens();
  const insets = useSafeAreaInsets();
  const count = itemsOf(pick).length;
  const only = onlyItem(pick);
  const picture = only?.kind === "overlay" || only?.kind === "segment";
  return (
    <View accessibilityLabel="Tools" style={{ flexShrink: 0, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: t.border, paddingBottom: Math.max(4, insets.bottom) }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ flexGrow: 1, alignItems: "stretch", gap: 4, paddingHorizontal: 8, paddingTop: 4 }}>
        {picking ? (
          <>
            <ToolButton icon={Check} label="Done" onPress={onDeselect} />
            <View accessibilityLiveRegion="polite" style={{ minWidth: 64, flexGrow: 1, alignItems: "center", justifyContent: "center" }}>
              <T size="xs" weight="500" tabular style={{ fontSize: 11 }}>
                {`${count} picked`}
              </T>
            </View>
            <ToolButton icon={SlidersHorizontal} label="Edit" onPress={onInspect} disabled={!count} />
            <MuteButton mute={mute} />
            <ToolButton icon={Copy} label="Duplicate" onPress={() => actions?.duplicate()} disabled={!actions} />
            <ToolButton icon={ClipboardCopy} label="Copy" onPress={() => actions?.copy()} disabled={!actions} />
            <ToolButton icon={ClipboardPaste} label="Paste" onPress={() => paste?.()} disabled={!paste} />
            <ToolButton icon={Trash2} label="Delete" onPress={() => actions?.remove()} disabled={!actions} />
            <ToolButton icon={FoldHorizontal} label="Ripple" onPress={() => actions?.rippleRemove()} disabled={!actions} />
          </>
        ) : pick ? (
          <>
            <ToolButton icon={X} label="Done" onPress={onDeselect} />
            <ToolButton icon={SlidersHorizontal} label="Edit" onPress={onInspect} />
            {picture ? <ToolButton icon={Scaling} label="Transform" onPress={onTransform} /> : null}
            {onSpeed ? <ToolButton icon={FastForward} label="Speed" onPress={onSpeed} /> : null}
            {onFilters ? <ToolButton icon={SwatchBook} label="Filters" onPress={onFilters} /> : null}
            {onAdjust ? <ToolButton icon={SunMedium} label="Adjust" onPress={onAdjust} /> : null}
            {onAudioEffects ? <ToolButton icon={AudioWaveform} label="Audio effects" onPress={onAudioEffects} /> : null}
            <MuteButton mute={mute} />
            {actions ? (
              <>
                <SplitButton splitter={splitter} playback={playback} />
                <FreezeButton freezer={freezer} playback={playback} />
                <ToolButton icon={Copy} label="Duplicate" onPress={actions.duplicate} />
                <ToolButton icon={Trash2} label="Delete" onPress={actions.remove} />
                <ToolButton icon={FoldHorizontal} label="Ripple" onPress={actions.rippleRemove} />
              </>
            ) : null}
            <ToolButton icon={ListChecks} label="Pick" onPress={onPicking} />
          </>
        ) : (
          <>
            {/* Adjust sits beside the Filters tab: both are the Clip's Grade with nothing picked. */}
            {PHONE_ASSET_TABS.map((tab) => (
              <Fragment key={tab.value}>
                <ToolButton icon={tab.icon} label={tab.label} onPress={() => onAsset(tab.value)} />
                {tab.value === "filters" && onAdjust ? <ToolButton icon={SunMedium} label="Adjust" onPress={onAdjust} /> : null}
              </Fragment>
            ))}
            <SplitButton splitter={splitter} playback={playback} />
            <FreezeButton freezer={freezer} playback={playback} />
            <PlaybackButton playback={playback} onPress={onPlayback} />
            {onCompare ? <ToolButton icon={SquareSplitHorizontal} label="Compare" onPress={onCompare} /> : null}
            {onMeters ? <ToolButton icon={AudioWaveform} label="Meters" onPress={onMeters} /> : null}
            <ToolButton icon={Layers2} label="Tracks" onPress={onTracks} />
            <ToolButton icon={ListChecks} label="Pick" onPress={onPicking} />
          </>
        )}
      </ScrollView>
    </View>
  );
}

// The toolbar's Mute: Unmute, with a speaker, once every picked item with sound is Muted; off without one.
function MuteButton({ mute }: { mute: Muter | null }) {
  return mute?.muted ? (
    <ToolButton icon={Volume2} label="Unmute" onPress={mute.toggle} />
  ) : (
    <ToolButton icon={VolumeX} label="Mute" onPress={() => mute?.toggle()} disabled={!mute} />
  );
}

// A toolbar button: its icon over its name, 56 dp high and at least 64 wide (the web's min-h-14 min-w-16).
function ToolButton({
  icon: Icon,
  label,
  onPress,
  disabled = false,
  lit = false,
}: {
  icon: LucideIcon;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  // In the accent: something set away from its default, such as the rate.
  lit?: boolean;
}) {
  const t = useTokens();
  const color = lit ? t.accentText : t.muted;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: 56,
        minWidth: 64,
        flexGrow: 1,
        alignItems: "center",
        justifyContent: "center",
        gap: 4,
        borderRadius: 10,
        paddingHorizontal: 4,
        opacity: disabled ? 0.4 : 1,
        backgroundColor: pressed ? t.fill : "transparent",
      })}
    >
      <Icon size={20} color={color} />
      <T weight="500" numberOfLines={1} style={{ fontSize: 11, lineHeight: 14, color }}>
        {label}
      </T>
    </Pressable>
  );
}

// The phone toolbar's Split, enabled while the playhead is inside a picked item, or with nothing
// picked inside any.
function SplitButton({ splitter, playback }: { splitter: Splitter; playback: Playback }) {
  const splittable = usePlayback(playback, splitter.canSplit);
  return <ToolButton icon={Scissors} label="Split" onPress={splitter.split} disabled={!splittable} />;
}

// The phone toolbar's Freeze frame, enabled while the playhead is on a Segment far enough from its edges.
function FreezeButton({ freezer, playback }: { freezer: Freezer; playback: Playback }) {
  const freezable = usePlayback(playback, freezer.canFreeze);
  return <ToolButton icon={Snowflake} label="Freeze frame" onPress={freezer.freeze} disabled={!freezable} />;
}

// The phone toolbar's Playback, which says the rate whenever it isn't 1×, so that a fast preview
// isn't taken for a fast Clip.
function PlaybackButton({ playback, onPress }: { playback: Playback; onPress: () => void }) {
  const rate = usePlayback(playback, (_, p) => p.rate);
  return <ToolButton icon={Gauge} label={rate === 1 ? "Playback" : `Playback ${rate}×`} onPress={onPress} lit={rate !== 1} />;
}

// The web's sheet-in: 220 ms, its --ease-out.
const SHEET_IN_MS = 220;
const EASE_OUT = Easing.bezier(0.32, 0.72, 0, 1);
// The web's max-h-[min(60dvh,32rem)].
const SHEET_SHARE = 0.6;
const SHEET_MAX = 512;
// What the sheet leaves above it with the keyboard up: the top bar's room.
const SHEET_ROOM = 56;

// The keyboard's height while it is up, 0 while it is down.
function useKeyboardHeight(): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const shown = Keyboard.addListener("keyboardDidShow", (event) => setHeight(event.endCoordinates.height));
    const hidden = Keyboard.addListener("keyboardDidHide", () => setHeight(0));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);
  return height;
}

/**
 * A bottom sheet over the timeline (the web's phone Sheet): its title and Close, then its contents,
 * scrolling, at most 60% of the screen or 512 dp high, rising as the web's sheet-in. Not modal, as the
 * web's isn't: the player above it stays live. Android's back closes it (the web's Esc). It keeps
 * above the keyboard (KeyboardAvoidingView). With `fill`, it is that height always and its contents
 * fill it, not scrolling, for what scrolls itself (the Inspector, with its Agent tab).
 */
export function Sheet({ title, onClose, fill = false, children }: { title: string; onClose: () => void; fill?: boolean; children: ReactNode }) {
  const t = useTokens();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const { height: screen } = useWindowDimensions();
  const keyboard = useKeyboardHeight();
  const rise = useState(() => new Animated.Value(reduced ? 1 : 0))[0];
  useEffect(() => {
    Animated.timing(rise, { toValue: 1, duration: reduced ? 0 : SHEET_IN_MS, easing: EASE_OUT, useNativeDriver: true }).start();
  }, [rise, reduced]);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      close.current();
      return true;
    });
    return () => subscription.remove();
  }, []);
  const most = Math.min(screen * SHEET_SHARE, SHEET_MAX);
  const height = keyboard ? Math.max(160, Math.min(most, screen - keyboard - insets.top - SHEET_ROOM)) : most;
  return (
    <KeyboardAvoidingView behavior="padding" pointerEvents="box-none" style={{ position: "absolute", left: 0, right: 0, bottom: 0, zIndex: 40 }}>
      <Animated.View
        accessibilityLabel={title}
        style={[
          glass(t),
          {
            backgroundColor: t.dialog,
            borderBottomWidth: 0,
            borderTopLeftRadius: RADIUS.panel,
            borderTopRightRadius: RADIUS.panel,
            paddingBottom: keyboard ? 0 : insets.bottom,
            elevation: 12,
            ...(fill ? { height: height + (keyboard ? 0 : insets.bottom) } : { maxHeight: height + (keyboard ? 0 : insets.bottom) }),
            opacity: rise,
            transform: [{ translateY: rise.interpolate({ inputRange: [0, 1], outputRange: [48, 0] }) }],
          },
        ]}
      >
        <View style={{ minHeight: 48, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8, paddingLeft: 16, paddingRight: 8, paddingTop: 4 }}>
          <T weight="600" role="header" numberOfLines={1} style={{ flexShrink: 1 }}>
            {title}
          </T>
          <Button variant="ghost" size="icon" onPress={onClose} accessibilityLabel="Close">
            <X size={18} color={t.muted} />
          </Button>
        </View>
        {fill ? (
          <View style={{ flex: 1, minHeight: 0, paddingHorizontal: 16, paddingBottom: 8 }}>{children}</View>
        ) : (
          <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 16 }} keyboardShouldPersistTaps="handled" overScrollMode="never">
            {children}
          </ScrollView>
        )}
      </Animated.View>
    </KeyboardAvoidingView>
  );
}

// The timeline toolbar's first group: undo and redo, next to the edits they take back.
export function HistoryTools({ history }: { history: EditHistory<AdvancedEdits> }) {
  const t = useTokens();
  return (
    <>
      <Button variant="ghost" size="icon" onPress={history.undo} disabled={!history.canUndo} accessibilityLabel="Undo">
        <Undo2 size={17} color={t.muted} />
      </Button>
      <Button variant="ghost" size="icon" onPress={history.redo} disabled={!history.canRedo} accessibilityLabel="Redo">
        <Redo2 size={17} color={t.muted} />
      </Button>
    </>
  );
}

// The timeline toolbar's adding group: Text opens the Text sheet, Audio the Media sheet on its Audio category.
export function AddTools({ onText, onAudio }: { onText: () => void; onAudio: () => void }) {
  const t = useTokens();
  return (
    <>
      <Button variant="ghost" size="icon" onPress={onText} accessibilityLabel="Add text">
        <Type size={17} color={t.muted} />
      </Button>
      <Button variant="ghost" size="icon" onPress={onAudio} accessibilityLabel="Add audio">
        <Volume2 size={17} color={t.muted} />
      </Button>
    </>
  );
}

/**
 * The timeline bar's buttons: split at the playhead (the picked items, or with nothing picked
 * everything there); freeze frame; for the picked items, duplicate, copy and delete; and paste what
 * the Clipboard holds (`paste`).
 */
export function ItemTools({
  actions,
  splitter,
  freezer,
  playback,
  paste,
}: {
  actions: ItemActions | null;
  splitter: Splitter;
  freezer: Freezer;
  playback: Playback;
  paste: (() => void) | null;
}) {
  const t = useTokens();
  const splittable = usePlayback(playback, splitter.canSplit);
  const freezable = usePlayback(playback, freezer.canFreeze);
  return (
    <>
      <Button variant="ghost" size="icon" onPress={splitter.split} disabled={!splittable} accessibilityLabel="Split at the playhead">
        <Scissors size={17} color={t.muted} />
      </Button>
      <Button variant="ghost" size="icon" onPress={freezer.freeze} disabled={!freezable} accessibilityLabel="Freeze frame">
        <Snowflake size={17} color={t.muted} />
      </Button>
      <Button variant="ghost" size="icon" onPress={actions?.duplicate} disabled={!actions} accessibilityLabel="Duplicate">
        <Copy size={17} color={t.muted} />
      </Button>
      <Button variant="ghost" size="icon" onPress={actions?.copy} disabled={!actions} accessibilityLabel="Copy">
        <ClipboardCopy size={17} color={t.muted} />
      </Button>
      <Button variant="ghost" size="icon" onPress={() => paste?.()} disabled={!paste} accessibilityLabel="Paste at the playhead">
        <ClipboardPaste size={17} color={t.muted} />
      </Button>
      <Button variant="ghost" size="icon" onPress={actions?.remove} disabled={!actions} accessibilityLabel="Delete">
        <Trash2 size={17} color={t.muted} />
      </Button>
    </>
  );
}

/**
 * The deck Transport's buttons either side of Play: `before`, go to the start and a frame back;
 * `after`, a frame on and go to the last frame, each by its command (commands.ts), off at its end of
 * the Clip.
 */
export function DeckButtons({ side, playback, fps, commands }: { side: "before" | "after"; playback: Playback; fps: number; commands: Commands }) {
  const t = useTokens();
  const first = usePlayback(playback, (time) => onFrame(time, fps) <= 0);
  const last = usePlayback(playback, (time, p) => onFrame(time, fps) >= lastFrame(p.duration, fps));
  return side === "before" ? (
    <>
      <Button variant="ghost" size="icon" onPress={commands.start} disabled={first} accessibilityLabel="Go to start">
        <SkipBack size={18} color={t.muted} />
      </Button>
      <Button variant="ghost" size="icon" onPress={commands["step-back"]} disabled={first} accessibilityLabel="One frame back">
        <StepBack size={18} color={t.muted} />
      </Button>
    </>
  ) : (
    <>
      <Button variant="ghost" size="icon" onPress={commands["step-forward"]} disabled={last} accessibilityLabel="One frame forward">
        <StepForward size={18} color={t.muted} />
      </Button>
      <Button variant="ghost" size="icon" onPress={commands.end} disabled={last} accessibilityLabel="Go to end">
        <SkipForward size={18} color={t.muted} />
      </Button>
    </>
  );
}

/** The player panel's header line: the Canvas in output pixels and the frame rate, e.g. "1080 × 1920 · 30 fps". */
export function previewFormat(canvas: { width: number; height: number }, fps: number): string {
  return `${canvas.width} × ${canvas.height} · ${Number(fps.toFixed(2))} fps`;
}

// From this width on (the web's @[26rem]), the header has room for the format.
const FORMAT_SHOWN_DP = 416;

/** The player panel's header: "Preview", the Canvas and frame rate (previewFormat) where it fits, and `picker` (the Canvas Aspect). */
export function PreviewHeader({ format, picker }: { format: string; picker?: ReactNode }) {
  const t = useTokens();
  const [width, setWidth] = useState(0);
  const roomy = width >= FORMAT_SHOWN_DP;
  return (
    <View
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={{ minHeight: 44, flexShrink: 0, flexDirection: "row", alignItems: "center", gap: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.border, paddingHorizontal: 12, paddingVertical: 4 }}
    >
      <T size="sm" weight="600" role="header" style={{ flexShrink: 0 }}>
        Preview
      </T>
      {roomy ? (
        <T size="xs" tone="muted" tabular numberOfLines={1} style={{ flex: 1, minWidth: 0, textAlign: "center" }}>
          {format}
        </T>
      ) : (
        <View style={{ flex: 1 }} />
      )}
      <View style={{ flexShrink: 0 }}>{picker}</View>
    </View>
  );
}

const RATE_CHOICES = RATES.map((rate) => ({ value: String(rate), label: `${rate}×` }));

/**
 * The phone's Playback sheet: the preview's rate; In, Out, Loop and Clear of the Loop Region
 * (`region`, played while `looping`); and the playhead to the previous or next of `editPoints`. Each
 * button runs the command of its key (commands.ts); a jump is off when there is no Edit Point past
 * the playhead that way.
 */
export function PlaybackPanel({
  playback,
  commands,
  region,
  looping,
  editPoints,
  fps,
}: {
  playback: Playback;
  commands: Commands;
  region: LoopRegion | null;
  looping: boolean;
  editPoints: number[];
  fps: number;
}) {
  const t = useTokens();
  const rate = usePlayback(playback, (_, p) => p.rate);
  const before = usePlayback(playback, (time) => previousEditPoint(editPoints, time, fps) !== null);
  // The Clip's end is jumped to on its last frame, so there is nothing after that.
  const after = usePlayback(playback, (time, p) => nextEditPoint(editPoints, time, fps) !== null && onFrame(time, fps) < lastFrame(p.duration, fps));
  const cell = { flex: 1 } as const;
  return (
    <View style={{ gap: 20 }}>
      <Segmented legend="Rate" options={RATE_CHOICES} value={String(rate)} onChange={(value) => playback.setRate(Number(value))} />
      <View style={{ gap: 8 }}>
        <View style={{ flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
          <T size="sm" weight="500" role="header">
            Loop Region
          </T>
          <View accessibilityLiveRegion="polite">
            <T size="xs" tone="muted" tabular>
              {region ? `${formatPrecise(region.in)} to ${formatPrecise(region.out)}${looping ? ", looping" : ""}` : "No marks"}
            </T>
          </View>
        </View>
        <View style={{ flexDirection: "row", gap: 8 }}>
          <Button onPress={commands["mark-in"]} accessibilityLabel="Mark In at the playhead" style={cell}>
            In
          </Button>
          <Button onPress={commands["mark-out"]} accessibilityLabel="Mark Out at the playhead" style={cell}>
            Out
          </Button>
          <Button onPress={commands.loop} accessibilityLabel={looping ? "Loop on" : "Loop"} style={cell}>
            <T weight="500" style={{ color: looping ? t.accentText : t.text }}>
              Loop
            </T>
          </Button>
          <Button onPress={commands["clear-marks"]} disabled={!region} accessibilityLabel="Clear the marks and stop looping" style={cell}>
            Clear
          </Button>
        </View>
      </View>
      <View style={{ gap: 8 }}>
        <T size="sm" weight="500" role="header">
          Edit Points
        </T>
        <View style={{ flexDirection: "row", gap: 8 }}>
          <Button onPress={commands["edit-point-previous"]} disabled={!before} leading={ArrowLeftToLine} style={cell}>
            Previous
          </Button>
          <Button onPress={commands["edit-point-next"]} disabled={!after} icon={ArrowRightToLine} style={cell}>
            Next
          </Button>
        </View>
      </View>
    </View>
  );
}
