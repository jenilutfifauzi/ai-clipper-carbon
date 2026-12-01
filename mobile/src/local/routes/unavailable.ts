// What the phone can't do yet answers 501. Registered after every other route (routes/index.ts): a
// route registered earlier answers its path first (http.ts's `find` takes the first that matches),
// so a ported route needs no change here, and this list only shrinks.

import { get, HttpError, post } from "../http";

const UNAVAILABLE: [string, string, string][] = [
  // Background removal needs the person model (spec slice 5).
  ["POST", "/jobs/{job_id}/candidates/{candidate_id}/matte", "Background removal isn't"],
];

for (const [method, path, what] of UNAVAILABLE) {
  (method === "GET" ? get : post)(path, () => {
    throw new HttpError(501, `${what} available on the phone yet`);
  });
}
