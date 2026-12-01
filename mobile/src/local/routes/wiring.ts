// What the library's stores ask of the Jobs side (stores/libraryUses.ts): every Job's Candidates with
// their Revision History, and whether the Worker is busy. Saving a Template from a Candidate isn't
// registered yet: it answers 501 until the Template capture is ported.

import { provideCandidates, provideWorkerBusy, type CandidateRecord } from "../stores/libraryUses";
import { jobs } from "../stores/jobs";
import { workerBusy } from "../stores/jobsPipeline";

provideCandidates(function* (): Iterable<CandidateRecord> {
  for (const job of jobs.all()) {
    for (const candidate of jobs.loadCandidates(job.id) ?? []) {
      yield {
        jobId: job.id,
        candidate: candidate as unknown as Record<string, unknown>,
        history: jobs.revisionHistory(job.id, candidate.id).map((entry) => ({
          revision: entry.revision,
          candidate: entry.candidate as unknown as Record<string, unknown>,
        })),
      };
    }
  }
});

provideWorkerBusy(workerBusy);
