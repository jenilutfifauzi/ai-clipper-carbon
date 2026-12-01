// Ported from frontend/src/pages/job/editor/RevisionHistory.tsx (keep in step with the web).
import { History } from "lucide-react-native";
import { useEffect, useState } from "react";
import { View } from "react-native";

import { api, type EditSource, type RevisionEntry } from "@/shared/api";
import { formatRelative } from "@/shared/format";
import { savedByLabel } from "@/shared/pages/job/editor/useCandidateEvents";
import { Button, ErrorNote, Sheet, Spin, T } from "@/ui/components";
import { RADIUS, useTokens } from "@/ui/theme";

/**
 * The Candidate's Revision History (ADR 0003): a button that opens its entries, newest first, each
 * with when, by which editor, and the parts it changed, and a Restore of any but the newest (after
 * a confirmation). `onRestore` saves the edits waiting first, then restores; it answers why it
 * couldn't, or null once it has. The web's dialog is a sheet rising from the bottom here.
 */
export function RevisionHistory({
  jobId,
  candidateId,
  revision,
  here,
  onRestore,
  size = "icon",
}: {
  jobId: string;
  candidateId: string;
  // The Candidate's Revision now: its entry is the current state, not something to restore.
  revision: number;
  here: EditSource;
  onRestore: (revision: number) => Promise<string | null>;
  size?: "icon" | "sm";
}) {
  const t = useTokens();
  const [open, setOpen] = useState(false);
  const [entries, setEntries] = useState<RevisionEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The entry asked to be restored, and whether the Restore is under way.
  const [asked, setAsked] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setEntries(null);
    setError(null);
    setAsked(null);
    api.listRevisions(jobId, candidateId).then(setEntries, (reason: Error) => setError(reason.message));
  }, [open, jobId, candidateId]);

  async function restore(entry: number) {
    setBusy(true);
    setError(null);
    const failed = await onRestore(entry);
    setBusy(false);
    if (failed) setError(failed);
    else setOpen(false);
  }

  return (
    <>
      {size === "icon" ? (
        <Button variant="ghost" size="icon" onPress={() => setOpen(true)} accessibilityLabel="Revision History">
          <History size={18} color={t.muted} />
        </Button>
      ) : (
        <Button variant="secondary" size="sm" onPress={() => setOpen(true)}>
          <History size={16} color={t.text} />
          <T size="sm" weight="500">
            Revision History
          </T>
        </Button>
      )}
      <Sheet open={open} onClose={() => !busy && setOpen(false)} title="Revision History">
        <View style={{ gap: 16, paddingHorizontal: 12, paddingBottom: 4 }}>
          <T size="sm" tone="muted">
            The last 50 saved versions of this clip. Restoring one saves it again; nothing is lost.
          </T>
          {error ? <ErrorNote>{error}</ErrorNote> : null}
          {!entries ? (
            !error ? (
              <View accessibilityRole="progressbar" accessibilityLabel="Loading" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Spin size={16} color={t.muted} />
                <T size="sm" tone="muted">
                  Loading
                </T>
              </View>
            ) : null
          ) : entries.length === 0 ? (
            <T size="sm" tone="muted">
              Nothing saved yet: versions appear here once this clip is changed.
            </T>
          ) : (
            <View accessibilityRole="list" style={{ marginHorizontal: -8 }}>
              {entries.map((entry) => (
                <View
                  key={entry.revision}
                  style={[{ gap: 8, borderRadius: RADIUS.control, padding: 8 }, asked === entry.revision && { backgroundColor: t.fill }]}
                >
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <T size="sm" weight="500">
                        {savedByLabel(entry.source, entry.tab, here)}
                        {entry.at ? (
                          <T size="sm" tone="muted">
                            {` · ${formatRelative(entry.at)}`}
                          </T>
                        ) : null}
                      </T>
                      <T size="xs" tone="muted" numberOfLines={1}>
                        {entry.parts.length ? entry.parts.join(", ") : "As it was"}
                      </T>
                    </View>
                    {entry.revision === revision ? (
                      <T size="xs" tone="muted">
                        Now
                      </T>
                    ) : asked !== entry.revision ? (
                      <Button size="xs" onPress={() => setAsked(entry.revision)} disabled={busy}>
                        Restore
                      </Button>
                    ) : null}
                  </View>
                  {asked === entry.revision ? (
                    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "flex-end", gap: 8 }}>
                      <T size="sm" tone="muted" style={{ marginRight: "auto", flexShrink: 1 }}>
                        Restore this version?
                      </T>
                      <Button size="xs" onPress={() => setAsked(null)} disabled={busy}>
                        Cancel
                      </Button>
                      <Button size="xs" variant="primary" onPress={() => void restore(entry.revision)} disabled={busy}>
                        {busy ? "Restoring…" : "Restore"}
                      </Button>
                    </View>
                  ) : null}
                </View>
              ))}
            </View>
          )}
          <View style={{ flexDirection: "row", justifyContent: "flex-end" }}>
            <Button onPress={() => setOpen(false)} disabled={busy}>
              Close
            </Button>
          </View>
        </View>
      </Sheet>
    </>
  );
}

/**
 * The entry a notice's Restore brings back, found once it is clicked (saves keep going into the
 * newest entry): the state before Revision `revision` came in, or ("theirs") the other editor's
 * version from that Revision on.
 */
export async function entryToRestore(
  jobId: string,
  candidateId: string,
  which: "before" | "theirs",
  revision: number,
): Promise<number | null> {
  const entries = await api.listRevisions(jobId, candidateId);
  const found =
    which === "before"
      ? entries.find((entry) => entry.revision < revision)
      : entries.findLast((entry) => entry.revision >= revision);
  return found?.revision ?? null;
}
