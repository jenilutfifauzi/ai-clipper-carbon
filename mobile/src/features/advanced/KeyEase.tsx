// Ported from frontend/src/pages/job/advanced/KeyEase.tsx (keep in step with the web).
import { Check, ChevronDown } from "lucide-react-native";
import { useContext, useState } from "react";
import { Pressable, Text, View } from "react-native";

import type { Ease, KeyProperty, MediaItem } from "@/shared/api";
import { EASE_PRESETS, easedKey, easeName, keyAt, setEase, type EaseName } from "@/shared/pages/job/advanced/keyActions";
import { activeKey, heldKeyTime, keyedItem, keyRows, keyTime, setItemKeys } from "@/shared/pages/job/advanced/keying";
import { Sheet, T, TYPE } from "@/ui/components";
import { RADIUS, TAP, useTokens } from "@/ui/theme";
import { KeyingContext, useKeyTime, usePickedKeyed, type Keying } from "./KeyCluster";

/** Each keyable property's name, its unit, and how many of them make one of its value. */
export const KEY_FIELDS: Record<KeyProperty, { label: string; unit: string; scale: number }> = {
  x: { label: "X", unit: "px", scale: 1 },
  y: { label: "Y", unit: "px", scale: 1 },
  scale: { label: "Scale", unit: "%", scale: 100 },
  rotation: { label: "Rotation", unit: "°", scale: 1 },
  opacity: { label: "Opacity", unit: "%", scale: 100 },
  volume: { label: "Volume", unit: "%", scale: 100 },
};

// The Ease select's choices: the presets, and Custom, which a handle's drag makes (not picked here).
const EASE_CHOICES: { value: EaseName; label: string }[] = [...EASE_PRESETS.map(({ name, label }) => ({ value: name, label })), { value: "custom", label: "Custom" }];

/**
 * How a Keyframe is eased into (`value`; null when there is none to ease): one of the presets picked
 * from a sheet. Custom is shown, not picked. As large as a phone's sheet's other fields (the web's
 * `in-data-sheet:` look): its label on the left, the 44 px field on the right. A phone has no
 * tooltip: the web's title is the field's accessibility hint.
 */
export function EaseSelect({ label = "Ease", value, disabled, onChange }: { label?: string; value: EaseName | null; disabled: boolean; onChange: (ease: Ease) => void }) {
  const t = useTokens();
  const [open, setOpen] = useState(false);
  const shown = value === null ? "None" : (EASE_CHOICES.find((choice) => choice.value === value)?.label ?? value);
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
      <T size="sm" weight="500" style={{ flexShrink: 1 }}>
        {label}
      </T>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${shown}`}
        accessibilityHint={value === null ? "No Keyframe at the playhead or after it eases in" : "How the Keyframe at the playhead, or the next one, is eased into"}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={() => setOpen(true)}
        style={{
          minHeight: TAP,
          minWidth: 160,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: t.border,
          backgroundColor: t.fill,
          paddingLeft: 12,
          paddingRight: 36,
          justifyContent: "center",
          opacity: disabled ? 0.5 : 1,
        }}
      >
        <Text numberOfLines={1} style={[TYPE.base, { color: t.text }]}>
          {shown}
        </Text>
        <View pointerEvents="none" style={{ position: "absolute", right: 12 }}>
          <ChevronDown size={16} color={t.muted} />
        </View>
      </Pressable>
      <Sheet open={open} onClose={() => setOpen(false)} title={label}>
        {EASE_CHOICES.map((choice) => {
          const custom = choice.value === "custom";
          return (
            <Pressable
              key={choice.value}
              accessibilityRole="radio"
              accessibilityState={{ checked: choice.value === value, disabled: custom }}
              disabled={custom}
              onPress={() => {
                setOpen(false);
                const preset = EASE_PRESETS.find((each) => each.name === choice.value);
                if (preset) onChange(preset.ease);
              }}
              style={({ pressed }) => [
                { minHeight: TAP, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 12, borderRadius: RADIUS.control, opacity: custom ? 0.5 : 1 },
                pressed && { backgroundColor: t.fill },
              ]}
            >
              <Text style={[TYPE.base, { flex: 1, color: t.text }]}>{choice.label}</Text>
              {choice.value === value ? <Check size={18} color={t.accentText} /> : null}
            </Pressable>
          );
        })}
      </Sheet>
    </View>
  );
}

/**
 * On a phone, where the Keyframes pane isn't, the sheet's Ease picker (ADR 0008): of the picked
 * item's Keyframe at the playhead, or of the next eased one, on its active row (activeKey) when that
 * is keyed, else on its first keyed property, as one change: of those the sheet shows (`shown`, all
 * by default). Nothing while the item has none of them keyed; off with the playhead outside it.
 */
export function SheetEase({ mediaById, shown }: { mediaById: Map<string, MediaItem>; shown?: readonly KeyProperty[] }) {
  const keying = useContext(KeyingContext);
  return keying ? <Picker keying={keying} mediaById={mediaById} shown={shown} /> : null;
}

function Picker({ keying, mediaById, shown }: { keying: Keying; mediaById: Map<string, MediaItem>; shown?: readonly KeyProperty[] }) {
  const t = useTokens();
  const time = useKeyTime(keying.playback);
  const ref = usePickedKeyed(keying, keying.playback);
  const item = ref && keyedItem(keying.edits, ref, keying.track, keying.plan);
  if (!ref || !item) return null;
  const keyed = keyRows(keying.edits, ref, mediaById).filter((prop) => item.keys[prop]?.length && (!shown || shown.includes(prop)));
  if (!keyed.length) return null;
  const prop = activeKey(keyed, item.keys, keying.touched ?? null);
  const list = item.keys[prop] ?? [];
  const at = keyTime(item, time);
  const held = at ?? heldKeyTime(item, time);
  const index = easedKey(list, held);
  const { label } = KEY_FIELDS[prop];
  const note =
    at === null ? "Put the playhead on it to change its Ease." : index < 0 ? `No ${label} Keyframe here or after it eases in.` : keyAt(list, at) !== index ? `Of the next ${label} Keyframe.` : null;
  return (
    <View style={{ marginBottom: 16, gap: 4, borderBottomWidth: 1, borderBottomColor: t.border, paddingBottom: 12 }}>
      <EaseSelect
        label={`${label} Ease`}
        value={index >= 0 ? easeName(list[index].ease) : null}
        disabled={index < 0 || at === null}
        onChange={(ease) => {
          const outcome = setItemKeys(keying, ref, prop, setEase(list, index, ease));
          if (outcome) keying.onEdits(outcome.edits);
        }}
      />
      {note ? (
        <T size="sm" tone="muted">
          {note}
        </T>
      ) : null}
    </View>
  );
}
