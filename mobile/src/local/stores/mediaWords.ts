// Media Words (backend/app/media_words.py, docs/adr/0020): the Words of a Media Library video, its
// whole sound transcribed once per language and Whisper model and kept beside it, in
// media/<id>.words/<language>-<model>.json, in seconds into the item; a failure is kept beside them in
// <language>-<model>.failed.json until a Retry. The item's delete takes the folder with it
// (media.remove deletes everything named `<id>.`). The Whisper model is the one in force when asked:
// the phone's setting, which can change between runs, where the server's store has one model.
//
// The Worker runs one transcription at a time, so a run needs no lock of its own; what is queued is
// remembered in this run of the app, as the server's store does in its process.

import { File } from "expo-file-system";

import type { Word } from "@/shared/api";

import { dataDir, readJson, removeFile, writeJson } from "../storage";
import { MEDIA_DIR } from "./media";
import { mediaWordsFailureName, mediaWordsName } from "./transcription";

export type MediaWordsStatus = "ready" | "pending" | "failed" | "none";

interface SavedWords {
  language: string;
  model: string;
  words: Word[];
}

interface Failure {
  language: string;
  model: string;
  error: string;
  again: boolean;
}

// The item's transcription failed, now or before a Retry: its message is the error.
export class MediaWordsFailed extends Error {}

const key = (mediaId: string, language: string) => `${mediaId}/${language}`;

class MediaWordsStore {
  private queued = new Set<string>();
  // Those to transcribe again, though saved (until it runs; a failure keeps it on disk).
  private again = new Set<string>();

  file(mediaId: string, language: string, model: string): File {
    return new File(dataDir(MEDIA_DIR, `${mediaId}.words`), mediaWordsName(language, model));
  }

  private failureFile(mediaId: string, language: string, model: string): File {
    return new File(dataDir(MEDIA_DIR, `${mediaId}.words`), mediaWordsFailureName(language, model));
  }

  private failure(mediaId: string, language: string, model: string): Failure | null {
    let failure: Failure | undefined;
    try {
      failure = readJson<Failure>(this.failureFile(mediaId, language, model));
    } catch {
      return null;
    }
    return failure && failure.language === language && failure.model === model ? failure : null;
  }

  // The item's Words in `language` with `model`, in seconds into it; null when there are none.
  saved(mediaId: string, language: string, model: string): Word[] | null {
    let saved: SavedWords | undefined;
    try {
      saved = readJson<SavedWords>(this.file(mediaId, language, model));
    } catch {
      return null;
    }
    return saved && saved.language === language && saved.model === model && Array.isArray(saved.words) ? saved.words : null;
  }

  // Pending while queued, failed until a Retry, else ready or none (MediaWordsStore.status).
  status(mediaId: string, language: string, model: string): MediaWordsStatus {
    if (this.queued.has(key(mediaId, language))) return "pending";
    if (this.failure(mediaId, language, model)) return "failed";
    return this.saved(mediaId, language, model) !== null ? "ready" : "none";
  }

  error(mediaId: string, language: string, model: string): string | null {
    return this.failure(mediaId, language, model)?.error ?? null;
  }

  // Note that the item's transcription is queued, unless it is saved or failed (until a Retry).
  queue(mediaId: string, language: string, model: string): void {
    if (this.saved(mediaId, language, model) === null && !this.failure(mediaId, language, model)) this.queued.add(key(mediaId, language));
  }

  // Forget the item's failure and queue it; with `again` (or when transcribing it again is what
  // failed), even when it is saved, to be transcribed again and its file replaced.
  retry(mediaId: string, language: string, model: string, again = false): void {
    const failure = this.failure(mediaId, language, model);
    removeFile(this.failureFile(mediaId, language, model));
    const which = key(mediaId, language);
    if (again || failure?.again) this.again.add(which);
    if (this.again.has(which)) {
      this.queued.add(which);
      return;
    }
    this.queue(mediaId, language, model);
  }

  unqueue(mediaId: string, language: string): void {
    this.queued.delete(key(mediaId, language));
  }

  // The item's Words: those saved (unless it is to be transcribed again), else those `hear` gives,
  // saved. MediaWordsFailed when `hear` fails with anything `interrupted` doesn't take (a stop),
  // which is remembered, or when it failed before, until a Retry. Either way it is no longer queued.
  async transcribe(
    mediaId: string,
    language: string,
    model: string,
    hear: () => Promise<Word[]>,
    interrupted: (error: unknown) => boolean,
  ): Promise<Word[]> {
    const which = key(mediaId, language);
    try {
      const failure = this.failure(mediaId, language, model);
      if (failure) throw new MediaWordsFailed(failure.error);
      const saved = this.saved(mediaId, language, model);
      if (saved !== null && !this.again.has(which)) return saved;
      let words: Word[];
      try {
        words = await hear();
      } catch (error) {
        if (interrupted(error)) throw error;
        const message = (error instanceof Error && error.message) || String(error);
        const failed: Failure = { language, model, error: message, again: this.again.has(which) };
        writeJson(this.failureFile(mediaId, language, model), failed);
        throw new MediaWordsFailed(message);
      }
      writeJson(this.file(mediaId, language, model), { language, model, words } satisfies SavedWords);
      removeFile(this.failureFile(mediaId, language, model));
      this.again.delete(which);
      return words;
    } finally {
      this.queued.delete(which);
    }
  }
}

export const mediaWords = new MediaWordsStore();
