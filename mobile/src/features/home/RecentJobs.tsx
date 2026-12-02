import { router, useFocusEffect } from "expo-router";
import { ChevronRight, Download, Film, Trash2 } from "lucide-react-native";
import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";

import { api, type Job } from "@/shared/api";
import { formatClock, formatRelative, jobThumbnail, jobTitle } from "@/shared/format";
import { elsewhere, useMachine } from "@/shared/machine";
import { ACTIVE } from "@/shared/stages";
import { ApiImage } from "@/ui/ApiImage";
import { Button, ConfirmDialog, Panel, Skeleton, Spin, StatusBadge, T } from "@/ui/components";
import { RADIUS, useTokens } from "@/ui/theme";

// While some Job is on its way, the list is fetched again this often to follow its status.
const REFRESH_MS = 4000;
// How many Jobs are fetched at a time: the next page as the end of the list comes into reach.
const PAGE = 20;
// How many rows a list shows at once as it opens, and how many more each moment after: a page of
// rows mounted in one go held up the screen's way in.
const FIRST_ROWS = 6;
const MORE_ROWS = 7;
const MORE_ROWS_MS = 60;

// `list` with the Jobs that haven't changed since `old` as the objects they were, so that their rows
// aren't drawn again at each refresh.
function settled(old: Job[] | null, list: Job[]): Job[] {
  if (!old) return list;
  const before = new Map(old.map((job) => [job.id, job]));
  return list.map((job) => {
    const was = before.get(job.id);
    return was && JSON.stringify(was) === JSON.stringify(job) ? was : job;
  });
}

// What the page holding the list can ask of it: fetch it again (pull to refresh), and the next page
// as the end of the page comes into reach.
export type RecentJobsHandle = { refresh: () => Promise<void>; endReached: () => void };

// The Jobs, newest first, each opening its page, with a delete that asks first (RecentJobs.tsx).
// With `project`, the Projects instead, each opening in the Advanced Edit; without, the clipper's
// Jobs only.
export const RecentJobs = forwardRef<RecentJobsHandle, { project?: boolean }>(function RecentJobs({ project = false }, ref) {
  const t = useTokens();
  const noun = project ? "Project" : "Job";
  const machine = useMachine();
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<Job | null>(null);
  const [busy, setBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  const listed = useRef(0);
  listed.current = jobs?.length ?? 0;
  const waiter = useRef<(() => void) | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancelled = false;
    const limit = Math.max(PAGE, listed.current);
    api
      .listJobs({ limit, project })
      .then(
        (list) => {
          if (cancelled) return;
          // A full answer may leave out older Jobs listed meanwhile (by a next page): keep those.
          setJobs((old) => {
            const last = list.at(-1);
            const fresh = settled(old, list);
            if (!old || !last || list.length < limit) return fresh;
            return [...fresh, ...old.filter((job) => job.created_at < last.created_at)];
          });
          if (list.length < limit) setHasMore(false);
          setLoadError(null);
          // Under another page the list rests: coming back fetches it again.
          if (list.some((job) => ACTIVE.has(job.status))) {
            timer = setTimeout(() => focused.current && setVersion((n) => n + 1), REFRESH_MS);
          }
        },
        (reason: Error) => !cancelled && setLoadError(reason.message),
      )
      .finally(() => {
        waiter.current?.();
        waiter.current = null;
      });
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [version, project]);

  // Back on the page (from a Job), its list is fetched again: a status may have changed.
  const first = useRef(true);
  const focused = useRef(true);
  useFocusEffect(
    useCallback(() => {
      focused.current = true;
      if (first.current) first.current = false;
      else setVersion((n) => n + 1);
      return () => {
        focused.current = false;
      };
    }, []),
  );

  // The rows come a few at a time.
  const [mounted, setMounted] = useState(FIRST_ROWS);
  const count = jobs?.length ?? 0;
  useEffect(() => {
    if (mounted >= count) return;
    const timer = setTimeout(() => setMounted((n) => n + MORE_ROWS), MORE_ROWS_MS);
    return () => clearTimeout(timer);
  }, [mounted, count]);

  const askDelete = useCallback((job: Job) => {
    setDeleteError(null);
    setDeleting(job);
  }, []);

  async function loadMore() {
    const last = jobs?.at(-1);
    if (!last) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const page = await api.listJobs({ limit: PAGE, before: last.created_at, project });
      setJobs((old) => old && [...old, ...page.filter((job) => !old.some((one) => one.id === job.id))]);
      setHasMore(page.length === PAGE);
    } catch (reason) {
      setMoreError((reason as Error).message);
    } finally {
      setLoadingMore(false);
    }
  }

  useImperativeHandle(ref, () => ({
    refresh: () =>
      new Promise<void>((resolve) => {
        waiter.current = resolve;
        setVersion((n) => n + 1);
      }),
    endReached: () => {
      if (jobs && jobs.length > 0 && hasMore && !loadingMore && !moreError) void loadMore();
    },
  }));

  async function confirmDelete() {
    if (!deleting) return;
    setBusy(true);
    setDeleteError(null);
    try {
      await api.deleteJob(deleting.id);
      setJobs((list) => list?.filter((job) => job.id !== deleting.id) ?? null);
      setDeleting(null);
    } catch (reason) {
      setDeleteError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel>
      <T weight="600" role="header">
        Recent {noun}s
      </T>
      {loadError ? (
        <T size="sm" tone="danger" style={{ marginTop: 12 }}>
          Couldn't load the {noun}s: {loadError}
        </T>
      ) : null}
      {!jobs && !loadError ? <JobsSkeleton /> : null}
      {jobs?.length === 0 ? (
        <T tone="muted" style={{ marginTop: 12 }}>
          No {noun}s yet. Start one above.
        </T>
      ) : null}
      {jobs && jobs.length > 0 ? (
        <View style={{ marginTop: 12, marginHorizontal: -8 }}>
          {jobs.slice(0, mounted).map((job, index) => (
            <JobRow
              key={job.id}
              job={job}
              first={index === 0}
              project={project}
              noun={noun}
              when={formatRelative(job.created_at)}
              where={elsewhere(job, machine)}
              onDelete={askDelete}
            />
          ))}
        </View>
      ) : null}
      {jobs && jobs.length > 0 && hasMore ? (
        <View style={{ marginTop: 4, minHeight: 44, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8 }}>
          {moreError ? (
            <>
              <T size="sm" tone="danger" style={{ flexShrink: 1 }}>
                Couldn't load more {noun}s: {moreError}
              </T>
              <Button variant="ghost" size="sm" onPress={() => setMoreError(null)}>
                Try again
              </Button>
            </>
          ) : (
            <View accessibilityRole="progressbar" style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Spin color={t.muted} />
              <T size="sm" tone="muted">
                Loading more {noun}s…
              </T>
            </View>
          )}
        </View>
      ) : null}

      <ConfirmDialog
        open={deleting !== null}
        title={`Delete this ${noun}?`}
        confirmLabel={`Delete ${noun}`}
        busyLabel="Deleting…"
        busy={busy}
        error={deleteError}
        onConfirm={() => void confirmDelete()}
        onCancel={() => setDeleting(null)}
      >
        {deleting ? (
          <T tone="muted">
            <Text style={{ color: t.text }}>{jobTitle(deleting)}</Text> and all its files ({deleting.upload ? "the uploaded file" : "the downloaded video"}, the
            Transcript and the Candidates) will be removed. This can't be undone.
            {project ? " Its other videos stay in the Media Library." : ""}
          </T>
        ) : null}
      </ConfirmDialog>
    </Panel>
  );
});

// One Job of the list: its still, title, age and status, opening its page, and its delete. Drawn
// again only when something it shows has changed.
const JobRow = memo(function JobRow({
  job,
  first,
  project,
  noun,
  when,
  where,
  onDelete,
}: {
  job: Job;
  first: boolean;
  project: boolean;
  noun: string;
  // How long ago it was made, and the machine it is on when that isn't this one.
  when: string;
  where: string | null | undefined;
  onDelete: (job: Job) => void;
}) {
  const t = useTokens();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4, borderTopWidth: first ? 0 : 1, borderTopColor: t.border }}>
      <Pressable
        accessibilityRole="link"
        accessibilityLabel={`${jobTitle(job)}, ${when}`}
        onPress={() => router.push(project ? `/projects/${job.id}` : `/jobs/${job.id}`)}
        style={({ pressed }) => ({
          flex: 1,
          minWidth: 0,
          minHeight: 80,
          flexDirection: "row",
          alignItems: "center",
          gap: 12,
          paddingHorizontal: 8,
          paddingVertical: 8,
          borderRadius: RADIUS.control,
          backgroundColor: pressed ? t.fill : "transparent",
        })}
      >
        <Thumbnail job={job} />
        {/* On a phone the status goes under the title, which keeps the width. */}
        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
          <View>
            <T weight="500" numberOfLines={1}>
              {jobTitle(job)}
            </T>
            <T size="sm" tone="muted" numberOfLines={1}>
              {when}
              {where ? ` · On ${where}` : ""}
              {job.options.brief ? ` · ${job.options.brief}` : ""}
            </T>
          </View>
          <StatusBadge status={job.status} uploaded={job.upload !== null} />
        </View>
        <ChevronRight size={18} color={t.muted} />
      </Pressable>
      {project ? (
        <Button variant="ghost" size="icon" accessibilityLabel={`Exports of ${jobTitle(job)}`} onPress={() => router.push(`/projects/${job.id}/clips`)}>
          <Download size={18} color={t.muted} />
        </Button>
      ) : null}
      <Button variant="ghost" size="icon" accessibilityLabel={`Delete ${noun} ${jobTitle(job)}`} onPress={() => onDelete(job)}>
        <Trash2 size={18} color={t.muted} />
      </Button>
    </View>
  );
});

// Rows shaped like the Jobs' own, while the first page loads.
function JobsSkeleton() {
  const t = useTokens();
  return (
    <View accessibilityLabel="Loading the Jobs" style={{ marginTop: 12, marginHorizontal: -8 }}>
      {[0, 1, 2, 3].map((row) => (
        <View key={row} style={{ flexDirection: "row", alignItems: "center", gap: 4, borderTopWidth: row === 0 ? 0 : 1, borderTopColor: t.border }}>
          <View style={{ flex: 1, minHeight: 80, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 8, paddingVertical: 8 }}>
            <Skeleton style={{ width: 80, aspectRatio: 16 / 9, borderRadius: RADIUS.control - 8 }} />
            <View style={{ flex: 1, gap: 4 }}>
              <Skeleton style={{ marginVertical: 4, height: 16, width: "60%", borderRadius: 999 }} />
              <Skeleton style={{ marginVertical: 3, height: 14, width: "40%", borderRadius: 999 }} />
              <Skeleton style={{ marginVertical: 3, height: 14, width: 96, borderRadius: 999 }} />
            </View>
            <View style={{ width: 18 }} />
          </View>
          <View style={{ width: 44 }} />
        </View>
      ))}
    </View>
  );
}

// A 16:9 still of the Job's video, with its length once that's known; a film icon until there's one.
function Thumbnail({ job }: { job: Job }) {
  const t = useTokens();
  const src = jobThumbnail(job);
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <View
      style={{
        width: 80,
        aspectRatio: 16 / 9,
        borderRadius: RADIUS.control - 8,
        overflow: "hidden",
        backgroundColor: t.fill,
        borderWidth: 1,
        borderColor: t.border,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {src && failed !== src ? (
        <ApiImage uri={src} onError={() => setFailed(src)} style={{ position: "absolute", inset: 0 }} resizeMode="cover" />
      ) : (
        <Film size={20} color={t.muted} />
      )}
      {job.source ? (
        <View style={{ position: "absolute", right: 4, bottom: 4, borderRadius: 4, backgroundColor: "rgba(0,0,0,0.7)", paddingHorizontal: 4 }}>
          <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: "500", color: "#fff", fontVariant: ["tabular-nums"] }}>
            {formatClock(job.source.metadata.duration)}
          </Text>
        </View>
      ) : null}
    </View>
  );
}
