// Long work kept running with the screen off or the app in the background: the foreground service of
// modules/work-service, counted by WorkTracker (workTracker.ts). Begin a Work where long work starts
// and end it when it is done:
//
//   const work = beginWork("kokoro-download", "Downloading Kokoro");
//   try { … work.progress(arrived / total); … } finally { work.end(); }
//
// The first Work asks for the notification permission (Android 13+), once; the work runs whether it
// is granted or not (the service runs either way, its notification hidden when it isn't).

import { PermissionsAndroid, Platform } from "react-native";

import { trackWork } from "../../ui/playbackLog";

import WorkService from "../../../modules/work-service";
import { readJson, dataFile, writeJson } from "../storage";
import { jobChanges, jobs } from "../stores/jobs";
import type { StoredJob } from "../stores/jobsModel";
import { jobWork, WorkTracker, type WorkHandle } from "./workTracker";

export type { WorkHandle } from "./workTracker";

const ASKED_FILE = () => dataFile("notifications-asked.json");

let asking = false;

// Ask for POST_NOTIFICATIONS the first time work starts (on Android 13+, where it is a runtime
// permission); never again once asked, whatever the answer (Android's settings for the app can grant it later).
function askForNotifications(): void {
  if (asking || Platform.OS !== "android" || Number(Platform.Version) < 33) return;
  asking = true;
  const permission = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
  void (async () => {
    try {
      if (readJson<boolean>(ASKED_FILE()) === true || (await PermissionsAndroid.check(permission))) return;
      writeJson(ASKED_FILE(), true);
      if ((await PermissionsAndroid.request(permission)) === PermissionsAndroid.RESULTS.GRANTED) tracker.refresh();
    } catch (error) {
      console.warn("work: asking for the notification permission failed", error);
    }
  })();
}

const tracker = new WorkTracker(
  WorkService,
  { now: () => Date.now(), set: (run, ms) => setTimeout(run, ms), clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) },
  askForNotifications,
);

WorkService?.addListener("onTimeout", () => tracker.serviceStopped());

// Begin a piece of long work called `title` ("Rendering"), known in logs by `id`.
export function beginWork(id: string, title: string, fraction: number | null = null, text: string | null = null): WorkHandle {
  const work = tracker.begin(id, title, fraction, text);
  const done = trackWork(`${id}: ${title}`);
  return {
    ...work,
    end() {
      done();
      work.end();
    },
  };
}

// Run `body` as a Work.
export async function withWork<T>(id: string, title: string, body: (work: WorkHandle) => Promise<T>): Promise<T> {
  const work = beginWork(id, title);
  try {
    return await body(work);
  } finally {
    work.end();
  }
}

// Follow the Job while the Worker runs it (jobsPipeline.ts's drain, around `run`): a Work while one of
// its stages runs (downloading, transcribing, analyzing, rendering), showing the stage, the Job's
// progress and its message's first sentence; none while it is queued or waits for the LLM. `end` once
// the Worker is done with it.
export function followJob(jobId: string): { end(): void } {
  let work: WorkHandle | null = null;
  const show = (job: StoredJob | null) => {
    const state = job === null ? null : jobWork(job);
    if (state === null) {
      work?.end();
      work = null;
      return;
    }
    if (work === null) work = beginWork(`job-${jobId}`, state.title, state.fraction, state.text);
    else work.update(state);
  };
  const unlisten = jobChanges.listen(({ id, job }) => {
    if (id === jobId) show(job);
  });
  show(jobs.find(jobId));
  return {
    end() {
      unlisten();
      work?.end();
      work = null;
    },
  };
}
