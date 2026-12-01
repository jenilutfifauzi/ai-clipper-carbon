// Ported from frontend/src/pages/job/editor/FacePicker.tsx (keep in step with the web).
import { Check, ChevronDown, Italic, Search } from "lucide-react-native";
import { useMemo, useState, type ReactNode } from "react";
import { FlatList, Linking, Modal, Pressable, Text, TextInput, View, type StyleProp, type ViewStyle } from "react-native";

import type { FontImported, FontInfo } from "@/shared/api";
import { useFontFamily } from "@/shared/fonts";
import { faceAt, families, familyOf, italicOffered, searchFamilies, weightName, weightsOf, type Family } from "@/shared/pages/job/editor/faces";
import { glass, T, TYPE } from "@/ui/components";
import { FieldLabel, Hint, InfoTip, SelectField } from "@/ui/fields";
import { RADIUS, TAP, useTokens, hitSlopFor } from "@/ui/theme";
import { ImportFont } from "./ImportFont";

const keyOf = (family: Family) => `${family.imported ? "imported" : "bundled"}:${family.name}`;

/**
 * The font of a style: a button showing its family, which opens a list of the families that can be
 * searched by name, each drawn in its own face, with Import font under it; and the family's weights
 * and italic beside it. Each choice is a Face of its own, so each changes the Face id. An imported
 * family says so, with its licence, and warns when its font says it may not be embedded. The list is
 * a sheet rising from the bottom, as a phone shows a popover.
 */
export function FacePicker({
  label = "Font",
  value,
  fonts,
  onChange,
  marker,
  style,
}: {
  label?: string;
  // A Face id.
  value: string;
  fonts: FontInfo[] | null;
  onChange: (id: string) => void;
  marker?: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const t = useTokens();
  const listed = useMemo(() => families(fonts ?? []), [fonts]);
  const family = familyOf(listed, value);
  const font = family?.faces.find((face) => face.id === value);
  const [open, setOpen] = useState(false);
  const shownFamily = useFontFamily(font);

  const weight = font?.weight ?? 400;
  const italic = font?.italic ?? false;

  function pick(next: Family) {
    onChange(faceAt(next, weight, italic).id);
    setOpen(false);
  }

  function imported(result: FontImported) {
    const face = result.faces[0] ?? result.existing[0];
    if (face) onChange(face.id);
  }

  const weights = family ? weightsOf(family) : [];
  return (
    <View style={[{ minWidth: 0, gap: 8 }, style]}>
      <View style={{ minWidth: 0, gap: 4 }}>
        <FieldLabel marker={marker}>{label}</FieldLabel>
        <Pressable hitSlop={hitSlopFor(40)}
          accessibilityRole="button"
          accessibilityLabel={`${label}: ${family?.name ?? value}`}
          onPress={() => setOpen(true)}
          style={{
            minHeight: 40,
            justifyContent: "center",
            borderRadius: 10,
            borderWidth: 1,
            borderColor: t.border,
            backgroundColor: t.fill,
            paddingVertical: 8,
            paddingLeft: 12,
            paddingRight: 36,
          }}
        >
          <Text numberOfLines={1} style={[TYPE.base, { color: t.text }, shownFamily ? { fontFamily: shownFamily } : null]}>
            {family?.name ?? value}
          </Text>
          <View pointerEvents="none" style={{ position: "absolute", right: 12 }}>
            <ChevronDown size={16} color={t.muted} />
          </View>
        </Pressable>
      </View>
      {family && font ? (
        <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 8 }}>
          <SelectField
            label="Weight"
            value={String(font.weight)}
            options={weights.map((other) => ({ value: String(other), label: weightName(other) }))}
            onChange={(other) => onChange(faceAt(family, Number(other), font.italic).id)}
            disabled={weights.length < 2}
            style={{ flex: 1 }}
          />
          {family.faces.some((face) => face.italic) ? (
            <Pressable hitSlop={hitSlopFor(40)}
              accessibilityRole="togglebutton"
              accessibilityLabel="Italic"
              accessibilityHint={italicOffered(family, font) ? undefined : `No ${font.italic ? "upright" : "italic"} ${weightName(font.weight)} in ${family.name}`}
              accessibilityState={{ checked: font.italic, disabled: !italicOffered(family, font) }}
              disabled={!italicOffered(family, font)}
              onPress={() => onChange(faceAt(family, font.weight, !font.italic).id)}
              style={{
                width: 40,
                height: 40,
                flexShrink: 0,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: 10,
                borderWidth: font.italic ? 2 : 1,
                borderColor: font.italic ? t.accent : t.border,
                backgroundColor: t.fill,
                opacity: italicOffered(family, font) ? 1 : 0.5,
              }}
            >
              <Italic size={16} color={font.italic ? t.accentText : t.text} />
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {font && !font.bundled ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <T size="sm" tone="muted">
            Imported font
          </T>
          <InfoTip label={`About ${font.label}'s licence`}>
            <View style={{ gap: 8 }}>
              <T size="sm">{font.copyright || "Its font names no copyright."}</T>
              {font.licence ? <T size="sm">{font.licence}</T> : null}
              {font.licence_url ? (
                <Text
                  accessibilityRole="link"
                  onPress={() => void Linking.openURL(font.licence_url)}
                  style={[TYPE.sm, { color: t.accentText, textDecorationLine: "underline" }]}
                >
                  {font.licence_url}
                </Text>
              ) : null}
            </View>
          </InfoTip>
        </View>
      ) : null}
      {font?.restricted ? (
        <T size="sm" tone="danger">
          Its licence says it may not be embedded. Check that you may use it in your videos.
        </T>
      ) : null}

      <FaceList
        open={open}
        onClose={() => setOpen(false)}
        label={label}
        listed={listed}
        family={family}
        weight={weight}
        italic={italic}
        onPick={pick}
        onImported={imported}
      />
    </View>
  );
}

// The families, searched by name, each drawn in its own face, with Import font under them.
function FaceList({
  open,
  onClose,
  label,
  listed,
  family,
  weight,
  italic,
  onPick,
  onImported,
}: {
  open: boolean;
  onClose: () => void;
  label: string;
  listed: Family[];
  family: Family | undefined;
  weight: number;
  italic: boolean;
  onPick: (family: Family) => void;
  onImported: (result: FontImported) => void;
}) {
  const t = useTokens();
  const [query, setQuery] = useState("");
  const found = searchFamilies(listed, query);
  const close = () => {
    setQuery("");
    onClose();
  };
  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={close} statusBarTranslucent navigationBarTranslucent>
      <Pressable accessibilityLabel="Close" style={{ flex: 1, backgroundColor: t.scrim }} onPress={close} />
      <View
        accessibilityViewIsModal
        accessibilityLabel={`Choose the ${label.toLowerCase()}`}
        style={[
          glass(t),
          { backgroundColor: t.dialog, borderTopLeftRadius: RADIUS.panel, borderTopRightRadius: RADIUS.panel, height: "80%", paddingBottom: 24, overflow: "hidden" },
        ]}
      >
        <View style={{ alignSelf: "center", width: 36, height: 5, borderRadius: 3, backgroundColor: t.fill, marginTop: 8 }} />
        <View style={{ borderBottomWidth: 1, borderBottomColor: t.border, padding: 8, justifyContent: "center" }}>
          <View pointerEvents="none" style={{ position: "absolute", left: 20, zIndex: 1 }}>
            <Search size={16} color={t.muted} />
          </View>
          <TextInput
            accessibilityLabel="Search fonts"
            placeholder="Search fonts"
            placeholderTextColor={t.muted}
            autoComplete="off"
            autoCorrect={false}
            spellCheck={false}
            value={query}
            onChangeText={setQuery}
            selectionColor={t.accent}
            cursorColor={t.accent}
            returnKeyType="search"
            onSubmitEditing={() => found[0] && onPick(found[0])}
            style={[
              TYPE.base,
              { minHeight: 40, borderRadius: 10, borderWidth: 1, borderColor: t.border, backgroundColor: t.fill, paddingLeft: 36, paddingRight: 12, paddingVertical: 6, color: t.text },
            ]}
          />
        </View>
        <FlatList
          data={found}
          keyExtractor={keyOf}
          keyboardShouldPersistTaps="handled"
          style={{ flex: 1 }}
          contentContainerStyle={{ padding: 4 }}
          renderItem={({ item }) => (
            <FamilyRow family={item} picked={item === family} shown={faceAt(item, weight, italic)} onPress={() => onPick(item)} />
          )}
          ListEmptyComponent={
            <T size="sm" tone="muted" style={{ paddingHorizontal: 16, paddingVertical: 12 }}>
              {listed.length ? "No font has that in its name." : "Loading the fonts…"}
            </T>
          }
        />
        <View style={{ gap: 8, borderTopWidth: 1, borderTopColor: t.border, padding: 12 }}>
          <Hint>Your own font file (TTF, OTF or TTC) joins the list for every Job.</Hint>
          <ImportFont onImported={onImported} />
        </View>
      </View>
    </Modal>
  );
}

// A family of the list, drawn in its face at the picked weight and italic.
function FamilyRow({ family, picked, shown, onPress }: { family: Family; picked: boolean; shown: FontInfo; onPress: () => void }) {
  const t = useTokens();
  const fontFamily = useFontFamily(shown);
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: picked }}
      accessibilityLabel={family.name}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: TAP,
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        borderRadius: 10,
        paddingHorizontal: 12,
        paddingVertical: 6,
        backgroundColor: pressed || picked ? t.fill : "transparent",
      })}
    >
      <View style={{ width: 16, opacity: picked ? 1 : 0 }}>
        <Check size={16} color={t.accentText} />
      </View>
      <Text numberOfLines={1} style={[{ flex: 1, minWidth: 0, fontSize: 18, lineHeight: 22, color: t.text }, fontFamily ? { fontFamily } : null]}>
        {family.name}
      </Text>
      {family.imported ? (
        <View style={{ flexShrink: 0, borderRadius: 999, backgroundColor: t.fill, paddingHorizontal: 8, paddingVertical: 2 }}>
          <T size="xs" tone="muted">
            Imported
          </T>
        </View>
      ) : null}
      {family.faces.length > 1 ? (
        <T size="xs" tone="muted" style={{ flexShrink: 0 }}>
          {`${family.faces.length} styles`}
        </T>
      ) : null}
    </Pressable>
  );
}
