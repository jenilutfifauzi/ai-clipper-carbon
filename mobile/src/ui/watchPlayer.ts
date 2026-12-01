import type { VideoPlayer } from "expo-video";

import { logEvent } from "./playbackLog";

// How long a playing player may go without telling its time before it is logged as stalled.
const STALL_MS = 1500;
const POLL_MS = 1000;
// timeUpdate events are off (0) unless asked for; this is how often they come when they were off.
const TIME_UPDATE_SECS = 0.5;

/**
 * Logs what `player` does (its playing and status changes, errors with their message, the end) and
 * when it is playing but its time stands still for STALL_MS, with its status then. Returns what stops it.
 */
export function watchPlayer(player: VideoPlayer, label: string): () => void {
  if (!(player.timeUpdateEventInterval > 0)) player.timeUpdateEventInterval = TIME_UPDATE_SECS;
  let playing = false;
  let updated = Date.now();
  let reported = false;
  const subscriptions = [
    player.addListener("playingChange", ({ isPlaying }) => {
      playing = isPlaying;
      updated = Date.now();
      reported = false;
      logEvent("playing", `${label} ${isPlaying ? "playing" : "not playing"}`);
    }),
    player.addListener("statusChange", ({ status, oldStatus, error }) => {
      logEvent("status", `${label} ${oldStatus ?? "?"} -> ${status}${error ? ` error: ${error.message}` : ""}`);
    }),
    player.addListener("timeUpdate", () => {
      updated = Date.now();
      reported = false;
    }),
    player.addListener("playToEnd", () => logEvent("end", label)),
  ];
  const poll = setInterval(() => {
    const quiet = Date.now() - updated;
    if (!playing || reported || quiet < STALL_MS) return;
    reported = true;
    let status = "?";
    try {
      status = player.status;
    } catch {
      // Released.
    }
    logEvent("STALL", `${label} plays but its time hasn't moved for ${quiet} ms (status ${status})`);
  }, POLL_MS);
  return () => {
    clearInterval(poll);
    for (const subscription of subscriptions) subscription.remove();
  };
}
