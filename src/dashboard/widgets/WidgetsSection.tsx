import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { OverlayInfo } from "../../shared/overlays";
import { widgetKindInfo, type WidgetKind, type WidgetView } from "../../shared/widgets";
import { toastDeleted } from "../changes/restore";
import { clearConflictToast } from "../data/writes";
import { useScenes } from "../scenes/scene-data";
import { revealStacked } from "../sections/stacked";
import { closeDetailsOnEscape } from "../shell/close-details";
import { discardDraft } from "../shell/drafts";
import { useJump, type Jump } from "../shell/jump";
import { confirmLive } from "../shell/live-ask";
import { toast } from "../shell/toast";
import { HotWordsForm } from "./HotWordsForm";
import { TextImageForm } from "./TextImageForm";
import { WebPageForm } from "./WebPageForm";
import { useWidgets, useWidgetWrites } from "./widget-data";
import { noInput, type WidgetFormProps } from "./widget-draft";
import { setWidgetHolds, useWidgetHolds } from "./widget-holds";
import { widgetScenes } from "./widget-scenes";
import { heldInSceneText, kindFullText, widgetErrorText, widgetGoneText } from "./widget-texts";
import { WidgetSwitch } from "./WidgetSwitch";
import "../styles/widgets.css";

const noWidgets: WidgetView[] = [];
/** Als `Record`, damit eine neue Art hier nicht vergessen wird. */
const kinds = Object.keys({ hot_words: true, text_image: true, web_page: true } satisfies Record<WidgetKind, true>)
  .map((kind) => widgetKindInfo(kind)!).filter(({ available }) => available);

export function WidgetsSection({ channelId, active, jump, onPlaceInScene = () => undefined }: {
  channelId: string;
  active: boolean;
  jump?: Jump;
  /** Öffnet eine Szene mit diesem Widget; mit `add`, seiner `record_id`, kommt es dort in den Entwurf. */
  onPlaceInScene?: (id: number, scene?: string, add?: string) => void;
}) {
  const query = useWidgets(channelId, { enabled: active, poll: true });
  const { createWidget, deleteWidget } = useWidgetWrites(channelId);
  const [addError, setAddError] = useState("");
  // Eine Art, die diese Fassung nicht kennt, hat hier kein Formular.
  const widgets = useMemo(() => (query.data ?? noWidgets).filter(({ kind }) => widgetKindInfo(kind) !== null), [query.data]);
  /** Das gewählte Widget, wie zuletzt geladen. */
  const [selected, setSelected] = useState<WidgetView | null>(null);
  const [{ isDirty, isSaving }, setInput] = useState(noInput);
  const editorRef = useRef<HTMLElement>(null);
  const widget = widgets.find(({ id, kind }) => id === selected?.id && kind === selected.kind);
  // Verschwindet das gewählte, folgt das erste. Eine Eingabe hält es fest, bis sie verworfen ist.
  const current = widget ?? (isDirty ? selected : widgets[0] ?? null);
  if (current !== selected) setSelected(current);
  if (current && addError) setAddError("");
  // Nur für die Namen: Ohne sie bleibt alles bedienbar.
  const scenes = useScenes(channelId, { enabled: active && widgets.length > 0 }).data;
  const places = widget && widgetScenes(widget, scenes);
  const isNowhere = places?.isNowhere === true && widget?.live === null;
  // Erst, wenn die Liste jede Szene des Widgets kennt: Sonst stünde eine davon unter „Hinzufügen zu“.
  const others = widget && places?.isMulti && (places.named.length > 0 || widget.places.length === 0)
    ? (scenes ?? []).filter(({ key }) => !widget.places.some(({ overlay }) => overlay === key)) : [];
  /** Mit einer Szene steht der Sprung im Kopf, ab zwei in der Zeile darunter. */
  const hasHeadJump = places?.isMulti === false && !isNowhere;
  // Dieselbe Auskunft, die auch das Wechseln sperrt: geändert, getippt und nicht hinzugefügt, oder gerade am Speichern.
  const heldHere = current && (isDirty || isSaving) ? current.record_id : null;
  useLayoutEffect(() => setWidgetHolds({ form: heldHere }), [heldHere]);
  useLayoutEffect(() => () => setWidgetHolds({ form: null }), []);
  const { scene: holdingScene } = useWidgetHolds();
  const heldInScene = widget && holdingScene?.widgets.includes(widget.record_id) ? holdingScene.key : null;
  const currentKey = current && `${current.kind}:${String(current.id)}`;
  useEffect(() => () => clearConflictToast("widgets"), [currentKey]);
  // Beim Anlegen und Löschen wird der Entwurf am Ende verworfen: Solange nimmt die Seite keine Eingabe an.
  const isReplacing = createWidget.isPending || deleteWidget.isPending;
  // Beim Speichern geht nur das Wechseln nicht: Lehnt der Server ab, wäre die Eingabe weg.
  const isBusy = isReplacing || isSaving;
  // Jede weitere Abfrage steht ohne Daten wieder auf „lädt“, die Meldung soll dabei stehen bleiben.
  const hasFailed = !query.data && (query.isError || query.errorUpdateCount > 0);

  const mayLeave = (question: string): boolean =>
    !isDirty || window.confirm(`„${current?.name ?? ""}“ hat ungespeicherte Änderungen. ${question}`);

  function select(next: WidgetView): void {
    if (next.id === current?.id && next.kind === current.kind) return;
    if (!mayLeave("Trotzdem das Widget wechseln?")) return;
    setSelected(next);
    revealStacked(() => editorRef.current);
  }

  useJump(jump, active, (target) => {
    if (target.kind !== "widget") return true;
    if (isBusy) return false;
    const wanted = widgets.find(({ id }) => id === target.widgetId);
    if (!wanted) return query.isError || (query.data !== undefined && !query.isFetching);
    select(wanted);
    return true;
  });

  async function add(kind: string): Promise<void> {
    setAddError("");
    if (!mayLeave("Trotzdem ein neues Widget anlegen?")) return;
    try {
      const created = await createWidget.run({ kind });
      if (!created) return;
      discardDraft("widgets");
      setSelected(created);
      toast("Widget angelegt.");
      window.requestAnimationFrame(() => editorRef.current?.querySelector<HTMLElement>("[data-widget-name]")?.focus({ preventScroll: true }));
      revealStacked(() => editorRef.current);
    } catch (error) { setAddError(widgetErrorText(error, kind)); }
  }

  async function remove({ id, record_id, revision, name }: WidgetView): Promise<void> {
    const ok = confirmLive("delete", `Widget „${name}“ löschen?`);
    if (ok !== true && !(await ok)) return;
    try {
      const deleted = await deleteWidget.run({ id, expected_revision: revision, expected_record_id: record_id }, true);
      if (deleted === undefined) return;
      discardDraft("widgets");
      toastDeleted(channelId, "Widget gelöscht.", { kind: "widget", key: record_id });
    } catch { /* Der Schreibweg meldet den Konflikt oder Fehler. */ }
  }

  const addMenu = <AddWidget widgets={widgets} isPending={isBusy} onAdd={(kind) => { void add(kind); }} />;

  return <div className="mt-page">
    <div className="wg-head">
      <h1 className="panel-title" data-panel-heading="widgets">Widgets</h1>
      {current && addMenu}
    </div>
    {current ? <div className="wg-layout" data-list={widgets.length > 1 || undefined} inert={isReplacing}>
      {/* Ein Widget allein braucht keine Liste. */}
      {widgets.length > 1 && <ul className="mt-names wg-names" aria-label="Alle Widgets" inert={isBusy}>
        {widgets.map((item) => <li key={item.id}><button type="button" aria-pressed={item === widget} onClick={() => select(item)}>
          <span title={item.name}>{item.name}</span><small>{item.live ? "Eingeblendet" : "Ausgeblendet"}</small></button></li>)}
      </ul>}
      <article key={currentKey} ref={editorRef} className="wg-widget">
        <div className="mt-title">
          <h2>{current.name}</h2>
          {widget && <>
            {hasHeadJump && <button type="button" className="mt-link mt-push"
              onClick={() => onPlaceInScene(widget.id)}>In der Szene platzieren</button>}
            <button type="button" className={hasHeadJump ? "mt-link mt-danger" : "mt-link mt-danger mt-push"} disabled={deleteWidget.isPending}
              onClick={() => { void remove(widget); }}>Widget löschen</button>
          </>}
        </div>
        {widget && places?.isMulti && (places.named.length > 0
          ? <SceneChoice label="Platzieren in" scenes={places.named} name={(scene) => `In ${scene} platzieren`}
            onPick={(key) => onPlaceInScene(widget.id, key)} />
          : !isNowhere && <div className="wg-scenes"><button type="button" onClick={() => onPlaceInScene(widget.id)}>In einer Szene platzieren</button></div>)}
        {widget && others.length > 0 && <SceneChoice label="Hinzufügen zu" isAdd scenes={others} name={(scene) => `Zu ${scene} hinzufügen`}
          onPick={(key) => onPlaceInScene(widget.id, key, widget.record_id)} />}
        {widget
          ? <WidgetSwitch channelId={channelId} widget={widget} scenes={scenes}
            onPlace={others.length > 0 ? undefined : () => onPlaceInScene(widget.id)} />
          : <p className="wg-switch" role="status">{widgetGoneText}</p>}
        {widget && heldInScene !== null && <div className="wg-scenes">
          <p role="status">{heldInSceneText(scenes?.find(({ key }) => key === heldInScene)?.name)}</p>
          <button type="button" onClick={() => onPlaceInScene(widget.id, heldInScene)}>Zur Szene</button>
        </div>}
        <div inert={heldInScene !== null}>
          <WidgetForm kind={current.kind} channelId={channelId} widget={widget} onInput={setInput} />
        </div>
      </article>
    </div> : hasFailed ? <section className="mt-state" role="alert">
      <h2>Widgets konnten nicht geladen werden.</h2>
      <button type="button" className="btn-small" onClick={() => { void query.refetch(); }}>Neu laden</button>
    </section> : !query.data ? <section className="mt-state" aria-busy="true">
      <h2 className="sr-only">Widgets werden geladen</h2>
      <span className="mt-skeleton" aria-hidden="true" />
      <span className="mt-skeleton" aria-hidden="true" />
    </section> : <section className="mt-state">
      <p>Noch kein Widget.</p>
      {addMenu}
      <p className="mt-feedback" data-kind={addError ? "error" : "ok"} aria-live="polite">{addError}</p>
    </section>}
  </div>;
}

/** Eine Zeile Szenen unter dem Namen des Widgets: Sprünge oder, mit `isAdd`, Knöpfe zum Hinzufügen. */
function SceneChoice({ label, scenes, name, isAdd, onPick }: {
  label: string; scenes: ReadonlyArray<Pick<OverlayInfo, "key" | "name">>; name: (scene: string) => string; isAdd?: boolean;
  onPick: (key: string) => void;
}) {
  const id = useId();
  return <div className="wg-scenes" data-add={isAdd || undefined}>
    <span id={id} className="wg-label">{label}</span>
    <ul aria-labelledby={id}>
      {scenes.map((scene) => <li key={scene.key}><button type="button" title={scene.name} aria-label={name(scene.name)}
        onClick={() => onPick(scene.key)}>{scene.name}</button></li>)}
    </ul>
  </div>;
}

function WidgetForm({ kind, ...props }: WidgetFormProps & { kind: string }) {
  return kind === "hot_words" ? <HotWordsForm {...props} /> : kind === "text_image" ? <TextImageForm {...props} />
    : kind === "web_page" ? <WebPageForm {...props} /> : null;
}

/** Die Arten, die es gibt. Eine, von der schon so viele da sind, wie gehen, bleibt mit Grund gesperrt. */
function AddWidget({ widgets, isPending, onAdd }: { widgets: WidgetView[]; isPending: boolean; onAdd: (kind: string) => void }) {
  return <details className="wg-add" onKeyDown={closeDetailsOnEscape} onBlur={(event) => {
    if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
  }}>
    <summary className="float-trigger">Widget hinzufügen</summary>
    {/* Safari fokussiert Knöpfe beim Klick nicht: ohne preventDefault schließt das Menü, bevor der Klick ankommt. */}
    <div className="float float-menu" onMouseDown={(event) => event.preventDefault()}>
      {kinds.map((info) => {
        const isFull = widgets.filter(({ kind }) => kind === info.kind).length >= info.max;
        return <button type="button" key={info.kind} disabled={isFull || isPending} onClick={(event) => {
          event.currentTarget.closest("details")!.open = false;
          onAdd(info.kind);
        }}>{info.label}{isFull && <small>{kindFullText(info)}</small>}</button>;
      })}
    </div>
  </details>;
}
