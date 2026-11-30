// A table drawn natively, for ChatMarkdown's GFM tables and the Agent's DataTable: React Native has no
// table layout, so each column is as wide as its widest cell, measured as the cells lay out. It
// scrolls sideways when it is wider than the chat, as the web's `overflow-x-auto` does.
import { useCallback, useState, type ReactNode } from "react";
import { ScrollView, View, type StyleProp, type ViewStyle } from "react-native";

// A cell wraps past this, rather than stretching its column without end.
const MAX_CELL = 240;

export function MeasuredTable({
  rows,
  cellStyle,
  rowStyle,
  fill = false,
}: {
  // The rows of cells, the header first when there is one.
  rows: ReactNode[][];
  cellStyle?: (row: number, column: number) => StyleProp<ViewStyle>;
  rowStyle?: (row: number) => StyleProp<ViewStyle>;
  // As wide as the chat at least (the web's `w-full`): the last column takes what is left.
  fill?: boolean;
}) {
  const [widths, setWidths] = useState<number[]>([]);
  const measure = useCallback((column: number, width: number) => {
    const rounded = Math.ceil(width);
    setWidths((all) => {
      if ((all[column] ?? 0) >= rounded) return all;
      const next = [...all];
      next[column] = rounded;
      return next;
    });
  }, []);
  const columns = Math.max(0, ...rows.map((row) => row.length));
  return (
    <ScrollView horizontal nestedScrollEnabled showsHorizontalScrollIndicator={false} contentContainerStyle={fill ? { minWidth: "100%" } : undefined}>
      <View style={fill ? { flexGrow: 1 } : undefined}>
        {rows.map((row, r) => (
          <View key={r} style={[{ flexDirection: "row" }, rowStyle?.(r)]}>
            {Array.from({ length: columns }, (_, c) => (
              <View
                key={c}
                onLayout={(event) => measure(c, event.nativeEvent.layout.width)}
                style={[{ minWidth: widths[c], maxWidth: fill && c === columns - 1 ? undefined : MAX_CELL }, fill && c === columns - 1 && { flexGrow: 1 }, cellStyle?.(r, c)]}
              >
                {row[c] ?? null}
              </View>
            ))}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}
