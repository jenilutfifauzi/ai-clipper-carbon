// The pure part of frontend/src/pages/job/advanced/agent/ToolRow.tsx, for the modules that import it (keep in step).
import type { AgentTurnPart } from "../../../../api";

export type ToolPart = Extract<AgentTurnPart, { type: "tool" }>;

const MCP_PREFIX = /^mcp__.+?__/;

/** A tool's name as the owner reads it: without any `mcp__<server>__` prefix, underscores as spaces. */
export function toolLabel(tool: string): string {
  return tool.replace(MCP_PREFIX, "").replaceAll("_", " ");
}

/** A call's input or output as shown: JSON pretty-printed, anything else (text, a cut JSON) as it is. */
export function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}
