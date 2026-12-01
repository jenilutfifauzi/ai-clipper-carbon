// The Agent's system prompt (backend/app/agent/prompt.py): the scoped server's instructions, then the
// Candidate it works on. Pure, so that node's tests run it.

import type { Candidate } from "@/shared/api";

import { fixed } from "../render/py.ts";
import { duration } from "../stores/candidates.ts";

export function systemPrompt(instructions: string, jobId: string, candidate: Candidate): string {
  return `${instructions}

# This Agent Session
Job: ${jobId}
Candidate: ${candidate.id}
Title: ${candidate.title}
Length: ${fixed(duration(candidate), 1)} s
Canvas Aspect: ${candidate.aspect}
Segments: ${candidate.segments.length}
Text Layers: ${candidate.text_layers.length}
Music Clips: ${candidate.music.length}
Overlays: ${candidate.overlays.length}
Shapes: ${candidate.shapes.length}

Pass this Job's and this Candidate's ids to every tool. Read the Candidate (get_candidate) before you edit it.

Your answers are shown as Markdown in the owner's chat. To offer alternatives the owner picks from, call
show_ui with \`choices\`; after a change worth seeing, with \`candidate\`; for data, \`table\` or \`key_values\`;
for a warning or steps, \`callout\`. At most once or twice a turn, and never for what a sentence says.`;
}
