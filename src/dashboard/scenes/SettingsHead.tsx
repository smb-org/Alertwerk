import type { ReactNode } from "react";

/** Kopf der rechten Spalte: Zeichen, Name, darunter was es ist. Ohne Auswahl die Szene, sonst das Gewählte. */
export function SettingsHead({ icon, name, detail }: { icon: ReactNode; name: string; detail: string }) {
  return <div className="scene-settings-head">
    {icon}
    <div><h2 title={name} tabIndex={-1} data-settings-heading>{name}</h2><p>{detail}</p></div>
  </div>;
}
