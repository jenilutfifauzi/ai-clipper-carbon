import { Children, isValidElement, type ReactNode } from "react";
import { View, type StyleProp, type ViewStyle } from "react-native";

/**
 * The web's `grid grid-cols-N gap-2` of cards (the Media, Text, Stickers and Templates tabs): rows of
 * `columns` equal cells, the last row's empty cells kept, so every card is as wide as the others.
 */
export function Grid({ columns, gap = 8, children, style }: { columns: number; gap?: number; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const cells = Children.toArray(children).filter((child) => child !== null && child !== undefined && typeof child !== "boolean");
  const rows: ReactNode[][] = [];
  for (let i = 0; i < cells.length; i += columns) rows.push(cells.slice(i, i + columns));
  return (
    <View style={[{ gap }, style]}>
      {rows.map((row, r) => (
        <View key={r} style={{ flexDirection: "row", gap, alignItems: "flex-start" }}>
          {Array.from({ length: columns }, (_, c) => {
            const cell = row[c];
            return (
              <View key={cell !== undefined && isValidElement(cell) && cell.key !== null ? cell.key : `empty-${c}`} style={{ flex: 1, minWidth: 0 }}>
                {cell}
              </View>
            );
          })}
        </View>
      ))}
    </View>
  );
}
