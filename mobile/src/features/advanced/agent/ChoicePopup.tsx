// Ported from frontend/src/pages/job/advanced/agent/ChoicePopup.tsx (keep in step with the web).
import { CornerDownLeft, X } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { Animated, BackHandler, Easing, Pressable, ScrollView, TextInput, type TextInputInstance, View } from "react-native";

import type { AgentUi } from "@/shared/api";
import { T, TYPE, useReducedMotion } from "@/ui/components";
import { useTokens } from "@/ui/theme";
import { emphasized } from "./ui/ChoicesCard";

/**
 * The Agent's open choices as a pop up docked above the composer, Claude Code's: the options
 * numbered, then "Something else…" to type an answer. A tap sends its option; the highlight follows
 * the finger (the web's ↑ ↓ and digits are a keyboard's); Android's back closes it. It never takes the focus as it opens, which
 * on a phone would raise the keyboard, as the web does on a touch screen.
 */
export function ChoicePopup({
  ui,
  onChoose,
  onClose,
}: {
  ui: Extract<AgentUi, { kind: "choices" }>;
  onChoose: (prompt: string) => void;
  onClose: () => void;
}) {
  const t = useTokens();
  const reduced = useReducedMotion();
  const other = useRef<TextInputInstance>(null);
  const [active, setActive] = useState(0);
  const [text, setText] = useState("");
  const count = ui.options.length;

  // Rising into place (choice-in: 6 px and a fade, 200 ms on the drawer's curve).
  const rise = useState(() => new Animated.Value(reduced ? 1 : 0))[0];
  useEffect(() => {
    Animated.timing(rise, { toValue: 1, duration: 200, easing: Easing.bezier(0.32, 0.72, 0, 1), useNativeDriver: true }).start();
  }, [rise]);

  // Android's back closes it, as Escape does on the web.
  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      onClose();
      return true;
    });
    return () => subscription.remove();
  }, [onClose]);

  const sendOther = () => {
    if (text.trim()) onChoose(text.trim());
  };

  return (
    <Animated.View
      accessibilityViewIsModal={false}
      accessibilityLabel={ui.title ?? "Choose one"}
      style={{
        marginHorizontal: 12,
        marginBottom: 8,
        maxHeight: "45%",
        minHeight: 0,
        flexShrink: 0,
        gap: 4,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: t.border,
        backgroundColor: t.fill,
        padding: 8,
        shadowColor: t.shadow,
        shadowOpacity: 0.3,
        shadowRadius: 12,
        shadowOffset: { width: 0, height: 6 },
        elevation: 6,
        opacity: rise,
        transform: [{ translateY: rise.interpolate({ inputRange: [0, 1], outputRange: [6, 0] }) }],
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8, paddingHorizontal: 8, paddingTop: 4 }}>
        <T size="sm" weight="500" role="header" style={{ flex: 1 }}>
          {ui.title ?? "Choose one"}
        </T>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close"
          onPress={onClose}
          hitSlop={10}
          style={({ pressed }) => ({ margin: -4, borderRadius: 6, padding: 4, backgroundColor: pressed ? t.fill : "transparent" })}
        >
          <X size={14} color={t.muted} />
        </Pressable>
      </View>
      <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{ flexShrink: 1, borderRadius: 8 }}>
        {ui.options.map((option, index) => (
          <Pressable
            key={index}
            accessibilityRole="button"
            accessibilityLabel={`${index + 1}. ${option.label.replaceAll("*", "")}${option.detail ? `, ${option.detail}` : ""}`}
            onPressIn={() => setActive(index)}
            onPress={() => onChoose(option.prompt)}
            style={{ flexDirection: "row", gap: 8, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 6, backgroundColor: active === index ? t.fill : "transparent" }}
          >
            <T size="sm" tabular tone={active === index ? "text" : "muted"} style={{ width: 16, textAlign: "right" }}>
              {index + 1}.
            </T>
            <View style={{ flex: 1, minWidth: 0 }}>
              <T size="sm">{emphasized(option.label, t.text)}</T>
              {option.detail ? (
                <T size="xs" tone="muted">
                  {option.detail}
                </T>
              ) : null}
            </View>
            {active === index ? (
              <View style={{ marginTop: 2 }}>
                <CornerDownLeft size={13} color={t.muted} />
              </View>
            ) : null}
          </Pressable>
        ))}
        <Pressable
          onPress={() => other.current?.focus()}
          style={{ flexDirection: "row", alignItems: "center", gap: 8, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 6, backgroundColor: active === count ? t.fill : "transparent" }}
        >
          <T size="sm" tabular tone={active === count ? "text" : "muted"} style={{ width: 16, textAlign: "right" }}>
            {count + 1}.
          </T>
          <TextInput
            ref={other}
            accessibilityLabel="Something else"
            placeholder="Something else…"
            placeholderTextColor={t.muted}
            selectionColor={t.accent}
            cursorColor={t.accent}
            value={text}
            onFocus={() => setActive(count)}
            onChangeText={setText}
            returnKeyType="send"
            submitBehavior="submit"
            onSubmitEditing={sendOther}
            style={[TYPE.base, { flex: 1, minWidth: 0, color: t.text, padding: 0 }]}
          />
        </Pressable>
      </ScrollView>
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ paddingHorizontal: 8, paddingBottom: 2 }}>
        <T size="xs" tone="muted">
          1–{count + 1} pick · ↑↓ · Enter send · Esc close
        </T>
      </View>
    </Animated.View>
  );
}
