// Ported from frontend/src/pages/job/advanced/TemplatesPanel.tsx (keep in step with the web).
import { Ban, Ellipsis, LayoutTemplate, LoaderCircle, Star } from "lucide-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { api, NO_TEMPLATE, templatePosterUrl, type TemplateInfo } from "@/shared/api";
import { partsLabel } from "@/shared/pages/job/advanced/templating";
import { changeTemplates, useTemplates } from "@/shared/templates";
import { ApiImage } from "@/ui/ApiImage";
import { Button, ConfirmDialog, Field, raised, Spin, T } from "@/ui/components";
import { MenuSheet } from "@/ui/extras";
import { Hint } from "@/ui/fields";
import { useTokens } from "@/ui/theme";
import { Grid } from "./Grid";

/**
 * The Templates tab (desktop) or sheet (phone): the owner's Templates as cards, a tap applying one
 * to this clip (`onApply`, one draft change, one step of undo), and "No Template" taking a Template's
 * items off. On a desktop, each card's menu renames, deletes or makes it the default; a phone offers
 * Apply and "No Template" only.
 */
export function TemplatesPanel({ phone = false, onApply }: { phone?: boolean; onApply: (template: TemplateInfo | null) => Promise<void> }) {
  const templates = useTemplates();
  const [applying, setApplying] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<TemplateInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function apply(template: TemplateInfo | null) {
    setApplying(template?.id ?? NO_TEMPLATE);
    setError(null);
    try {
      await onApply(template);
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setApplying(null);
    }
  }

  async function act(change: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await changeTemplates(change);
      return true;
    } catch (reason) {
      setError((reason as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <TemplateCards
        templates={templates}
        phone={phone}
        applying={applying}
        renaming={renaming}
        busy={busy}
        error={error}
        onApply={(template) => void apply(template)}
        onRename={setRenaming}
        onRenamed={async (template, name) => {
          if (await act(() => api.renameTemplate(template.id, name))) setRenaming(null);
        }}
        onDelete={setDeleting}
        onDefault={(template) => void act(() => api.useTemplateAsDefault(template.default ? null : template.id))}
      />
      {!phone ? (
        <ConfirmDialog
          open={deleting !== null}
          title={`Delete the Template “${deleting?.name ?? ""}”?`}
          confirmLabel="Delete Template"
          busyLabel="Deleting…"
          busy={busy}
          error={error}
          onConfirm={async () => {
            if (deleting && (await act(() => api.deleteTemplate(deleting.id)))) setDeleting(null);
          }}
          onCancel={() => setDeleting(null)}
        >
          {`${deleting?.default ? "New Jobs then get no Template. " : ""}The clips it was applied to keep its items.`}
        </ConfirmDialog>
      ) : null}
    </>
  );
}

/**
 * The Templates' cards: each its poster, its name, its intro's and outro's lengths and a star on the
 * default; a tap applies it (`onApply`). "No Template" heads them. With `phone`, that is all;
 * otherwise each card's menu offers Rename (its name then edited in place, `onRenamed`), Make default
 * (or No default) and Delete.
 */
export function TemplateCards({
  templates,
  phone,
  applying,
  renaming,
  busy,
  error,
  onApply,
  onRename,
  onRenamed,
  onDelete,
  onDefault,
}: {
  templates: TemplateInfo[] | null;
  phone: boolean;
  // The Template being applied (its id, NO_TEMPLATE for "No Template"), or null.
  applying: string | null;
  // The Template whose name is being changed, on a desktop.
  renaming: string | null;
  busy: boolean;
  error: string | null;
  onApply: (template: TemplateInfo | null) => void;
  onRename: (id: string | null) => void;
  onRenamed: (template: TemplateInfo, name: string) => void;
  onDelete: (template: TemplateInfo) => void;
  onDefault: (template: TemplateInfo) => void;
}) {
  const t = useTokens();
  if (!templates) return <Hint>Loading the Templates…</Hint>;
  const working = applying !== null;
  return (
    <View style={{ gap: 16 }}>
      {templates.length ? (
        <Hint more="It replaces the items a Template put on this clip before, and moves your own layers with the clip's start. Its notices say what was cut or left out.">
          {`${phone ? "Tap" : "Click"} a Template to apply it to this clip; undo takes it back.`}
        </Hint>
      ) : (
        <Hint>{phone ? "No Templates yet: save one from the Advanced Edit on a computer." : "No Templates yet: save this clip's edit as one with “Save as Template…” at the top."}</Hint>
      )}
      <Button size="sm" disabled={working} onPress={() => onApply(null)} style={{ alignSelf: "flex-start" }}>
        {applying === NO_TEMPLATE ? <Spin icon={LoaderCircle} color={t.text} /> : <Ban size={16} color={t.text} />}
        <T size="sm" weight="500">
          No Template
        </T>
      </Button>
      {error ? (
        <View accessibilityRole="alert">
          <T size="sm" tone="danger">
            {error}
          </T>
        </View>
      ) : null}
      <Grid columns={2}>
        {templates.map((template) => (
          <TemplateCard
            key={template.id}
            template={template}
            phone={phone}
            applying={applying === template.id}
            disabled={working || busy}
            renaming={renaming === template.id}
            onApply={() => onApply(template)}
            onRename={onRename}
            onRenamed={(name) => onRenamed(template, name)}
            onDelete={() => onDelete(template)}
            onDefault={() => onDefault(template)}
          />
        ))}
      </Grid>
    </View>
  );
}

function TemplateCard({
  template,
  phone,
  applying,
  disabled,
  renaming,
  onApply,
  onRename,
  onRenamed,
  onDelete,
  onDefault,
}: {
  template: TemplateInfo;
  phone: boolean;
  applying: boolean;
  disabled: boolean;
  renaming: boolean;
  onApply: () => void;
  onRename: (id: string | null) => void;
  onRenamed: (name: string) => void;
  onDelete: () => void;
  onDefault: () => void;
}) {
  const t = useTokens();
  const [poster, setPoster] = useState(true);
  const off = disabled || renaming;
  return (
    <View style={{ minWidth: 0 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Apply ${template.name}${template.default ? ", default for new Jobs" : ""}`}
        accessibilityState={{ disabled: off }}
        disabled={off}
        onPress={onApply}
        style={({ pressed }) => [raised(t), { minHeight: 44, width: "100%", gap: 6, borderRadius: 10, padding: 6, opacity: off ? 0.6 : 1 }, pressed && { backgroundColor: t.fill }]}
      >
        <View style={{ aspectRatio: 9 / 16, width: "100%", alignItems: "center", justifyContent: "center", overflow: "hidden", borderRadius: 6, backgroundColor: "#000000" }}>
          {poster ? (
            <ApiImage uri={templatePosterUrl(template)} resizeMode="cover" onError={() => setPoster(false)} style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0 }} />
          ) : (
            <LayoutTemplate size={24} color="rgba(255,255,255,0.5)" />
          )}
          {applying ? (
            <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(0,0,0,0.5)" }}>
              <Spin icon={LoaderCircle} size={20} color="#ffffff" />
            </View>
          ) : null}
          {template.default ? (
            <View style={{ position: "absolute", top: 6, left: 6, width: 24, height: 24, borderRadius: 6, alignItems: "center", justifyContent: "center", backgroundColor: "rgba(0,0,0,0.6)" }}>
              <Star size={13} color="#ffffff" fill="#ffffff" />
            </View>
          ) : null}
        </View>
        {!renaming ? (
          <View style={{ minWidth: 0, gap: 2, paddingHorizontal: 2 }}>
            <T size="xs" weight="500" numberOfLines={1}>
              {template.name}
            </T>
            <T size="xs" tone="muted" tabular numberOfLines={1}>
              {partsLabel(template)}
            </T>
          </View>
        ) : null}
      </Pressable>
      {renaming ? <RenameField name={template.name} disabled={disabled} onSave={onRenamed} onCancel={() => onRename(null)} /> : null}
      {!phone && !renaming ? <CardMenu template={template} disabled={disabled} onRename={() => onRename(template.id)} onDelete={onDelete} onDefault={onDefault} /> : null}
    </View>
  );
}

// A card's menu off the phone: Rename, Make default (or No default) and Delete, as a sheet.
function CardMenu({
  template,
  disabled,
  onRename,
  onDelete,
  onDefault,
}: {
  template: TemplateInfo;
  disabled: boolean;
  onRename: () => void;
  onDelete: () => void;
  onDefault: () => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`More for ${template.name}`}
        disabled={disabled}
        onPress={() => setOpen(true)}
        hitSlop={8}
        style={({ pressed }) => ({
          position: "absolute",
          top: 10,
          right: 10,
          width: 28,
          height: 28,
          borderRadius: 6,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: pressed ? "rgba(0,0,0,0.8)" : "rgba(0,0,0,0.6)",
          opacity: disabled ? 0.5 : 1,
        })}
      >
        <Ellipsis size={14} color="#ffffff" />
      </Pressable>
      <MenuSheet
        open={open}
        onClose={() => setOpen(false)}
        title={`${template.name} actions`}
        items={[
          { label: "Rename", onPress: onRename },
          { label: template.default ? "No default" : "Make default", onPress: onDefault },
          { label: "Delete", danger: true, onPress: onDelete },
        ]}
      />
    </>
  );
}

// A card's name changed in place: Save (or the keyboard's Done) keeps it, Cancel leaves it.
function RenameField({ name, disabled, onSave, onCancel }: { name: string; disabled: boolean; onSave: (name: string) => void; onCancel: () => void }) {
  const [value, setValue] = useState(name);
  const trimmed = value.trim();
  const submit = () => {
    if (trimmed && trimmed !== name) onSave(trimmed);
    else onCancel();
  };
  return (
    <View style={{ gap: 6, paddingTop: 6 }}>
      <Field
        accessibilityLabel="Template name"
        value={value}
        maxLength={60}
        autoFocus
        editable={!disabled}
        onChangeText={setValue}
        onSubmitEditing={submit}
        returnKeyType="done"
        style={{ minHeight: 36, paddingVertical: 6, paddingHorizontal: 8, borderRadius: 10 }}
      />
      <View style={{ flexDirection: "row", gap: 4 }}>
        <Button size="sm" variant="primary" disabled={disabled || !trimmed} onPress={submit} style={{ flex: 1 }}>
          Save
        </Button>
        <Button size="sm" variant="ghost" disabled={disabled} onPress={onCancel} style={{ flex: 1 }}>
          Cancel
        </Button>
      </View>
    </View>
  );
}
