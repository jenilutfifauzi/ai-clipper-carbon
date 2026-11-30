import type { JobDetail, JobProgress } from "@/shared/api";

// The Job's progress as loaded, before its events say more (JobPage.tsx's progressOf).
export function progressOf(job: JobDetail): JobProgress {
  const { status, stage, progress, message, error, warnings, quota } = job;
  return { status, stage, progress, message, error, warnings, retry_at: quota?.retry_at ?? null };
}
