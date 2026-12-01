// The built-in style Presets as the app ships them (assets/backend/style-presets.json, from the backend).
import { readFileSync } from "node:fs";

export const BUILTIN_STYLE_PRESETS = JSON.parse(readFileSync(new URL("../../assets/backend/style-presets.json", import.meta.url), "utf8"));
