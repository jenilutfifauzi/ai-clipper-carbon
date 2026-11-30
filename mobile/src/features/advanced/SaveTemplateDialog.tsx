// Ported from frontend/src/pages/job/advanced/SaveTemplateDialog.tsx (keep in step with the web).
import { X } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { KeyboardAvoidingView, Modal, ScrollView, View } from "react-native";

import { api, type AnchorKind, type CandidateChange, type CapturedTemplate, type SavedTemplate, type TemplateInfo } from "@/shared/api";
import { formatPrecise } from "@/shared/format";
import { anchorOverrides, layerRows, rowKey, saveAsTemplate, type LayerRow } from "@/shared/pages/job/advanced/templating";
import { changeTemplates, useTemplates } from "@/shared/templates";
import { Button, ErrorNote, Field, glass, T } from "@/ui/components";
import { Hint, SegmentedField, SelectField } from "@/ui/fields";
import { RADIUS, useTokens } from "@/ui/theme";

// "Save over": none, a new Template.
const NEW = "";

const ANCHORS: { value: AnchorKind; label: string }[] = [
  { value: "start", label: "Start" },
  { value: "end", label: "End" },
  { value: "span", label: "Span" },
];

/**
 * "Save as Template…": the clip's draft as a Template, a new one or saved over one of the owner's
 * (which keeps its id). The capture preview gives each layer's guessed Anchor, which the owner can
 * change, and the notices of what is left out; its poster is the draft's frame at the playhead (`at`,
 * read when saving). `onSaved` tells what was saved. A modal dialog on glass; back closes it unless
 * it is saving.
 */
export function SaveTemplateDialog({
  open,
  jobId,
  candidateId,
  draft,
  at,
  onClose,
  onSaved,
}: {
  open: boolean;
  jobId: string;
  candidateId: string;
  draft: CandidateChange;
  at: () => number;
  onClose: () => void;
  onSaved: (saved: SavedTemplate, over: boolean) => void;
}) {
  const t = useTokens();
  const templates = useTemplates();
  const [name, setName] = useState("");
  const [over, setOver] = useState(NEW);
  const [captured, setCaptured] = useState<CapturedTemplate | null>(null);
  const [chosen, setChosen] = useState<Record<string, AnchorKind>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The draft as it was when the dialog opened: what is captured and saved.
  const opened = useRef(draft);

  useEffect(() => {
    if (!open) return;
    opened.current = draft;
    setName("");
    setOver(NEW);
    setChosen({});
    setCaptured(null);
    setError(null);
    let current = true;
    api.captureTemplate({ job_id: jobId, candidate_id: candidateId, edits: draft }).then(
      (answer) => current && setCaptured(answer),
      (reason: Error) => current && setError(reason.message),
    );
    return () => void (current = false);
    // Captured once each time it opens, from the draft then.
  }, [open]);

  const rows = captured ? layerRows(captured) : [];
  async function save() {
    setBusy(true);
    setError(null);
    try {
      const saved = await changeTemplates(() =>
        saveAsTemplate({ name, jobId, candidateId, draft: opened.current, anchors: anchorOverrides(rows, chosen), at: at() }, over || null),
      );
      onSaved(saved, !!over);
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal visible={open} transparent animationType="fade" statusBarTranslucent onRequestClose={() => {
        if (!busy) onClose();
      }}>
      <KeyboardAvoidingView behavior="height" style={{ flex: 1, backgroundColor: t.scrim, alignItems: "center", justifyContent: "center", padding: 16 }}>
        <View
          accessibilityViewIsModal
          accessibilityLabel="Save as Template"
          style={[glass(t), { backgroundColor: t.dialog, borderRadius: RADIUS.panel, width: "100%", maxWidth: 576, maxHeight: "90%", overflow: "hidden" }]}
        >
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12, paddingHorizontal: 24, paddingTop: 20, paddingBottom: 12 }}>
            <T size="lg" weight="600" role="header">
              Save as Template
            </T>
            <Button variant="ghost" size="icon" onPress={onClose} disabled={busy} accessibilityLabel="Close">
              <X size={18} color={t.muted} />
            </Button>
          </View>
          {open ? (
            <SaveTemplateForm
              templates={templates ?? []}
              name={name}
              over={over}
              rows={captured ? rows : null}
              notices={captured?.notices ?? []}
              chosen={chosen}
              busy={busy}
              error={error}
              onName={setName}
              onOver={(id) => {
                setOver(id);
                const template = templates?.find((each) => each.id === id);
                if (template) setName(template.name);
              }}
              onAnchor={(row, anchor) => setChosen((old) => ({ ...old, [rowKey(row)]: anchor }))}
              onCancel={onClose}
              onSave={() => void save()}
            />
          ) : null}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/**
 * The save dialog's form: the name, "Save over" (a new Template, or one of the owner's), the layers
 * with their Anchors (the guess, or as `chosen`), the capture's notices, and Save. `rows` is null
 * while the capture preview is asked for.
 */
export function SaveTemplateForm({
  templates,
  name,
  over,
  rows,
  notices,
  chosen,
  busy,
  error,
  onName,
  onOver,
  onAnchor,
  onCancel,
  onSave,
}: {
  templates: TemplateInfo[];
  name: string;
  over: string;
  rows: LayerRow[] | null;
  notices: string[];
  chosen: Record<string, AnchorKind>;
  busy: boolean;
  error: string | null;
  onName: (name: string) => void;
  onOver: (id: string) => void;
  onAnchor: (row: LayerRow, anchor: AnchorKind) => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  const t = useTokens();
  const submit = () => {
    if (name.trim() && rows && !busy) onSave();
  };
  return (
    <View style={{ flexShrink: 1, minHeight: 0 }}>
      <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ gap: 20, paddingHorizontal: 24, paddingBottom: 16 }} keyboardShouldPersistTaps="handled">
        <View style={{ gap: 4 }}>
          <T size="sm" weight="500">
            Name
          </T>
          <Field
            accessibilityLabel="Name"
            value={name}
            maxLength={60}
            autoFocus
            placeholder="Podcast — main"
            onChangeText={onName}
            onSubmitEditing={submit}
            returnKeyType="done"
            style={{ minHeight: 40, borderRadius: 10 }}
          />
        </View>
        {templates.length > 0 ? (
          <SelectField
            label="Save over"
            value={over}
            onChange={onOver}
            options={[{ value: NEW, label: "No: a new Template" }, ...templates.map((template) => ({ value: template.id, label: template.name }))]}
          />
        ) : null}
        <View accessibilityLabel="Layers" style={{ gap: 12 }}>
          <View style={{ gap: 4 }}>
            <T size="sm" weight="500" role="header">
              Layers
            </T>
            <Hint more="Start keeps a layer's distance from the clip's own start, End from its end (before the outro), and Span stretches it to cover the clip.">
              Each keeps its place on a clip of another length by its Anchor, guessed from where it is.
            </Hint>
          </View>
          {rows === null ? (
            <T size="sm" tone="muted">
              Reading the layers…
            </T>
          ) : rows.length === 0 ? (
            <T size="sm" tone="muted">
              No layers: the Template keeps the clip's style, intro and outro.
            </T>
          ) : (
            <View style={{ gap: 12 }}>
              {rows.map((row) => {
                const anchor = chosen[rowKey(row)] ?? row.guessed;
                return (
                  <SegmentedField
                    key={rowKey(row)}
                    legend={row.label}
                    marker={
                      <T size="sm" tone="muted" tabular>
                        {`${formatPrecise(row.start)}–${formatPrecise(row.start + row.secs)}${anchor === row.guessed ? " · guessed" : ` · guessed ${ANCHORS.find((each) => each.value === row.guessed)!.label}`}`}
                      </T>
                    }
                    value={anchor}
                    onChange={(value) => onAnchor(row, value)}
                    options={ANCHORS}
                  />
                );
              })}
            </View>
          )}
        </View>
        {notices.length > 0 ? (
          <View accessibilityLabel="Notices" style={{ gap: 4 }}>
            {notices.map((notice) => (
              <View key={notice} style={{ flexDirection: "row", gap: 6 }}>
                <T size="sm" tone="muted">
                  •
                </T>
                <T size="sm" tone="muted" style={{ flex: 1 }}>
                  {notice}
                </T>
              </View>
            ))}
          </View>
        ) : null}
        <T size="sm" tone="muted">
          Its poster is the frame at the playhead. Your unsaved changes are included.
        </T>
        {error ? <ErrorNote>{error}</ErrorNote> : null}
      </ScrollView>
      <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: 8, borderTopWidth: 1, borderTopColor: t.border, paddingHorizontal: 24, paddingVertical: 16 }}>
        <Button onPress={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button variant="primary" onPress={submit} disabled={busy || !name.trim() || rows === null}>
          {busy ? "Saving…" : over ? "Save over" : "Save Template"}
        </Button>
      </View>
    </View>
  );
}
