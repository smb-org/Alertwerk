import type { SelectHTMLAttributes } from "react";

type ControlSelectProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, "onChange"> & {
  onChange: (value: string) => void;
};

export function ControlSelect({ children, onChange, ...props }: ControlSelectProps) {
  return <span className="satz-select">
    <select {...props} onChange={(event) => onChange(event.currentTarget.value)}>{children}</select>
    <span className="satz-chevron" aria-hidden="true" />
  </span>;
}
