/** A #rrggbb colour at `alpha` (Tailwind's `bg-accent/20`). Other colours as they are. */
export function withAlpha(colour: string, alpha: number): string {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(colour);
  if (!match) return colour;
  return `rgba(${match.slice(1).map((part) => parseInt(part, 16)).join(", ")}, ${alpha})`;
}
