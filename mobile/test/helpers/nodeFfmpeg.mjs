// The phone's ffmpeg runner (src/local/native/ffmpeg.ts) over the ffmpeg and ffprobe on this machine,
// for the tests that run the render port's commands.
import { spawn, spawnSync } from "node:child_process";

export const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

function run(binary, args, signal) {
  return new Promise((resolve) => {
    const child = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    let log = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (log += chunk));
    signal?.addEventListener("abort", () => child.kill());
    child.on("close", (code) => resolve({ code: code ?? 255, output, log }));
  });
}

export const nodeFfmpeg = {
  ffmpeg: async (args, options = {}) => {
    const { code, log } = await run("ffmpeg", args, options.signal);
    return { code, log };
  },
  ffprobe: async (args) => {
    const { code, output, log } = await run("ffprobe", args);
    return { code, output, log };
  },
  fontsDir: async () => "/tmp",
};
