// Ported from frontend/src/pages/job/advanced/ItemMenu.tsx (keep in step with the web), with the
// SoundMenu that frontend/src/pages/job/advanced/AdvancedEdit.tsx opens with it.
import { useCallback } from "react";
import { Pressable, View } from "react-native";

import type { ItemSound } from "@/shared/pages/job/advanced/itemSound";
import type { ItemRef } from "@/shared/pages/job/advanced/pick";
import { Sheet, T } from "@/ui/components";
import { TAP, useTokens } from "@/ui/theme";

export interface MenuEntry {
  label: string;
  onSelect: () => void;
  // Why it can't be chosen now, which it then says as its description.
  disabled?: string | null;
}

/**
 * A Timeline item's context menu. On the web a popover at `at` (where it was right-clicked); a phone
 * shows a menu as a sheet rising from the bottom (MenuSheet's look), so `at` is taken and not used.
 * An entry that can't be chosen says why under its label. Back, a tap outside or choosing one closes it.
 */
export function ItemMenu({ label, at: _at, entries, onClose }: { label: string; at?: { x: number; y: number }; entries: MenuEntry[]; onClose: () => void }) {
  const t = useTokens();
  return (
    <Sheet open onClose={onClose} title={label}>
      <View accessibilityRole="menu" accessibilityLabel={label}>
        {entries.map((entry) => (
          <Pressable
            key={entry.label}
            accessibilityRole="menuitem"
            accessibilityState={{ disabled: !!entry.disabled }}
            accessibilityHint={entry.disabled ?? undefined}
            onPress={() => {
              if (entry.disabled) return;
              onClose();
              entry.onSelect();
            }}
            style={({ pressed }) => ({
              minHeight: TAP,
              justifyContent: "center",
              borderRadius: 10,
              paddingHorizontal: 12,
              paddingVertical: 6,
              opacity: entry.disabled ? 0.6 : 1,
              backgroundColor: pressed && !entry.disabled ? t.fill : "transparent",
            })}
          >
            <T>{entry.label}</T>
            {entry.disabled ? (
              <T size="xs" tone="muted">
                {entry.disabled}
              </T>
            ) : null}
          </Pressable>
        ))}
      </View>
    </Sheet>
  );
}

/**
 * A Segment's, Music Clip's or Overlay's context menu (AdvancedEdit.tsx' SoundMenu): Detach or
 * Reattach audio where offered (`detaching`), then Save sound as WAV, off while another is being made
 * or when the item has no sound to save. It closes itself, unless another has opened since. On a phone
 * it opens from a long press on the item (`at` is kept for the web's shape, and not used).
 */
export function SoundMenu({
  opened,
  sound,
  detaching,
  saving,
  onSave,
  onClose,
}: {
  opened: { item: ItemRef; at: { x: number; y: number } };
  sound: ItemSound | null;
  detaching: MenuEntry[];
  saving: boolean;
  onSave: (sound: ItemSound) => void;
  onClose: (close: (now: typeof opened | null) => typeof opened | null) => void;
}) {
  const close = useCallback(() => onClose((now) => (now === opened ? null : now)), [onClose, opened]);
  if (!sound) return null;
  return (
    <ItemMenu
      key={`${opened.item.kind}:${opened.item.id}:${opened.at.x}:${opened.at.y}`}
      label={sound.name}
      at={opened.at}
      entries={[...detaching, { label: "Save sound as WAV", onSelect: () => onSave(sound), disabled: sound.silent ?? (saving ? "A WAV is being made" : null) }]}
      onClose={close}
    />
  );
}
