// Ported from frontend/src/pages/job/advanced/agent/ui/DataTable.tsx (keep in step with the web).
import { View } from "react-native";

import type { AgentUi } from "@/shared/api";
import { T } from "@/ui/components";
import { useTokens } from "@/ui/theme";
import { MeasuredTable } from "../table";

/** The Agent's table: its columns over its rows, scrolling sideways when it is wider than the chat. */
export function DataTable({ ui }: { ui: Extract<AgentUi, { kind: "table" }> }) {
  const t = useTokens();
  const columns = Math.max(ui.columns.length, ...ui.rows.map((row) => row.length));
  return (
    <View style={{ gap: 4, borderRadius: 8, borderWidth: 1, borderColor: t.border, paddingHorizontal: 12, paddingVertical: 8 }}>
      {ui.title ? (
        <T size="sm" weight="500">
          {ui.title}
        </T>
      ) : null}
      <MeasuredTable
        fill
        rows={[
          ui.columns.map((column, index) => (
            <T key={index} size="xs" weight="500" tone="muted" tabular>
              {column}
            </T>
          )),
          ...ui.rows.map((row) =>
            row.map((cell, index) => (
              <T key={index} size="xs" tabular selectable>
                {String(cell)}
              </T>
            )),
          ),
        ]}
        rowStyle={(row) => (row > 0 ? { borderTopWidth: 1, borderTopColor: t.border } : undefined)}
        cellStyle={(_, column) => ({ paddingVertical: 4, paddingRight: column === columns - 1 ? 0 : 12 })}
      />
    </View>
  );
}
