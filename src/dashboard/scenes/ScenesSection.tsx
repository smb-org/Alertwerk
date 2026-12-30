import { useEffect, useRef, useState, type ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { OVERLAY_LIMIT, type OverlayInfo } from "../../shared/overlays";
import { sceneMessages } from "../sections/channel-errors";
import { useConnectionStatus, type ConnectionStatus } from "../sections/connection-data";
import { followView } from "../shell/Rail";
import { hashOf } from "../shell/views";
import "../styles/scene.css";
import "../styles/scenes.css";
import { ObsHint } from "./ObsHint";
import { useSceneWrites } from "./scene-data";
import { SceneForm } from "./SceneForm";
import { MAIN_SCENE } from "./scene-places";
import { sceneErrorText } from "./scene-texts";
import { SceneEditor, type SceneEditorProps } from "./SceneEditor";
import type { ShownScene } from "./use-shown-scene";

interface ScenesSectionProps extends Omit<SceneEditorProps, "sceneKey" | "sceneSize" | "title"> {
  channelId: string;
  scene: ShownScene;
  list: UseQueryResult<OverlayInfo[]>;
  /** Warum die Liste nicht geladen ist. */
  listError: string | null;
  onReloadList: () => void;
  onOpenScene: (key: string) => void;
  onOpenList: () => void;
  onOpenMain: () => void;
}

/** Der Ort „Szenen“: die Liste, die Szene aus der Adresse oder, warum sie nicht zu sehen ist. */
export function ScenesSection({ channelId, scene, list, listError, onReloadList, onOpenScene, onOpenList, onOpenMain,
  ...editor }: ScenesSectionProps) {
  const { active, mainSize } = editor;
  const panelRef = useRef<HTMLElement>(null);
  const wasList = useRef(false);
  const isList = scene.state === "list";

  // Mit der Liste verschwindet, was den Fokus hatte. Er geht auf die Überschrift der geöffneten Szene.
  useEffect(() => {
    if (wasList.current && !isList && active && document.activeElement === document.body) {
      panelRef.current?.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true });
    }
    wasList.current = isList;
  }, [active, isList]);

  return <section className="panel scene-route-panel" id="panel-scene" aria-label="Szenen" data-panel="scene" hidden={!active}
    ref={panelRef}>
    {isList ? <SceneOverview channelId={channelId} active={active} list={list} onOpenScene={onOpenScene} onOpenMain={onOpenMain} />
      : scene.state === "ready" ? <SceneEditor {...editor} sceneKey={scene.key} sceneSize={scene.size ?? mainSize}
        title={scene.key === MAIN_SCENE ? "Szenen" : scene.name ?? "Szene"} />
      : scene.state === "gone" ? <NoScene key="gone" focused={active} message={sceneMessages.overlay_not_found}>
        <a className="scene-missing-link" href={hashOf("scene")} onClick={(event) => followView(event, onOpenList)}>Zu den Szenen</a>
      </NoScene>
      : scene.state === "error" ? <NoScene key="error" message="Die Szene konnte nicht geladen werden." reason={listError}>
        <button type="button" className="btn-small" onClick={onReloadList}>Neu laden</button>
        <MainSceneLink onOpen={onOpenMain} />
      </NoScene>
      : <NoScene key="loading" message="Szene wird geladen …" />}
  </section>;
}

function MainSceneLink({ onOpen }: { onOpen: () => void }) {
  return <a className="scene-missing-link" href={hashOf("scene", MAIN_SCENE)}
    onClick={(event) => followView(event, onOpen)}>Erste Szene bearbeiten</a>;
}

/** Alle Szenen mit Größe, Inhalt und Zustand, die Hauptaktion daneben und darunter der Weg nach OBS. */
function SceneOverview({ channelId, active, list, onOpenScene, onOpenMain }: {
  channelId: string;
  active: boolean;
  list: UseQueryResult<OverlayInfo[]>;
  onOpenScene: (key: string) => void;
  onOpenMain: () => void;
}) {
  const { data: scenes, refetch } = list;
  const status = useConnectionStatus(channelId);
  // Ein gescheiterter Status sagt nichts über die Verbindung, auch nicht der letzte bekannte.
  const isStatusUnknown = status.isError || (status.isPending && status.errorUpdateCount > 0);
  const [isAdding, setIsAdding] = useState(false);
  if (isAdding && !active) setIsAdding(false);
  const isFull = (scenes?.length ?? 0) >= OVERLAY_LIMIT;
  // Jede weitere Abfrage steht ohne Daten wieder auf „lädt“, die Meldung soll dabei stehen bleiben.
  const hasFailed = !scenes && (list.isError || list.errorUpdateCount > 0);

  // Zählung und Adresse ändern sich auch anderswo, etwa im Editor oder in einem zweiten Tab.
  useEffect(() => {
    if (active) void refetch({ cancelRefetch: false });
  }, [active, refetch]);

  return <div className="mt-page sc-page">
    <div className="sc-head">
      <h1 className="panel-title" data-panel-heading="scene" tabIndex={-1}>Szenen</h1>
      {scenes && <button type="button" className="btn-primary" disabled={isFull}
        aria-describedby={isFull ? "scene-limit" : undefined} onClick={() => setIsAdding(true)}>Szene hinzufügen</button>}
      {isFull && <span id="scene-limit" className="mt-muted">Höchstens {OVERLAY_LIMIT} Szenen je Kanal.</span>}
    </div>
    {scenes ? <ul className="sc-list" aria-label="Alle Szenen">
      {scenes.map((item) => <SceneRow key={item.key} channelId={channelId} scene={item}
        connection={connectionOf(item, status.data, isStatusUnknown)} onOpen={onOpenScene} />)}
    </ul> : hasFailed ? <section className="mt-state" role="alert">
      <h2>Szenen konnten nicht geladen werden.</h2>
      {list.error && <p className="mt-muted">{sceneErrorText(list.error)}</p>}
      <div className="scene-missing-actions">
        <button type="button" className="btn-small" onClick={() => { void refetch(); }}>Neu laden</button>
        <MainSceneLink onOpen={onOpenMain} />
      </div>
    </section> : <div className="sc-loading" aria-busy="true">
      <h2 className="sr-only">Szenen werden geladen</h2>
      {[0, 1].map((index) => <div className="sc-row" key={index} aria-hidden="true"><span className="mt-skeleton" /></div>)}
    </div>}
    <ObsHint />
    {isAdding && active && scenes && <SceneForm channelId={channelId} scenes={scenes} onClose={() => setIsAdding(false)}
      onCreated={onOpenScene} />}
  </div>;
}

type Connection = "connected" | "closed" | "unknown";
const connectionTexts: Record<Connection, string> = { connected: "verbunden", closed: "nicht geöffnet", unknown: "unbekannt" };

/** Der Status ist frischer als die Liste; kennt er die Szene nicht, gilt ihre Zahl der Seiten. */
function connectionOf(scene: OverlayInfo, status: ConnectionStatus | undefined, isUnknown: boolean): Connection {
  if (isUnknown) return "unknown";
  const reported = status?.scenes?.find(({ key }) => key === scene.key);
  return (reported ? reported.connected : scene.connected > 0) ? "connected" : "closed";
}

const counted = (count: number, one: string, many: string): string => `${String(count)} ${count === 1 ? one : many}`;

function SceneRow({ channelId, scene, connection, onOpen }: {
  channelId: string;
  scene: OverlayInfo;
  connection: Connection;
  onOpen: (key: string) => void;
}) {
  const { copySceneUrl } = useSceneWrites(channelId);
  const [isCopying, setIsCopying] = useState(false);
  /** Die Adresse zum Markieren, wenn der Browser das Kopieren abgelehnt hat. */
  const [manual, setManual] = useState<string | null>(null);
  const { key, name, url } = scene;
  // Nach einer neuen Adresse gilt die gezeigte nicht mehr.
  if (manual && manual !== url) setManual(null);

  async function copy(): Promise<void> {
    setIsCopying(true);
    const result = await copySceneUrl(key);
    setIsCopying(false);
    setManual(result && !result.copied ? result.url : null);
  }

  return <li className="sc-row" data-scene-row={key}>
    <div className="sc-name"><a href={hashOf("scene", key)} title={name}
      onClick={(event) => followView(event, () => onOpen(key))}>{name}</a></div>
    <span className="sc-size-text">{scene.w} × {scene.h}</span>
    <span className="sc-content">{counted(scene.alerts, "Alert", "Alerts")} · {counted(scene.widgets, "Widget", "Widgets")}
      {scene.topfi && " · Topfi"}</span>
    <span className="sc-state" data-state={connection}><i aria-hidden="true" />{connectionTexts[connection]}</span>
    <div className="sc-actions">
      <button type="button" disabled={!url || isCopying} aria-label={`URL von ${name} kopieren`}
        aria-describedby={url ? undefined : `scene-url-${key}`} onClick={() => { void copy(); }}>URL kopieren</button>
      <a className="sc-edit" href={hashOf("scene", key)} aria-label={`${name} bearbeiten`}
        onClick={(event) => followView(event, () => onOpen(key))}>Bearbeiten</a>
    </div>
    {!url && <p className="sc-note" id={`scene-url-${key}`}>Keine Adresse: Der Server kann gerade keine ausstellen.</p>}
    {manual && <input className="sc-note sc-url" type="text" readOnly value={manual} aria-label={`URL von ${name}`}
      onFocus={(event) => event.currentTarget.select()} />}
  </li>;
}

/** Steht an der Stelle des Editors. Mit `focused` geht der Fokus auf die Überschrift, die den Text mit vorliest. */
function NoScene({ message, reason, focused = false, children }: {
  message: string; reason?: string | null; focused?: boolean; children?: ReactNode;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (focused) heading.current?.focus(); }, [focused]);
  return <div className="scene-missing">
    <h1 className="panel-title" data-panel-heading="scene" ref={heading} tabIndex={-1} aria-describedby="scene-missing-text">Szenen</h1>
    <p id="scene-missing-text" role={focused ? undefined : "status"}>{message}</p>
    {reason && <p className="muted">{reason}</p>}
    {children && <div className="scene-missing-actions">{children}</div>}
  </div>;
}
