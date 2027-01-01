/** Die Zeilen über und unter der Bühne. Die obere ist immer gleich hoch, damit keine Meldung die Bühne verschiebt. */
import type { ReactNode, Ref } from "react";
import type { CanvasSize } from "../../shared/types";
import { EditorIcon } from "../editor/EditorIcon";
import type { EditorMedia } from "../editor/preview";
import { SceneBackgroundControl } from "../editor/SceneBackground";
import { CloseButton, closeDetailsOnEscape } from "../shell/close-details";
import { Icon } from "../shell/icons";
import type { SideColumn } from "./scene-columns";
import type { SceneConnection } from "./scene-connection";
import { takenOutElements } from "./scene-draft";
import { nowhereCountText, takenOutText } from "./scene-texts";
import { SceneState } from "./SceneState";
import type { SceneColumns } from "./use-scene-columns";
import type { SceneConfig } from "./use-scene-config";
import type { SceneEdits } from "./use-scene-draft";

const columnNames: Record<SideColumn, string> = { list: "Liste", settings: "Einstellungen" };

export function ColumnToggle({ column, columns, controls, ref }: {
  column: SideColumn; columns: SceneColumns; controls: string; ref: Ref<HTMLButtonElement>;
}) {
  const label = `${columnNames[column]} ein- und ausklappen`;
  return <button ref={ref} type="button" className="scene-column-toggle" data-scene-toggle={column} aria-label={label} title={label}
    aria-expanded={columns.open[column]} aria-controls={controls} onClick={(event) => {
      // Safari gibt Knöpfen beim Klick keinen Fokus.
      event.currentTarget.focus();
      columns.toggle(column);
    }}><Icon name={column === "list" ? "panelLeft" : "panelRight"} /></button>;
}

/** Was gerade nicht gilt oder gesperrt ist, mit dem Weg heraus; sonst Größe und Verbindung. */
export function SceneStatus({ edits, size, nowhere, connection, playing }: {
  edits: SceneEdits; size: CanvasSize;
  /** So viele Alerts verlieren mit dem Entwurf ihren letzten eingeschalteten Platz. */
  nowhere: number;
  connection?: SceneConnection;
  /** Was gerade im Bild spielt. Es geht allem vor, was nicht gesperrt ist; angesagt wird es an anderer Stelle. */
  playing?: string;
}) {
  const { message, obsSize, remedy } = edits;
  const takenOut = edits.isPeeking ? [] : takenOutElements(edits.draft, edits.saved);
  const isPlaying = playing !== undefined && !message;
  const note = isPlaying ? undefined : message ?? (takenOut.length > 0 ? `${takenOutText(takenOut)} Deine Änderung ist nicht gespeichert.`
    : edits.isPeeking ? "Das ist der gespeicherte Stand."
    : edits.isDirty ? "Noch nicht gespeichert: Im Stream gilt der alte Stand." : undefined);
  const warning = !message && !isPlaying && !edits.isPeeking && nowhere > 0 ? nowhereCountText(nowhere) : undefined;
  const obsNote = !message && !isPlaying && obsSize ? `Danach in OBS die Quelle auf ${String(obsSize.w)} × ${String(obsSize.h)} stellen.` : undefined;
  return <div className="scene-status" data-scene-status>
    {isPlaying && <p className="scene-status-playing" data-scene-playing title={playing}><EditorIcon name="play" /><span>{playing}</span></p>}
    {!isPlaying && !note && !obsNote && <p className="scene-status-size"><b>{size.w} × {size.h}</b>{connection && <>
      <span aria-hidden="true">·</span><SceneState connection={connection} /></>}</p>}
    <div className="scene-placement-status" role="status" aria-live="polite" data-scene-placement-ready={String(edits.ready && !edits.isLocked)}>
      {(note ?? obsNote) && <p title={[note, warning, obsNote].filter(Boolean).join(" ")}>{note}
        {warning && <>{" "}<span className="scene-nowhere"><Icon name="warning" size={16} />{warning}</span></>}{note && obsNote && " "}
        {obsNote && <span data-scene-obs-note>{obsNote}</span>}</p>}
      {!isPlaying && !note && !obsNote && <span className="sr-only">Alle Szenenplatzierungen geladen.</span>}
      {remedy && <button type="button" className="btn-small" disabled={remedy.isRunning} onClick={remedy.run}>{remedy.label}</button>}
    </div>
  </div>;
}

/** Was nur die Ansicht im Editor ändert: Hintergrund und „Nur Gewähltes“, dazu die Hilfe. */
export function SceneTools({ config, media, isMain, isBusy, isSolo, hasSelection, onSolo, children }: {
  config: SceneConfig;
  media: readonly EditorMedia[];
  isMain: boolean;
  isBusy: boolean;
  isSolo: boolean;
  hasSelection: boolean;
  onSolo: (isSolo: boolean) => void;
  /** In einer Spalte der Weg zu den Einstellungen des Gewählten. */
  children?: ReactNode;
}) {
  return <div className="scene-tools" data-scene-tools>
    <SceneBackgroundControl value={config.background ?? { kind: "checker" }} media={media}
      label={isMain ? undefined : "Hintergrund (alle Szenen)"}
      disabled={isBusy || config.backgroundPending} onChange={(value) => { void config.changeBackground(value); }} />
    {/* Gesperrt bleibt der Knopf fokussierbar: Escape hebt die Auswahl auf, während er den Fokus hat. */}
    <button type="button" className="scene-solo" data-scene-solo aria-pressed={isSolo} aria-disabled={!hasSelection || undefined}
      title={hasSelection ? "Im Editor nur das Gewählte zeigen" : "Erst etwas wählen"}
      onClick={() => { if (hasSelection) onSolo(!isSolo); }}>Nur Gewähltes</button>
    {children}
    <span className="scene-hints">Umschalt wählt mehrere · Alt ohne Einrasten · Pfeile verschieben</span>
    <details className="scene-help" data-scene-help onKeyDown={closeDetailsOnEscape}>
      <summary className="float-trigger" aria-label="Hilfe zur Szenenplatzierung">?</summary>
      <div className="scene-help-popover float">
        <CloseButton />
        <h3 className="float-title">Platzieren</h3>
        <p>Änderungen gelten erst nach „Speichern“. Nur der Hintergrund gilt sofort, in allen Szenen und nur hier im Editor.</p>
        <p>Ziehen platziert ein Element. An den Ecken kannst du es skalieren.</p>
        <p>Doppelklick öffnet den Alert-Editor oder die Einstellungen eines Widgets. Rechts führt ein Link dorthin.</p>
        <p>In der Liste wählen Pfeil auf und ab, die Leertaste schaltet das Auge, Entf entfernt.</p>
        <p>Ausgeschaltetes fehlt im Bild. Zeig auf seine Zeile oder wähle sie, dann steht sein Umriss da und lässt sich ziehen.</p>
        <p>Umschalt-Klick nimmt Alerts dazu oder heraus.</p>
        <p>Escape oder ein Klick auf die leere Bühne hebt die Auswahl auf.</p>
        <p>Alt+Klick wechselt den Fokus zwischen überlappenden Zielen.</p>
        <p>Alt beim Ziehen deaktiviert das Einrasten.</p>
      </div>
    </details>
  </div>;
}
