// Registers every route of the local backend (src/local/http.ts) and its streams (events.ts).
// Imported once by the root layout, before the first request.
import "./jobs";
import "./library";
import "./wiring";
import "./derived";
import "./ffmpeg";
// Last: what isn't ported yet answers 501, after every route that is.
import "./unavailable";
