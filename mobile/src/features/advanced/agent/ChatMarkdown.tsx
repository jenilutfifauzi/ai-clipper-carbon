// Ported from frontend/src/pages/job/advanced/agent/ChatMarkdown.tsx (keep in step with the web). The
// web renders with react-markdown and remark-gfm; here `marked`'s lexer (GFM on) gives the tokens and
// each is drawn as React Native Text and Views, with the web's compact chat styles.
import { marked, type Token, type Tokens } from "marked";
import { Square, SquareCheck } from "lucide-react-native";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Animated, Easing, Linking, ScrollView, Text, View, type TextStyle } from "react-native";

import { TYPE, useReducedMotion } from "@/ui/components";
import { withAlpha } from "@/ui/fields";
import { useTokens, type Tokens as ThemeTokens } from "@/ui/theme";
import { MeasuredTable } from "./table";
import { MONO } from "./ToolRow";

type Context = { t: ThemeTokens; base: TextStyle; color: string; animate: boolean };

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };

// Character references as the browser reads them: the lexer leaves them in the text.
function decode(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, name: string) => {
    if (name[0] === "#") {
      const code = name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

/**
 * The Agent's text as Markdown, with GitHub's tables, task lists and strikethrough. Raw HTML is shown
 * as text, never rendered. While it streams (`streaming`), whatever has come in renders (an unclosed
 * fence as code), each new block and list item fading in: the blocks already drawn keep their place,
 * so only the new ones animate. `textStyle` is the size it is set in (text-sm unless given).
 */
export function ChatMarkdown({ text, streaming = false, textStyle }: { text: string; streaming?: boolean; textStyle?: TextStyle }) {
  const t = useTokens();
  const reduced = useReducedMotion();
  const tokens = useMemo(() => marked.lexer(text, { gfm: true }), [text]);
  const base: TextStyle = { ...TYPE.sm, color: t.text, ...textStyle };
  const context: Context = { t, base, color: (textStyle?.color as string | undefined) ?? t.text, animate: streaming && !reduced };
  return <View style={{ gap: 8 }}>{blocks(tokens, context)}</View>;
}

/* ---------------------------------------------------------------- blocks */

function blocks(tokens: Token[], context: Context): ReactNode[] {
  return tokens.filter((token) => token.type !== "space" && token.type !== "def").map((token, index) => (
    <FadeIn key={index} animate={context.animate}>
      {block(token as Tokens.Generic, context)}
    </FadeIn>
  ));
}

function block(token: Tokens.Generic, context: Context): ReactNode {
  const { t, base, color } = context;
  switch (token.type) {
    case "paragraph":
    case "text":
      return <Text style={[base, { color }]}>{token.tokens ? inline(token.tokens, context) : decode(token.text ?? "")}</Text>;
    case "heading": {
      const heading = token as Tokens.Heading;
      return (
        <Text accessibilityRole="header" style={[base, heading.depth === 1 ? TYPE.base : TYPE.sm, { color, fontWeight: "600" }]}>
          {inline(heading.tokens, context)}
        </Text>
      );
    }
    case "code":
      // A block's code: no chip, its own scroll sideways.
      return (
        <View style={{ borderRadius: 8, backgroundColor: withAlpha(t.bg, 0.6), padding: 8 }}>
          <ScrollView horizontal nestedScrollEnabled showsHorizontalScrollIndicator={false}>
            <Text selectable style={{ fontFamily: MONO, fontSize: 12, lineHeight: 16, color }}>
              {(token as Tokens.Code).text}
            </Text>
          </ScrollView>
        </View>
      );
    case "blockquote":
      return (
        <View style={{ borderLeftWidth: 2, borderLeftColor: t.border, paddingLeft: 8, gap: 8 }}>{blocks((token as Tokens.Blockquote).tokens, { ...context, color: t.muted })}</View>
      );
    case "list":
      return <List list={token as Tokens.List} context={context} />;
    case "hr":
      return <View style={{ height: 1, backgroundColor: t.border }} />;
    case "table":
      return <Table table={token as Tokens.Table} context={context} />;
    case "html":
      // Raw HTML, as text.
      return <Text style={[base, { color }]}>{token.text ?? token.raw}</Text>;
    default:
      return token.raw ? <Text style={[base, { color }]}>{token.raw}</Text> : null;
  }
}

function List({ list, context }: { list: Tokens.List; context: Context }) {
  const { t, base, color } = context;
  const first = typeof list.start === "number" ? list.start : 1;
  return (
    <View style={{ gap: 2 }}>
      {list.items.map((item, index) => (
        <FadeIn key={index} animate={context.animate}>
          <View style={{ flexDirection: "row" }}>
            <View style={{ width: 16, alignItems: list.ordered ? "flex-end" : "center", marginRight: list.ordered ? 4 : 0 }}>
              {item.task ? (
                <View style={{ paddingTop: ((base.lineHeight ?? 20) - 13) / 2 }}>
                  {item.checked ? <SquareCheck size={13} color={t.muted} /> : <Square size={13} color={t.muted} />}
                </View>
              ) : (
                <Text style={[base, { color }]}>{list.ordered ? `${first + index}.` : "•"}</Text>
              )}
            </View>
            <View style={{ flex: 1, minWidth: 0, gap: 8 }}>{blocks(item.tokens.filter((token) => token.type !== "checkbox"), { ...context, animate: false })}</View>
          </View>
        </FadeIn>
      ))}
    </View>
  );
}

function Table({ table, context }: { table: Tokens.Table; context: Context }) {
  const { t, color } = context;
  const cell = (each: Tokens.TableCell, header: boolean) => (
    <Text style={[TYPE.xs, { color, fontWeight: header ? "500" : "400", textAlign: each.align ?? "left" }]}>{inline(each.tokens, context)}</Text>
  );
  return (
    <MeasuredTable
      rows={[table.header.map((each) => cell(each, true)), ...table.rows.map((row) => row.map((each) => cell(each, false)))]}
      cellStyle={(row, column) => ({
        borderColor: t.border,
        borderRightWidth: 1,
        borderBottomWidth: 1,
        ...(row === 0 && { borderTopWidth: 1 }),
        ...(column === 0 && { borderLeftWidth: 1 }),
        paddingHorizontal: 8,
        paddingVertical: 4,
      })}
    />
  );
}

/* ---------------------------------------------------------------- inline */

function inline(tokens: Token[], context: Context): ReactNode[] {
  return tokens.map((token, index) => inlineToken(token as Tokens.Generic, context, index));
}

function inlineToken(token: Tokens.Generic, context: Context, key: number): ReactNode {
  const { t } = context;
  switch (token.type) {
    case "text":
      return token.tokens ? <Text key={key}>{inline(token.tokens, context)}</Text> : decode(token.text ?? "");
    case "escape":
      return token.text ?? "";
    case "strong":
      return (
        <Text key={key} style={{ fontWeight: "700" }}>
          {inline(token.tokens ?? [], context)}
        </Text>
      );
    case "em":
      return (
        <Text key={key} style={{ fontStyle: "italic" }}>
          {inline(token.tokens ?? [], context)}
        </Text>
      );
    case "del":
      return (
        <Text key={key} style={{ textDecorationLine: "line-through" }}>
          {inline(token.tokens ?? [], context)}
        </Text>
      );
    case "codespan":
      // Inline code: a chip in the fill.
      return (
        <Text key={key} style={{ fontFamily: MONO, fontSize: (context.base.fontSize ?? 14) * 0.9, backgroundColor: t.fill, borderRadius: 4 }}>
          {` ${decode(token.text ?? "")} `}
        </Text>
      );
    case "link":
    case "image": {
      const href = (token as Tokens.Link).href;
      const label = token.type === "image" ? token.text || href : inline(token.tokens ?? [], context);
      return (
        <Text
          key={key}
          accessibilityRole="link"
          onPress={() => void Linking.openURL(href).catch(() => {})}
          style={{ color: t.text, textDecorationLine: "underline", textDecorationColor: t.muted }}
        >
          {label}
        </Text>
      );
    }
    case "br":
      return "\n";
    case "html":
      // Raw HTML, as text.
      return token.text ?? token.raw;
    default:
      return token.raw ?? "";
  }
}

/* ---------------------------------------------------------------- motion */

// A block arriving while the text streams fades in (200 ms ease-out); one drawn already stays.
function FadeIn({ animate, children }: { animate: boolean; children: ReactNode }) {
  const opacity = useState(() => new Animated.Value(animate ? 0 : 1))[0];
  useEffect(() => {
    if (!animate) return;
    Animated.timing(opacity, { toValue: 1, duration: 200, easing: Easing.out(Easing.quad), useNativeDriver: true }).start();
    // Only as it mounts.
  }, []);
  return <Animated.View style={{ opacity }}>{children}</Animated.View>;
}
