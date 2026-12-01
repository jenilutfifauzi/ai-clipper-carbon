// Where a Job's Source's and a Media Library item's Retimed copies are (render/retimed.ts): the
// rendering.source_copies and MediaStore.retimed of the backend, over the phone's files. The phone keeps
// no proxy of a Media Library video (stores/media.ts): its preview-size copies are made from its own
// file, shrunk as the server's are from the proxy.

import type { StoredJob } from "./jobsModel";
import { jobs } from "./jobs";
import * as media from "./media";
import { dataDir } from "../storage";
import { Copies, makeRetime, RETIMED_DIR, type Copy } from "../render/retimed";
import type { SegmentTime } from "../render/segmentTime";
import { pathOf } from "./renderIo";

// What every video was kept at before an item recorded its own rate (media.UNRECORDED_FPS).
const UNRECORDED_FPS = 30.0;

// rendering.source_copies: the Retimed copies of the Job's Source, in its directory's retimed/.
export function sourceCopies(job: StoredJob): Copies {
  const source = job.source;
  if (source === null) throw new Error(`Job ${job.id} has no Source`);
  const dir = pathOf(jobs.dir(job.id).uri);
  const at = (name: string) => `${dir.replace(/\/+$/, "")}/${name}`;
  const { width, height, fps } = source.metadata;
  return new Copies(at(RETIMED_DIR), { preview: at(source.preview ?? source.video), full: at(source.video) }, [width, height, fps]);
}

// MediaStore.retimed: a video's or a song's Retimed copies, in media/<id>.retimed (a song's of its
// sound alone). MediaNotFound for an image, or a video without its size.
export function mediaCopies(mediaId: string): Copies {
  const item = media.get(mediaId);
  const folder = pathOf(dataDir(media.MEDIA_DIR, `${mediaId}.retimed`).uri).replace(/\/+$/, "");
  const file = pathOf(media.file(mediaId).uri);
  if (item.kind === "audio") return new Copies(folder, { preview: file, full: file }, null);
  if (item.kind !== "video" || !item.width || !item.height) throw new media.MediaNotFound(mediaId);
  return new Copies(folder, { preview: file, full: file }, [item.width, item.height, item.fps ?? UNRECORDED_FPS]);
}

// played_files's `copy_of`: the full-size reversed copy of the item (null: the Job's Source) playing
// `time`, made now if it isn't there, its progress told to `progress`.
export function fullCopyOf(job: StoredJob, progress: (done: number) => void = () => {}, signal?: AbortSignal) {
  return (mediaId: string | null, time: SegmentTime): Promise<Copy> =>
    (mediaId !== null ? mediaCopies(mediaId) : sourceCopies(job)).make("full", makeRetime(time.start, time.end), progress, () => 0, signal);
}
