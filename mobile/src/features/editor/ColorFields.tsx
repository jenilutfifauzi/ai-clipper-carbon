// Ported from frontend/src/pages/job/advanced/ColorFields.tsx (keep in step with the web): the Color
// section (ColorFields), its dials (AdjustDials) and its Look picker. The Advanced Edit's wiring of them
// to its Pick (colorChanges, AdjustPanel) comes with the Advanced Edit's port.
import { RotateCcw, X } from "lucide-react-native";
import { useRef, type ReactNode } from "react";
import { View } from "react-native";

import type { Adjust, Grade, Look } from "@/shared/api";
import { shelvesOf, useLooks } from "@/shared/looks";
import { gradeOf, isNeutral, NEUTRAL_ADJUST } from "@/shared/pages/job/editor/grading";
import { Button, T } from "@/ui/components";
import { SelectField, Slider } from "@/ui/fields";
import { useTokens } from "@/ui/theme";
import { Group, Mixed } from "./StyleFields";

type Dial = keyof Adjust;

interface DialSpec {
  dial: Dial;
  label: string;
  min: number;
  max: number;
  step: number;
  format: (value: number) => string;
}

const signed = (value: number) => `${value > 0 ? "+" : ""}${Math.round(value)}`;
const percent = (dial: Dial, label: string, min = -100): DialSpec => ({ dial, label, min, max: 100, step: 1, format: signed });

// The Adjust dials in Concat's groups and ranges (backend/app/candidates.py's Adjust).
const GROUPS: { title: string; dials: DialSpec[] }[] = [
  {
    title: "Color",
    dials: [
      { dial: "temperature", label: "Temperature", min: 2000, max: 11000, step: 50, format: (value) => `${Math.round(value)} K` },
      percent("tint", "Tint"),
      percent("saturation", "Saturation"),
    ],
  },
  {
    title: "Lightness",
    dials: [
      { dial: "exposure", label: "Exposure", min: -3, max: 3, step: 0.05, format: (value) => `${value > 0 ? "+" : ""}${value.toFixed(2)} EV` },
      percent("brightness", "Brightness"),
      percent("contrast", "Contrast"),
      percent("highlights", "Highlights"),
      percent("shadows", "Shadows"),
      percent("whites", "Whites"),
      percent("blacks", "Blacks"),
    ],
  },
  { title: "Detail", dials: [percent("sharpen", "Sharpen", 0), percent("fade", "Fade", 0), percent("vignette", "Vignette", 0)] },
];

// The value of the Look picker's "no Look".
const NO_LOOK = "";

/**
 * The Color section (ADR 0013): the Grades of the picked Segments and Overlays, `grades`, by their Look
 * and its intensity, then their Adjust dials in groups (Color, Lightness, Effects), each shown as the
 * first one's, a field the Grades differ in marked Mixed. Picking a Look, or moving its intensity,
 * sets it on every one (`onLook`); Remove takes the Look away and keeps the dials. Moving a dial sets
 * it on every one (`onDial`, a change of its group); a double tap puts it back at neutral, and Reset
 * makes every dial neutral and takes the Look away (`onReset`). `looks` is the catalogue's by default.
 */
export function ColorFields({
  grades,
  onDial,
  onReset,
  onLook,
  looks: given,
}: {
  grades: (Grade | null | undefined)[];
  onDial: (change: Partial<Adjust>, group: string) => void;
  onReset: () => void;
  onLook: (change: { look?: string | null; intensity?: number }, group?: string) => void;
  looks?: Look[] | null;
}) {
  const t = useTokens();
  const listed = useLooks();
  const looks = given ?? listed ?? [];
  const whole = grades.map(gradeOf);
  const adjusts = whole.map((grade) => grade.adjust);
  const [firstGrade] = whole;
  const look = firstGrade?.look ?? null;
  return (
    <View style={{ gap: 12 }}>
      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
        <T weight="600" role="header">
          Color
        </T>
        <Button size="sm" variant="ghost" onPress={onReset} disabled={grades.every(isNeutral)} accessibilityLabel="Reset: every dial back at neutral">
          <RotateCcw size={15} color={t.muted} />
          <T size="sm" weight="500" tone="muted">
            Reset
          </T>
        </Button>
      </View>
      <LookPicker looks={looks} value={look} mixed={whole.some((grade) => grade.look !== look)} onChange={(picked) => onLook({ look: picked })} />
      {look !== null ? (
        <>
          <Slider
            label="Intensity"
            value={firstGrade.intensity}
            min={0}
            max={100}
            step={1}
            format={(value) => `${Math.round(value)}%`}
            marker={whole.some((grade) => grade.intensity !== firstGrade.intensity) ? <Mixed /> : undefined}
            onChange={(intensity) => onLook({ intensity }, "grade:intensity")}
          />
          <Button
            size="sm"
            variant="ghost"
            style={{ alignSelf: "flex-start" }}
            onPress={() => onLook({ look: null })}
            accessibilityLabel="Remove Look, keeping the dials"
          >
            <X size={15} color={t.muted} />
            <T size="sm" weight="500" tone="muted">
              Remove Look
            </T>
          </Button>
        </>
      ) : null}
      <AdjustDials adjusts={adjusts} onDial={onDial} />
    </View>
  );
}

// `children`, which a double tap (two quick taps in place) resets: the web's double-click on a dial.
function DoubleTap({ onDoubleTap, children }: { onDoubleTap: () => void; children: ReactNode }) {
  const last = useRef({ time: 0, x: 0, y: 0 });
  const start = useRef({ time: 0, x: 0, y: 0 });
  return (
    <View
      onTouchStart={(event) => {
        start.current = { time: Date.now(), x: event.nativeEvent.pageX, y: event.nativeEvent.pageY };
      }}
      onTouchEnd={(event) => {
        const { pageX, pageY } = event.nativeEvent;
        const now = Date.now();
        const tap = now - start.current.time < 250 && Math.abs(pageX - start.current.x) < 10 && Math.abs(pageY - start.current.y) < 10;
        if (!tap) return;
        if (now - last.current.time < 300 && Math.abs(pageX - last.current.x) < 24 && Math.abs(pageY - last.current.y) < 24) {
          last.current.time = 0;
          onDoubleTap();
        } else last.current = { time: now, x: pageX, y: pageY };
      }}
    >
      {children}
    </View>
  );
}

/**
 * The Adjust dials of `adjusts` in their groups (Color, Lightness, Effects), each shown as the first
 * one's, a dial they differ in marked Mixed. Moving a dial sets it (`onDial`, a change of its group);
 * a double tap puts it back at neutral, and so does its reset button where `resettable`, off while
 * every one is at neutral.
 */
export function AdjustDials({
  adjusts,
  onDial,
  resettable = false,
}: {
  adjusts: Adjust[];
  onDial: (change: Partial<Adjust>, group: string) => void;
  resettable?: boolean;
}) {
  const t = useTokens();
  const [first = NEUTRAL_ADJUST] = adjusts;
  return GROUPS.map(({ title, dials }) => (
    <Group key={title} title={title}>
      {dials.map(({ dial, label, min, max, step, format }) => {
        const reset = () => onDial({ [dial]: NEUTRAL_ADJUST[dial] }, `grade:${dial}:reset`);
        return (
          <DoubleTap key={dial} onDoubleTap={reset}>
            <Slider
              label={label}
              value={first[dial]}
              min={min}
              max={max}
              step={step}
              format={format}
              marker={adjusts.some((adjust) => adjust[dial] !== first[dial]) ? <Mixed /> : undefined}
              onChange={(value) => onDial({ [dial]: value }, `grade:${dial}`)}
              after={
                resettable ? (
                  <Button
                    size="icon"
                    variant="ghost"
                    onPress={reset}
                    disabled={adjusts.every((adjust) => adjust[dial] === NEUTRAL_ADJUST[dial])}
                    accessibilityLabel={`Reset ${label}`}
                  >
                    <RotateCcw size={16} color={t.muted} />
                  </Button>
                ) : undefined
              }
            />
          </DoubleTap>
        );
      })}
    </Group>
  ));
}

// The Look picker: None, then the Looks by category. A Look not in the catalogue (yet) is listed by its id.
function LookPicker({ looks, value, mixed, onChange }: { looks: Look[]; value: string | null; mixed: boolean; onChange: (look: string | null) => void }) {
  const known = value === null || looks.some((look) => look.id === value);
  const options = [{ value: NO_LOOK, label: "None" }, ...(known ? [] : [{ value: value!, label: value! }])];
  const groups = shelvesOf(looks).map(({ category, looks: shelf }) => ({ group: category, options: shelf.map((look) => ({ value: look.id, label: look.name })) }));
  return (
    <SelectField
      label="Look"
      value={value ?? NO_LOOK}
      options={options}
      groups={groups}
      marker={mixed ? <Mixed /> : undefined}
      onChange={(picked) => onChange(picked === NO_LOOK ? null : picked)}
    />
  );
}
