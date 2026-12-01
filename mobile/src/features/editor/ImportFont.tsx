// Ported from frontend/src/pages/job/editor/ImportFont.tsx (keep in step with the web).
import * as DocumentPicker from "expo-document-picker";
import { LoaderCircle, Type } from "lucide-react-native";
import { useState } from "react";
import { View } from "react-native";

import { ApiError, type FontImported, type NativeFile } from "@/shared/api";
import { importFont } from "@/shared/fonts";
import { Button, Spin, T } from "@/ui/components";
import { useTokens } from "@/ui/theme";

/** What an import says it did: the Faces it added, or that they were all there already. */
export function importedText(imported: FontImported): string {
  const added = imported.faces.map((face) => face.label);
  if (added.length) return `Added ${added.join(", ")}. Pick ${added.length === 1 ? "it" : "them"} as the font of any text.`;
  return `Already imported: ${imported.existing.map((face) => face.label).join(", ")}.`;
}

// The font files the picker offers (the web's accept=".ttf,.otf,.ttc,font/ttf,font/otf,font/collection");
// Android often types them application/octet-stream, so that is offered too.
const FONT_TYPES = ["font/ttf", "font/otf", "font/collection", "font/sfnt", "application/x-font-ttf", "application/x-font-otf", "application/vnd.ms-opentype", "application/octet-stream"];

// A font file picked from the phone, or null when the picker was closed.
async function pickFont(): Promise<NativeFile | null> {
  const result = await DocumentPicker.getDocumentAsync({ type: FONT_TYPES, copyToCacheDirectory: true });
  if (result.canceled || !result.assets[0]) return null;
  const asset = result.assets[0];
  return { uri: asset.uri, name: asset.name, type: asset.mimeType ?? "font/ttf", size: asset.size ?? 0 };
}

/**
 * Import font: a TTF, OTF or TTC file becomes Faces every Job's font pickers list. `onImported` is
 * told what it added, as the Face picker is, which then picks it.
 */
export function ImportFont({ onImported }: { onImported?: (imported: FontImported) => void }) {
  const t = useTokens();
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState<FontImported | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function choose() {
    if (importing) return;
    let file: NativeFile | null;
    try {
      file = await pickFont();
    } catch {
      setError("The font couldn't be imported.");
      return;
    }
    if (!file) return;
    setImporting(true);
    setError(null);
    setResult(null);
    try {
      const imported = await importFont(file);
      setResult(imported);
      onImported?.(imported);
    } catch (reason) {
      setError(reason instanceof ApiError ? reason.message : "The font couldn't be imported.");
    } finally {
      setImporting(false);
    }
  }

  return (
    <View style={{ gap: 8 }}>
      <Button size="sm" onPress={() => void choose()} disabled={importing} style={{ alignSelf: "flex-start" }}>
        {importing ? <Spin icon={LoaderCircle} color={t.text} /> : <Type size={16} color={t.text} />}
        <T size="sm" weight="500">
          {importing ? "Importing…" : "Import font"}
        </T>
      </Button>
      {result ? (
        <T size="sm" tone="muted">
          {importedText(result)}
        </T>
      ) : null}
      {result?.warnings.map((warning) => (
        <T key={warning} size="sm" tone="danger">
          {warning}
        </T>
      ))}
      {error ? (
        <T size="sm" tone="danger" role="alert">
          {error}
        </T>
      ) : null}
    </View>
  );
}
