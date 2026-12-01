// The Agent's routes (backend/app/agent/routes.py): its providers and keys under /agent, and a
// Candidate's Agent Turns and Agent Threads under /jobs/{job}/candidates/{candidate}/agent, answered
// by the local backend (src/local/agent). The API providers run on the phone; the ACP agents are
// listed as not installed and refused as the backend refuses one that isn't.

import { stream } from "../events";
import { dispatch, del, get, HttpError, LocalFile, patch, post, put, type Request } from "../http";
import { checkedAttachments, forgetImages, imageFile, InvalidAttachments, resolve, BadAttachments, UnknownCandidate } from "../agent/attachments";
import { topic } from "../agent/chat";
import { acpStatus, apiStatus, notInstalled, PROVIDERS, providerById, type ApiProvider, type SavedCredential } from "../agent/providers";
import { agentSessions, credential, deleteCredential, saveCredential, threadsOf, TurnRunning } from "../agent/sessions";
import { NoThread } from "../agent/threads";
import { jobs, savedProfile } from "../stores/jobs";
import { JobNotFound } from "../stores/jobsModel";

const CANDIDATE = "/jobs/{job_id}/candidates/{candidate_id}/agent";

interface FieldError {
  type: string;
  loc: (string | number)[];
  msg: string;
  input: unknown;
}

const invalid = (errors: FieldError[]) => new HttpError(422, errors);

function bodyOf(request: Request): Record<string, unknown> {
  const body = request.body;
  if (body === undefined) throw invalid([{ type: "missing", loc: ["body"], msg: "Field required", input: null }]);
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw invalid([{ type: "model_attributes_type", loc: ["body"], msg: "Input should be a valid dictionary or object to extract fields from", input: body }]);
  }
  return body as Record<string, unknown>;
}

// A string field as pydantic checks `str` (with min_length 1 when `filled`); `optional` takes null or nothing.
function text(body: Record<string, unknown>, field: string, errors: FieldError[], { optional = false, filled = true } = {}): string | null {
  const value = body[field];
  if (value === undefined || value === null) {
    if (!optional) errors.push({ type: "missing", loc: ["body", field], msg: "Field required", input: body });
    return null;
  }
  if (typeof value !== "string") errors.push({ type: "string_type", loc: ["body", field], msg: "Input should be a valid string", input: value });
  else if (filled && !value.length) errors.push({ type: "string_too_short", loc: ["body", field], msg: "String should have at least 1 character", input: value });
  return typeof value === "string" ? value : null;
}

function existingCandidate(jobId: string, candidateId: string): void {
  try {
    jobs.get(jobId);
  } catch (error) {
    if (error instanceof JobNotFound) throw new HttpError(404, `No Job ${jobId}`);
    throw error;
  }
  if (!(jobs.loadCandidates(jobId) ?? []).some((candidate) => candidate.id === candidateId)) throw new HttpError(404, `Job ${jobId} has no Candidate ${candidateId}`);
}

// The Agent Thread a request names, which must be the Candidate's; the newest when it names none.
function threadOf(jobId: string, candidateId: string, thread: string | null): string {
  const threads = threadsOf(jobId);
  if (thread === null) return threads.newest(candidateId).id;
  if (!threads.list(candidateId).some((each) => each.id === thread)) throw new HttpError(404, `Candidate ${candidateId} has no Agent Thread ${thread}`);
  return thread;
}

const pyRepr = (value: string) => (value.includes("'") && !value.includes('"') ? `"${value}"` : `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`);

function provider(providerId: string) {
  const found = providerById(providerId);
  if (found === null) throw new HttpError(404, `No Agent Provider ${pyRepr(providerId)}`);
  return found;
}

function apiProvider(providerId: string): ApiProvider {
  const found = provider(providerId);
  if (found.kind !== "api") throw new HttpError(400, `${found.label} signs in with its own login, not a key`);
  return found;
}

async function listing(found: ApiProvider) {
  return { provider: found, status: apiStatus(found, await credential(found.id)) };
}

// ---- Providers and keys ----

get("/agent/providers", async () =>
  Promise.all(PROVIDERS.map(async (each) => (each.kind === "acp" ? { provider: each, status: acpStatus(each) } : listing(each)))),
);

post("/agent/providers/{provider_id}/login", ({ params }) => {
  const found = provider(params.provider_id);
  if (found.kind !== "acp") throw new HttpError(400, `${found.label} takes a key, not a sign-in`);
  // No coding agent runs on a phone: as the backend answers for one that isn't installed.
  throw new HttpError(400, notInstalled(found));
});

get("/agent/providers/{provider_id}/models", ({ params }) => {
  const found = provider(params.provider_id);
  if (found.kind !== "acp") throw new HttpError(400, `${found.label}'s models are listed with it`);
  throw new HttpError(400, notInstalled(found));
});

put("/agent/credentials/{provider_id}", async (request) => {
  const found = apiProvider(request.params.provider_id);
  const body = bodyOf(request);
  const errors: FieldError[] = [];
  const update: SavedCredential = {};
  for (const field of ["api_key", "base_url", "model"] as const) {
    if (!(field in body)) continue;
    update[field] = text(body, field, errors, { optional: true });
  }
  if (errors.length) throw invalid(errors);
  if (update.base_url && !found.base_url_editable) throw new HttpError(400, `${found.label}'s base URL can't be changed`);
  await saveCredential(found.id, update);
  return listing(found);
});

del("/agent/credentials/{provider_id}", async ({ params }) => {
  const found = apiProvider(params.provider_id);
  await deleteCredential(found.id);
});

// ---- A Candidate's Agent Turns ----

post(
  `${CANDIDATE}/turns`,
  async (request) => {
    const { job_id: jobId, candidate_id: candidateId } = request.params;
    const body = bodyOf(request);
    const errors: FieldError[] = [];
    const providerId = text(body, "provider", errors, { filled: false });
    const model = text(body, "model", errors, { optional: true });
    const prompt = text(body, "prompt", errors);
    const tab = text(body, "tab", errors);
    const thread = text(body, "thread", errors, { optional: true });
    let attachments: ReturnType<typeof checkedAttachments> = [];
    try {
      attachments = checkedAttachments(body.attachments);
    } catch (error) {
      if (error instanceof InvalidAttachments) errors.push(...error.errors);
      else throw error;
    }
    if (errors.length) throw invalid(errors);
    existingCandidate(jobId, candidateId);
    const found = provider(providerId!);
    // No coding agent runs on a phone: refused as the backend refuses one that isn't installed.
    if (found.kind !== "api") throw new HttpError(400, notInstalled(found));
    const key = await credential(found.id);
    if (key === null) throw new HttpError(400, `${found.label} has no key: add one in the Agent tab's setup`);
    const chosen = model || key.model || found.default_model;
    if (!chosen) throw new HttpError(400, `Choose a model for ${found.label}`);
    if (!found.sees_images && attachments.some((each) => each.kind === "image")) {
      throw new HttpError(400, `${found.label} can't see images: send them to an Agent Provider that can, or remove them`);
    }
    const into = threadOf(jobId, candidateId, thread);
    let attached;
    try {
      attached = resolve(jobId, candidateId, attachments, savedProfile);
    } catch (error) {
      if (error instanceof UnknownCandidate) throw new HttpError(404, error.message);
      if (error instanceof BadAttachments) throw new HttpError(400, error.message);
      throw error;
    }
    try {
      return { turn: agentSessions.send(jobId, candidateId, tab!, found, chosen, key, prompt!, into, attached) };
    } catch (error) {
      // The message didn't go out: its images aren't kept for a chip that won't show.
      forgetImages(jobId, attached.sent);
      if (error instanceof TurnRunning) throw new HttpError(409, error.message);
      throw error;
    }
  },
  202,
);

post(
  `${CANDIDATE}/cancel`,
  async (request) => {
    const errors: FieldError[] = [];
    const tab = text(bodyOf(request), "tab", errors);
    if (errors.length) throw invalid(errors);
    await agentSessions.cancel(request.params.job_id, request.params.candidate_id, tab!);
  },
  204,
);

// The first and last Revision a finished turn of any of the Candidate's Threads saved.
function turnRevisions(jobId: string, candidateId: string, turn: string): [number, number] {
  const kept = threadsOf(jobId).findTurn(candidateId, turn);
  if (kept === null) throw new HttpError(404, `Candidate ${candidateId} has no finished Agent Turn ${turn}`);
  if (kept.first_revision === null || kept.last_revision === null) throw new HttpError(409, `Agent Turn ${turn} saved no Revision`);
  return [kept.first_revision, kept.last_revision];
}

// Restore Revision `revision` as the Candidate's next, as the Revision History's Restore route does.
async function restored(request: Request, revision: number) {
  const { job_id: jobId, candidate_id: candidateId } = request.params;
  const answer = await dispatch("POST", `/jobs/${encodeURIComponent(jobId)}/candidates/${encodeURIComponent(candidateId)}/revisions/${revision}/restore`, {
    headers: request.headers,
  });
  if (answer.status >= 400) throw new HttpError(answer.status, (answer.body as { detail?: unknown } | undefined)?.detail ?? "Restore failed");
  return answer.body;
}

// Restore the Revision before the finished turn's first (ADR 0028), as the Candidate's next Revision.
post(`${CANDIDATE}/turns/{turn}/revert`, async (request) => {
  const { job_id: jobId, candidate_id: candidateId, turn } = request.params;
  existingCandidate(jobId, candidateId);
  const [first] = turnRevisions(jobId, candidateId, turn);
  const before = [...jobs.revisionHistory(jobId, candidateId)].reverse().find((entry) => entry.revision < first);
  if (!before) throw new HttpError(409, `The Revision History no longer keeps the state before Agent Turn ${turn}`);
  return restored(request, before.revision);
});

// Bring back the finished turn's last Revision, as the Candidate's next Revision.
post(`${CANDIDATE}/turns/{turn}/restore`, async (request) => {
  const { job_id: jobId, candidate_id: candidateId, turn } = request.params;
  existingCandidate(jobId, candidateId);
  const [, last] = turnRevisions(jobId, candidateId, turn);
  return restored(request, last);
});

get(`${CANDIDATE}/transcript`, ({ params, query }) => {
  existingCandidate(params.job_id, params.candidate_id);
  const thread = threadOf(params.job_id, params.candidate_id, query.get("thread"));
  return threadsOf(params.job_id).transcript(params.candidate_id, thread);
});

// An image sent to the Agent with a message, for its chip in the chat.
get(`${CANDIDATE}/attachments/{image_id}`, ({ params }) => {
  existingCandidate(params.job_id, params.candidate_id);
  const found = imageFile(params.job_id, params.image_id);
  if (found === null) throw new HttpError(404, `No image ${params.image_id} was sent to the Agent`);
  return new LocalFile(found.file.uri, found.type);
});

// ---- Agent Threads ----

get(`${CANDIDATE}/threads`, ({ params }) => {
  existingCandidate(params.job_id, params.candidate_id);
  const threads = threadsOf(params.job_id);
  threads.newest(params.candidate_id);
  return threads.list(params.candidate_id);
});

post(
  `${CANDIDATE}/threads`,
  ({ params }) => {
    existingCandidate(params.job_id, params.candidate_id);
    return threadsOf(params.job_id).create(params.candidate_id);
  },
  201,
);

patch(`${CANDIDATE}/threads/{thread}`, (request) => {
  const { job_id: jobId, candidate_id: candidateId, thread } = request.params;
  const body = bodyOf(request);
  const errors: FieldError[] = [];
  const given = text(body, "title", errors, { filled: false });
  const title = given?.trim() ?? "";
  if (given !== null && !title) errors.push({ type: "string_too_short", loc: ["body", "title"], msg: "String should have at least 1 character", input: given });
  if (title.length > 200) errors.push({ type: "string_too_long", loc: ["body", "title"], msg: "String should have at most 200 characters", input: given });
  if (errors.length) throw invalid(errors);
  existingCandidate(jobId, candidateId);
  try {
    return threadsOf(jobId).rename(candidateId, thread, title);
  } catch (error) {
    if (error instanceof NoThread) throw new HttpError(404, `Candidate ${candidateId} has no Agent Thread ${thread}`);
    throw error;
  }
});

// Forget the Thread and its turns; 409 while a turn runs in it. The Revisions its turns saved stay.
del(`${CANDIDATE}/threads/{thread}`, ({ params }) => {
  const { job_id: jobId, candidate_id: candidateId, thread } = params;
  existingCandidate(jobId, candidateId);
  if (agentSessions.threadBusy(jobId, candidateId, thread)) throw new HttpError(409, `An Agent Turn is running in Agent Thread ${thread}`);
  try {
    threadsOf(jobId).remove(candidateId, thread);
  } catch (error) {
    if (error instanceof NoThread) throw new HttpError(404, `Candidate ${candidateId} has no Agent Thread ${thread}`);
    throw error;
  }
});

// `ready` with the turns running now, then each Agent Turn's events on this Candidate.
stream(`${CANDIDATE}/events`, (params, emit) => {
  const { job_id: jobId, candidate_id: candidateId } = params;
  try {
    existingCandidate(jobId, candidateId);
  } catch {
    return () => {};
  }
  emit("ready", { running: agentSessions.running(jobId, candidateId) });
  return agentSessions.watch(topic(jobId, candidateId), (event) => emit(event.type, event));
});
