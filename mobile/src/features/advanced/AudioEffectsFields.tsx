// Ported from frontend/src/pages/job/advanced/AudioEffectsFields.tsx (keep in step with the web).
import { ChevronDown, ChevronUp, Plus, Search, SlidersHorizontal, Trash2, X } from "lucide-react-native";
import { Fragment, useState, type ReactNode } from "react";
import { Pressable, TextInput, View, type ViewStyle } from "react-native";

import { isColourSetting, type AudioEffect, type AudioEffectKind, type AudioEffectSetting, type ColourSetting, type VideoEffectSetting } from "@/shared/api";
import { CLEAN_SWITCHES, isCleanSwitch, libraryOf, useAudioEffects, type CleanSwitchId } from "@/shared/audioEffects";
import {
  addAudioEffect,
  cleanSwitches,
  moveAudioEffect,
  removeAllAudioEffects,
  removeAudioEffect,
  setAudioEffectEnabled,
  setAudioEffectSetting,
  setCleanSetting,
  setCleanSwitch,
  sharedStack,
  stackedItems,
  type CleanSwitch,
  type Outcome,
  type StackRef,
} from "@/shared/pages/job/advanced/actions";
import type { AdvancedEdits } from "@/shared/pages/job/advanced/edits";
import type { Pick } from "@/shared/pages/job/advanced/pick";
import { Button, Sheet, Spin, Switch, T, TYPE } from "@/ui/components";
import { Slider, withAlpha } from "@/ui/fields";
import { TAP, useTokens } from "@/ui/theme";
import { starredOnly, useStarredEffects } from "@/shared/starredEffects";
import { Mixed } from "@/features/editor/StyleFields";
import { NO_STARRED, StarButton, StarredChip } from "./Stars";

/** What the Audio Effects section shows and does (AudioEffectsFields' props but the catalogue). */
export interface AudioEffectControls {
  // The picked stack, or "mixed" when the picked items' stacks differ.
  stack: AudioEffect[] | "mixed";
  // The Clean switches (Reduce noise, Enhance voice, Normalize loudness), on, off or Mixed.
  clean: Record<CleanSwitchId, CleanSwitch>;
  // While any picked item's Effected copy is being made (ticket 03 feeds it).
  preparing: boolean;
  onAdd: (kind: AudioEffectKind) => void;
  onMove: (index: number, delta: -1 | 1) => void;
  onEnabled: (index: number, enabled: boolean) => void;
  onRemove: (index: number) => void;
  // A setting's slider, each drag one change of its group.
  onSetting: (index: number, setting: AudioEffectSetting, value: number) => void;
  onRemoveAll: () => void;
  // A Clean switch turned on or off on every picked item with sound.
  onClean: (kind: AudioEffectKind, on: boolean) => void;
  // A Clean switch's slider, on every picked item that has it; each drag one change of its group.
  onCleanSetting: (id: CleanSwitchId, setting: AudioEffectSetting, value: number) => void;
}

/**
 * The Audio Effects section's controls for the Pick's items with sound (actions.ts' stackedItems),
 * each change one step of undo (a slider's drag one, by its group); null when none with sound is
 * picked, as with a Freeze frame or an image Overlay. `preparing` says whether any of those items'
 * Effected copies is being made. The Inspector and the phone's sheet both draw from it.
 */
export function audioEffectChanges(
  scene: { edits: AdvancedEdits; pick: Pick },
  sounded: (media: string) => boolean,
  onEdits: (edits: AdvancedEdits, group?: string) => void,
  preparing: (items: StackRef[]) => boolean = () => false,
): AudioEffectControls | null {
  const stack = sharedStack(scene, sounded);
  const clean = cleanSwitches(scene, sounded);
  if (stack === null || clean === null) return null;
  const items = stackedItems(scene, sounded);
  const apply = (outcome: Outcome | null, group?: string) => {
    if (outcome) onEdits(outcome.edits, group);
  };
  const ids = items.map((item) => item.id).join(",");
  return {
    stack,
    clean,
    preparing: preparing(items),
    onAdd: (kind) => apply(addAudioEffect(scene, sounded, kind)),
    onMove: (index, delta) => apply(moveAudioEffect(scene, sounded, index, delta)),
    onEnabled: (index, enabled) => apply(setAudioEffectEnabled(scene, sounded, index, enabled)),
    onRemove: (index) => apply(removeAudioEffect(scene, sounded, index)),
    onSetting: (index, setting, value) => apply(setAudioEffectSetting(scene, sounded, index, setting, value), `effects:${ids}:${index}:${setting.key}`),
    onRemoveAll: () => apply(removeAllAudioEffects(scene, sounded)),
    onClean: (kind, on) => apply(setCleanSwitch(scene, sounded, kind, on)),
    onCleanSetting: (id, setting, value) => apply(setCleanSetting(scene, sounded, id, setting, value), `clean:${ids}:${id}:${setting.key}`),
  };
}

// A setting's value as its slider shows it: to its step's decimals, with its unit.
export function formatSetting({ step, unit }: AudioEffectSetting) {
  const decimals = Math.min(3, (String(step).split(".")[1] ?? "").length);
  return (value: number) => `${value.toFixed(decimals)}${unit ? (unit === "%" ? "%" : ` ${unit}`) : ""}`;
}

/**
 * The Audio Effects section (ADR 0017), after an item's volume and fades: the Clean switches, each
 * with its slider when on; its stack, one row per effect in the order they are heard (the switches'
 * entries aren't rows); and Add effect, opening the library. With several items picked whose stacks
 * differ, it says Mixed and offers Remove all effects. `kinds` is the catalogue's by default.
 *
 * On the phone it is always in a sheet (the web's `in-data-sheet:`): the sheet's title names it, so
 * its own heading is for the screen reader only, and it has no rule above it.
 */
export function AudioEffectsFields({ kinds: given, ...controls }: AudioEffectControls & { kinds?: AudioEffectKind[] | null }) {
  const t = useTokens();
  const listed = useAudioEffects();
  const kinds = given ?? listed;
  const { stack, preparing, onAdd, onRemoveAll } = controls;
  return (
    <View accessibilityLabel="Audio effects" style={{ minWidth: 0, gap: 12 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <View accessible accessibilityRole="header" accessibilityLabel="Audio effects" style={{ width: 1, height: 1, opacity: 0 }} />
        <AddEffect kinds={kinds} onAdd={onAdd} />
      </View>
      {preparing ? (
        <View accessibilityLiveRegion="polite" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Spin size={15} color={t.muted} />
          <T size="sm" tone="muted">
            Preparing effects…
          </T>
        </View>
      ) : null}
      <CleanSwitches kinds={kinds} {...controls} />
      {stack === "mixed" ? (
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flexShrink: 1 }}>
            <Mixed />
            <T size="sm" tone="muted" style={{ flexShrink: 1 }}>
              The selected items have different effects.
            </T>
          </View>
          <Button size="sm" variant="ghost" style={{ minHeight: TAP }} onPress={onRemoveAll}>
            <X size={15} color={t.muted} />
            <T size="sm" weight="500" tone="muted">
              Remove all effects
            </T>
          </Button>
        </View>
      ) : (
        <EffectRows stack={stack} kinds={kinds} controls={controls} />
      )}
    </View>
  );
}

// The Clean switches, in CLEAN_SWITCHES' order, each with its intensity slider while it is on for
// every picked item (Mixed while only some have it: switched on, it is on for all).
function CleanSwitches({ kinds, clean, onClean, onCleanSetting }: AudioEffectControls & { kinds: AudioEffectKind[] | null }) {
  const shown = CLEAN_SWITCHES.flatMap((id) => kinds?.find((kind) => kind.id === id) ?? []);
  if (!shown.length) return null;
  return (
    <View style={{ gap: 4 }}>
      {shown.map((kind) => (
        <CleanSwitchRow key={kind.id} kind={kind} state={clean[kind.id as CleanSwitchId]} onClean={onClean} onCleanSetting={onCleanSetting} />
      ))}
    </View>
  );
}

function CleanSwitchRow({
  kind,
  state,
  onClean,
  onCleanSetting,
}: {
  kind: AudioEffectKind;
  state: CleanSwitch;
  onClean: AudioEffectControls["onClean"];
  onCleanSetting: AudioEffectControls["onCleanSetting"];
}) {
  const intensity = kind.settings.find((setting) => setting.intensity);
  return (
    <View>
      <Switch checked={state.on === true} onChange={(on) => onClean(kind, on)} label={kind.description ? `${kind.name}: ${kind.description}` : kind.name}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8, minWidth: 0, flexShrink: 1 }}>
          <T size="sm" weight="500" style={{ flexShrink: 1 }}>
            {kind.name}
          </T>
          {state.on === "mixed" ? <Mixed /> : null}
        </View>
      </Switch>
      {state.on === true && intensity && state.params ? (
        <Slider
          label={intensity.label}
          value={state.params[intensity.key] ?? intensity.default}
          min={intensity.min}
          max={intensity.max}
          step={intensity.step}
          format={formatSetting(intensity)}
          onChange={(value) => onCleanSetting(kind.id as CleanSwitchId, intensity, value)}
        />
      ) : null}
    </View>
  );
}

// The stack's rows: its entries but the Clean switches', each at its place in the stack.
function EffectRows({ stack, kinds, controls }: { stack: AudioEffect[]; kinds: AudioEffectKind[] | null; controls: AudioEffectControls }) {
  const rows = stack.flatMap((entry, index) => (isCleanSwitch(entry.id) ? [] : [{ entry, index }]));
  if (!rows.length) {
    return (
      <T size="sm" tone="muted">
        No effects. Add one to change how this sound is heard.
      </T>
    );
  }
  return (
    <View accessibilityRole="list" style={{ gap: 8 }}>
      {rows.map(({ entry, index }, row) => (
        <EffectRow
          key={`${index}:${entry.id}`}
          entry={entry}
          kind={kinds?.find((kind) => kind.id === entry.id)}
          index={index}
          first={row === 0}
          last={row === rows.length - 1}
          {...controls}
        />
      ))}
    </View>
  );
}

// What an effect stack's row does (an Audio Effect's, or a Video Effect's: VideoEffectsFields).
export type RowControls = { [K in "onMove" | "onEnabled" | "onRemove" | "onSetting"]: AudioEffectControls[K] };

// A row's icon buttons (More, up, down, remove), a finger's size (the web's in-data-sheet:min-h-11 min-w-11).
export const ROW_BUTTON: ViewStyle = { minHeight: TAP, minWidth: TAP };

// A row's icon button: ghost, xs, the size of a finger.
function RowButton({ label, icon: Icon, onPress, disabled }: { label: string; icon: typeof ChevronUp; onPress: () => void; disabled?: boolean }) {
  const t = useTokens();
  return (
    <Button variant="ghost" size="xs" style={ROW_BUTTON} onPress={onPress} disabled={disabled} accessibilityLabel={label}>
      <Icon size={16} color={t.muted} />
    </Button>
  );
}

// One entry of the stack: its name, on/off, up, down, remove; its intensity slider; and its other
// settings in a "More" sheet. Also a Video Effect's row (VideoEffectsFields), whose colour setting
// (a key's colour) is drawn by `colourField`.
export function EffectRow({
  entry,
  kind,
  index,
  first,
  last,
  onMove,
  onEnabled,
  onRemove,
  onSetting,
  colourField,
}: RowControls & {
  entry: AudioEffect | { id: string; params: Record<string, number | string>; enabled: boolean };
  kind: { name: string; description: string; settings: VideoEffectSetting[] } | undefined;
  index: number;
  first: boolean;
  last: boolean;
  colourField?: (setting: ColourSetting, value: string) => ReactNode;
}) {
  const t = useTokens();
  const name = kind?.name ?? entry.id;
  const intensity = kind?.settings.find((setting): setting is AudioEffectSetting => setting.intensity && !isColourSetting(setting));
  const others = kind?.settings.filter((setting) => setting !== intensity) ?? [];
  const field = (setting: VideoEffectSetting) => {
    if (!isColourSetting(setting)) return slider(setting);
    const value = entry.params[setting.key];
    return <Fragment key={setting.key}>{colourField?.(setting, typeof value === "string" ? value : setting.default)}</Fragment>;
  };
  const slider = (setting: AudioEffectSetting) => (
    <Slider
      key={setting.key}
      label={setting.label}
      value={Number(entry.params[setting.key] ?? setting.default)}
      min={setting.min}
      max={setting.max}
      step={setting.step}
      format={formatSetting(setting)}
      disabled={!entry.enabled}
      onChange={(value) => onSetting(index, setting, value)}
    />
  );
  return (
    <View accessibilityRole="none" style={{ gap: 4, borderRadius: 10, backgroundColor: withAlpha(t.fill, 0.6), padding: 8 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Switch checked={entry.enabled} onChange={(on) => onEnabled(index, on)} label={kind?.description ? `${name}: ${kind.description}` : name}>
            <T size="sm" weight="500" tone={entry.enabled ? "text" : "muted"} numberOfLines={1} style={{ flexShrink: 1 }}>
              {name}
            </T>
          </Switch>
        </View>
        <View style={{ flexDirection: "row", flexShrink: 0 }}>
          {others.length > 0 ? <MoreSettings name={name} settings={others} field={field} /> : null}
          <RowButton label={`Move ${name} up`} icon={ChevronUp} onPress={() => onMove(index, -1)} disabled={first} />
          <RowButton label={`Move ${name} down`} icon={ChevronDown} onPress={() => onMove(index, 1)} disabled={last} />
          <RowButton label={`Remove ${name}`} icon={Trash2} onPress={() => onRemove(index)} />
        </View>
      </View>
      {intensity ? slider(intensity) : null}
    </View>
  );
}

// An effect's settings other than its intensity, in a sheet from its "More" button (the web's popover).
function MoreSettings({ name, settings, field }: { name: string; settings: VideoEffectSetting[]; field: (setting: VideoEffectSetting) => ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <RowButton label={`More settings of ${name}`} icon={SlidersHorizontal} onPress={() => setOpen(true)} />
      <Sheet open={open} onClose={() => setOpen(false)} title={name}>
        <View accessibilityLabel={`${name} settings`} style={{ gap: 12, paddingHorizontal: 12, paddingBottom: 8 }}>
          {settings.map(field)}
        </View>
      </Sheet>
    </>
  );
}

/** The library's search field: a magnifier and a text input in the inset look (the web's `type="search"`). */
export function SearchField({ value, onChange, placeholder, label }: { value: string; onChange: (value: string) => void; placeholder: string; label: string }) {
  const t = useTokens();
  return (
    <View style={{ minHeight: TAP, flexDirection: "row", alignItems: "center", gap: 8, borderRadius: 10, borderWidth: 1, borderColor: t.border, backgroundColor: t.fill, paddingHorizontal: 8 }}>
      <Search size={15} color={t.muted} />
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={t.muted}
        accessibilityLabel={label}
        autoComplete="off"
        autoCorrect={false}
        returnKeyType="search"
        selectionColor={t.accent}
        cursorColor={t.accent}
        style={[TYPE.base, { flex: 1, minWidth: 0, minHeight: TAP, paddingVertical: 6, color: t.text }]}
      />
    </View>
  );
}

// Add effect: a sheet of the library (libraryOf), searched as it is typed; a tap on an effect adds
// it at the bottom of the stack and closes the sheet. Each has a star, and the Starred chip keeps the
// library to the starred ones.
function AddEffect({ kinds, onAdd }: { kinds: AudioEffectKind[] | null; onAdd: (kind: AudioEffectKind) => void }) {
  const t = useTokens();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const stars = useStarredEffects();
  const [starredShown, setStarredShown] = useState(false);
  const groups = kinds ? libraryOf(starredOnly(kinds, stars, starredShown), query) : [];
  return (
    <>
      <Button size="sm" variant="ghost" style={{ minHeight: TAP }} onPress={() => setOpen(true)} accessibilityLabel="Add effect">
        <Plus size={15} color={t.muted} />
        <T size="sm" weight="500" tone="muted">
          Add effect
        </T>
      </Button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Add an audio effect">
        <View style={{ gap: 8, paddingHorizontal: 8, paddingBottom: 8 }}>
          <StarredChip on={starredShown} onChange={setStarredShown} />
          <SearchField value={query} onChange={setQuery} placeholder="Search effects" label="Search effects" />
          {kinds === null ? (
            <T size="sm" tone="muted" style={{ paddingHorizontal: 8, paddingVertical: 4 }}>
              Loading the effects…
            </T>
          ) : groups.length === 0 ? (
            <T size="sm" tone="muted" style={{ paddingHorizontal: 8, paddingVertical: 4 }}>
              {starredShown && !query.trim() ? NO_STARRED : `No effect matches “${query.trim()}”.`}
            </T>
          ) : (
            groups.map(({ group, effects }) => (
              <View key={group} accessibilityLabel={group}>
                <T size="xs" weight="600" tone="muted" style={{ paddingHorizontal: 8, paddingTop: 4, paddingBottom: 2 }}>
                  {group}
                </T>
                {effects.map((kind) => (
                  <View key={kind.id} style={{ flexDirection: "row", alignItems: "flex-start", gap: 4 }}>
                    <Pressable
                      accessibilityRole="button"
                      onPress={() => {
                        onAdd(kind);
                        setOpen(false);
                      }}
                      style={({ pressed }) => ({
                        flex: 1,
                        minHeight: TAP,
                        justifyContent: "center",
                        borderRadius: 6,
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                        backgroundColor: pressed ? t.fill : "transparent",
                      })}
                    >
                      <T size="sm">{kind.name}</T>
                      {kind.description ? (
                        <T size="xs" tone="muted">
                          {kind.description}
                        </T>
                      ) : null}
                    </Pressable>
                    <StarButton id={kind.id} name={kind.name} starred={!!stars?.includes(kind.id)} />
                  </View>
                ))}
              </View>
            ))
          )}
        </View>
      </Sheet>
    </>
  );
}
