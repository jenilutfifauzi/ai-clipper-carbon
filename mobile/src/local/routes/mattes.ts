// The Matte routes of backend/app/api.py on the phone (stores/mattes.ts): how a saved Candidate's
// Matte is coming along, its missing pieces asked for. The Media Library's Matte files and the person
// model's routes are in library.ts.

import { HttpError, post } from "../http";
import { candidateMatte } from "../stores/mattes";

// MatteRequest: { retry: bool = false }, or no body.
function retryOf(body: unknown): boolean {
  if (body === undefined || body === null) return false;
  const retry = (body as { retry?: unknown }).retry;
  if (retry === undefined) return false;
  if (typeof retry !== "boolean") {
    throw new HttpError(422, [{ type: "bool_type", loc: ["body", "retry"], msg: "Input should be a valid boolean", input: retry }]);
  }
  return retry;
}

post("/jobs/{job_id}/candidates/{candidate_id}/matte", (request) =>
  candidateMatte(request.params.job_id, request.params.candidate_id, retryOf(request.body)),
);
