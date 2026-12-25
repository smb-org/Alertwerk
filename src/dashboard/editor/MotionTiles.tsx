import { useId } from "react";

const MOTIONS = [["none", "Keine"], ["fade", "Einblenden"], ["slide", "Hochgleiten"], ["scale", "Aufploppen"]] as const;

/** Entrance or exit as tiles; each one plays its movement on hover and focus. */
export function MotionTiles({ path, label, value, onChange }: {
  path: "enter" | "exit";
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const name = useId();
  return <div className="motion-tiles" role="radiogroup" aria-label={label} data-motion={path}>
    {MOTIONS.map(([option, text]) => <label className="motion-tile" key={option}>
      <input type="radio" name={name} value={option} checked={value === option} onChange={() => onChange(option)} />
      <i aria-hidden="true" data-preview={option} />
      <span>{text}</span>
    </label>)}
  </div>;
}
