// The web's popover menus (components/Menu.tsx's Menu and MenuItem) as a phone shows a menu: a sheet
// rising from the bottom. Unlike ui/extras' MenuSheet, an item can be off (`disabled`), carry a
// second line (`detail`), or keep the sheet open (`keepOpen`: one that switches its list).
import type { LucideIcon } from "lucide-react-native";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";

import { Sheet, T } from "@/ui/components";
import { TAP, useTokens } from "@/ui/theme";

export type ActionItem = {
  key?: string;
  label: string;
  detail?: string;
  icon?: LucideIcon;
  disabled?: boolean;
  danger?: boolean;
  keepOpen?: boolean;
  onPress: () => void;
};

export function ActionSheet({ open, onClose, title, items, footer }: { open: boolean; onClose: () => void; title?: string; items: ActionItem[]; footer?: ReactNode }) {
  const t = useTokens();
  return (
    <Sheet open={open} onClose={onClose} title={title}>
      {items.map((item) => (
        <Pressable
          key={item.key ?? item.label}
          accessibilityRole="menuitem"
          accessibilityState={{ disabled: !!item.disabled }}
          disabled={item.disabled}
          onPress={() => {
            if (!item.keepOpen) onClose();
            item.onPress();
          }}
          style={({ pressed }) => ({
            minHeight: TAP,
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
            paddingHorizontal: 12,
            paddingVertical: item.detail ? 6 : 0,
            borderRadius: 10,
            backgroundColor: pressed ? t.fill : "transparent",
            opacity: item.disabled ? 0.5 : 1,
          })}
        >
          {item.icon ? <item.icon size={16} color={item.danger ? t.danger : t.muted} /> : null}
          <View style={{ flex: 1, minWidth: 0 }}>
            <T tone={item.danger ? "danger" : "text"} numberOfLines={1}>
              {item.label}
            </T>
            {item.detail ? (
              <T size="xs" tone="muted" tabular numberOfLines={2}>
                {item.detail}
              </T>
            ) : null}
          </View>
        </Pressable>
      ))}
      {footer}
    </Sheet>
  );
}
