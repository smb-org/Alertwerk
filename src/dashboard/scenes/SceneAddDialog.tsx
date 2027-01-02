/** Das Fenster „Hinzufügen“: was es schon gibt, in die Szene holen, oder ein Widget neu anlegen. Bestand und Suche rechnet `scene-add.ts`. */
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { registerBackStop } from "../shell/back-stop";
import { CloseButton } from "../shell/close-details";
import { markMore, useFollowViewport, useIsNarrow, useMarkMore, wrapTab } from "../shell/float-window";
import { Icon } from "../shell/icons";
import type { WidgetKind } from "../../shared/widgets";
import type { SceneRule } from "../../shared/overlays";
import { ignoreHeldEnter, onceClicked } from "./once-clicked";
import { addView, type AddEntry, type AddFilter, type AddKind, type AddStock, type CreateProblem, type NewKind } from "./scene-add";
import { NARROW_BELOW, placeAddWindow } from "./scene-add-place";
import type { SceneTarget } from "./scene-geometry";
import { ADD_FOOT_TEXT, addCountText, addNoneText, addTitle, moreHereText, CREATING_TEXT } from "./scene-texts";
import { SceneIcon } from "./SceneIcon";
import { SceneNewAlertForm, type NewAlertSubmit } from "./SceneNewAlertForm";
import type { SavedSceneRule } from "./scene-new-alert";

const filters: ReadonlyArray<readonly [AddFilter, string]> = [["all", "Alle"], ["widgets", "Widgets"], ["alerts", "Alerts"]];
const groups = [["topfi", "Topfi"], ["widgets", "Widgets"], ["alerts", "Alerts"]] as const;

/** Stellt das Fenster an den Knopf, auch wenn sich Fenster oder Bildschirmtastatur ändern. */
function usePlacement(dialog: { current: HTMLDialogElement | null }, anchor: () => HTMLElement | null): void {
  useFollowViewport(() => {
    const button = anchor();
    const node = dialog.current;
    if (!node || !button) return;
    const visible = window.visualViewport;
    const spot = placeAddWindow({ viewport: { width: window.innerWidth, height: visible?.height ?? window.innerHeight,
      offsetTop: visible?.offsetTop ?? 0 }, button: button.getBoundingClientRect(),
      column: (button.closest("[data-scene-list]") ?? button).getBoundingClientRect() });
    Object.assign(node.style, { left: `${String(spot.left)}px`, top: `${String(spot.top)}px`,
      width: `${String(spot.width)}px`, height: `${String(spot.height)}px` });
  });
}

/** Wonach es beim Öffnen sucht und wessen Eintrag dann den Fokus hat. */
export interface AddStart { query: string; target: SceneTarget }

export function SceneAddDialog({ sceneName, start, stock, pending, copyPending, problem, rules, pendingRules, anchor, onPick, onCopy, onCreate, onCreateAlert, onClose }: {
  sceneName: string;
  /** Nur nach einem Sprung zu etwas, das nicht in der Szene liegt. */
  start?: AddStart;
  stock: AddStock;
  /** Die Art, die gerade angelegt wird; solange ist das Fenster gesperrt. */
  pending: NewKind | null;
  /** Datensatz der Widget-Kopie, die gerade angelegt wird. */
  copyPending: string | null;
  /** Warum das letzte „Neu anlegen“ nichts geliefert hat. */
  problem: CreateProblem | null;
  rules?: readonly SavedSceneRule[];
  pendingRules: readonly SceneRule[];
  /** Der Knopf, an dem es hängt. */
  anchor: () => HTMLElement | null;
  onPick: (entry: AddEntry) => void;
  onCopy: (entry: AddEntry) => void;
  onCreate: (kind: WidgetKind) => void;
  onCreateAlert: (input: NewAlertSubmit) => void;
  /** Ohne Auswahl geschlossen. */
  onClose: () => void;
}) {
  const [query, setQuery] = useState(start?.query ?? "");
  const [filter, setFilter] = useState<AddFilter>("all");
  const [tab, setTab] = useState<"have" | "new">("have");
  const isNarrow = useIsNarrow(NARROW_BELOW);
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [titleId, haveId, newId] = [useId(), useId(), useId()];
  const [alertFormOpen, setAlertFormOpen] = useState(false);
  const alertItem = useRef<HTMLButtonElement>(null);
  const restoreAlertFocus = useRef(false);
  const isLocked = pending !== null || copyPending !== null;
  // Was vielleicht angelegt ist, soll links zu sehen sein.
  const [seenProblem, setSeenProblem] = useState(problem);
  if (problem !== seenProblem) {
    setSeenProblem(problem);
    if (problem?.isUnclear) { setQuery(""); setFilter("all"); }
  }
  const view = addView(stock, filter, query);
  const dismiss = (): void => { if (!isLocked) onClose(); };

  usePlacement(dialog, anchor);
  const wanted = useRef(start?.target);
  useEffect(() => {
    const node = dialog.current!;
    if (!node.open) node.showModal();
    const entry = wanted.current === undefined ? null
      : node.querySelector<HTMLElement>(`[data-add-target="${String(wanted.current)}"]`);
    (entry ?? search.current!).focus({ preventScroll: entry === null });
  }, []);
  const close = useRef(dismiss);
  useEffect(() => { close.current = dismiss; });
  useEffect(() => registerBackStop(() => close.current()), []);
  // Ein Abruf kann den Eintrag mit dem Fokus wegnehmen: Der Fokus bleibt im Fenster.
  useLayoutEffect(() => {
    if (!dialog.current!.contains(document.activeElement)) {
      const form = alertFormOpen ? dialog.current!.querySelector<HTMLElement>("[data-scene-new-alert]") : null;
      (form ?? search.current!).focus({ preventScroll: true });
    }
  }, [alertFormOpen, isLocked, problem, stock]);

  useMarkMore(dialog, ".scene-add-list");

  useLayoutEffect(() => {
    if (!alertFormOpen && restoreAlertFocus.current) {
      restoreAlertFocus.current = false;
      alertItem.current?.focus({ preventScroll: true });
    }
  }, [alertFormOpen]);

  const items = (): HTMLButtonElement[] => [...dialog.current!.querySelectorAll<HTMLButtonElement>("[data-item]")]
    .filter((item) => item.closest("[hidden]") === null);

  function handleKey(event: KeyboardEvent<HTMLDialogElement>): void {
    // Was hier getippt wird, erreicht die Szene dahinter nicht.
    event.stopPropagation();
    if (ignoreHeldEnter(event)) return;
    const at = event.target as HTMLElement;
    if (event.key === "Escape") {
      event.preventDefault();
      dismiss();
    } else if (event.key === "Tab") {
      wrapTab(event, dialog.current!);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      // Im Formular gehören die Pfeiltasten dem Feld, etwa der Auswahl des Auslösers.
      if (at.closest("[data-scene-new-alert]")) return;
      const found = items();
      const index = found.findIndex((item) => item === at);
      const next = event.key === "ArrowDown" ? found[index + 1] : index > 0 ? found[index - 1] : search.current;
      event.preventDefault();
      next?.focus();
    } else if (event.key === "Enter" && at === search.current && !event.nativeEvent.isComposing) {
      event.preventDefault();
      // Nur Vorhandenes: Neu angelegt ist sofort gespeichert, dafür muss der Eintrag gewählt sein.
      items().find((item) => item.closest(".scene-add-have") && item.getAttribute("aria-disabled") !== "true")?.click();
    }
  }

  return <dialog ref={dialog} className="float scene-add-window" data-scene-add-window aria-labelledby={titleId}
    onKeyDown={handleKey} onCancel={(event) => { event.preventDefault(); dismiss(); }}
    // Der Browser kann ein zweites Escape durchsetzen.
    onClose={() => { if (isLocked) dialog.current!.showModal(); else close.current(); }}
    // Nur der Hintergrund trifft den Dialog selbst: Sein Inhalt füllt ihn aus.
    onPointerDown={(event) => { if (event.target === event.currentTarget) dismiss(); }}>
    <div className="scene-add-body">
      <h2 id={titleId} className="float-title" title={addTitle(sceneName)}>{addTitle(sceneName)}</h2>
      <CloseButton onClose={dismiss} />
      <label className="scene-add-search"><Icon name="search" size={18} /><span className="sr-only">Widgets und Alerts suchen</span>
        <input ref={search} type="search" placeholder="Widgets und Alerts suchen" autoComplete="off" value={query} readOnly={isLocked}
          onChange={(event) => setQuery(event.currentTarget.value)} /></label>
      {isNarrow && <div className="seg scene-add-tabs" role="group" aria-label="Spalte wählen">
        <button type="button" aria-pressed={tab === "have"} onClick={() => setTab("have")}>Vorhandenes <small>{view.counts.all}</small></button>
        <button type="button" aria-pressed={tab === "new"} onClick={() => setTab("new")}>Neu anlegen <small>{view.kinds.length}</small></button>
      </div>}
      {problem && !problem.field && <p className="scene-add-problem" role="alert" data-add-problem>{problem.text}</p>}
      <div className="scene-add-columns" aria-busy={isLocked || undefined}>
        <section className="scene-add-have" aria-labelledby={haveId} hidden={isNarrow && tab !== "have"}>
          <h3 id={haveId}>Vorhandenes dazuholen</h3>
          <div className="seg scene-add-filter" role="group" aria-label="Filter">
            {filters.map(([id, label]) => <button key={id} type="button" aria-pressed={filter === id}
              aria-disabled={isLocked || undefined} onClick={() => { if (!isLocked) setFilter(id); }}>{label} <small>{view.counts[id]}</small></button>)}
          </div>
          <div className="scene-add-scroll more-below"><div className="scene-add-list" onScroll={(event) => markMore(event.currentTarget)}>
            {groups.map(([group, label]) => {
              const found = view.entries.filter((entry) => entry.group === group);
              return found.length > 0 && <div key={group} role="group" aria-label={label}>
                {filter === "all" && <p className="scene-add-group" aria-hidden="true">{label}</p>}
                {found.map((entry) => <Entry key={String(entry.target)} entry={entry} isLocked={isLocked} copyPending={copyPending}
                  onPick={onPick} onCopy={onCopy} />)}
              </div>;
            })}
            {view.entries.length === 0 ? <p className="scene-add-none">{addNoneText(filter, query)}</p>
              : filter === "all" && query.trim() === "" && stock.here > 0 &&
                <p className="scene-add-end">{moreHereText(stock.here, sceneName)}</p>}
          </div></div>
        </section>
        <section className="scene-add-new" aria-labelledby={newId} hidden={isNarrow && tab !== "new"}>
          {alertFormOpen
            ? <SceneNewAlertForm pending={pending === "alert"} locked={isLocked} problem={problem} rules={rules} pendingRules={pendingRules} onBack={() => {
              restoreAlertFocus.current = true;
              setAlertFormOpen(false);
            }} onCreate={onCreateAlert} />
            : <>
              <h3 id={newId}>Neu anlegen</h3>
              <div className="scene-add-scroll more-below"><div className="scene-add-list" onScroll={(event) => markMore(event.currentTarget)}>
                {view.kinds.length === 0 ? <p className="scene-add-none">Nichts gefunden.</p> : <>
                  {view.kinds.filter(({ kind }) => kind === "alert").map((entry) => <Kind key={entry.kind} entry={entry} pending={pending} isLocked={isLocked}
                    itemRef={alertItem} onPick={onPick} onCreate={(kind) => {
                      if (kind === "alert") setAlertFormOpen(true);
                      else onCreate(kind);
                    }} />)}
                  {view.kinds.some(({ kind }) => kind !== "alert") && <div role="group" aria-label="Widgets neu anlegen">
                    <p className="scene-add-group" aria-hidden="true">Widgets</p>
                    {view.kinds.filter(({ kind }) => kind !== "alert").map((entry) => <Kind key={entry.kind} entry={entry} pending={pending} isLocked={isLocked}
                      onPick={onPick} onCreate={(kind) => { if (kind !== "alert") onCreate(kind); }} />)}
                  </div>}
                </>}
              </div></div>
            </>}
        </section>
      </div>
      <p className="scene-add-foot">{ADD_FOOT_TEXT}</p>
      <p className="sr-only" aria-live="polite" data-add-count>{addCountText(view.entries.length, query.trim() === "" ? 0 : view.kinds.length)}</p>
    </div>
  </dialog>;
}

/** Gesperrt bleibt der Eintrag fokussierbar, damit sein Grund zu hören ist. */
function Entry({ entry, isLocked, copyPending, onPick, onCopy }: { entry: AddEntry; isLocked: boolean; copyPending: string | null;
  onPick: (entry: AddEntry) => void; onCopy: (entry: AddEntry) => void }) {
  const reasonId = useId();
  const detail = entry.blocked ?? entry.detail;
  const copyInProgress = copyPending !== null && entry.recordId === copyPending;
  return <div className="scene-add-row">
    <button type="button" className="scene-add-item" data-item data-add-target={entry.target}
      aria-disabled={isLocked || entry.blocked !== null || undefined} onClick={() => { if (!isLocked && entry.blocked === null) onPick(entry); }}>
      <SceneIcon icon={entry.icon} />
      <span><strong title={entry.name}>{entry.name}</strong><small title={detail}>{detail}</small></span>
    </button>
    {entry.canCopy && <button type="button" className="scene-add-copy"
      aria-label={copyInProgress ? "Kopie wird angelegt …" : `${entry.name} als Kopie hinzufügen`}
      aria-disabled={isLocked || entry.copyBlocked !== null || undefined}
      aria-describedby={entry.copyBlocked ? reasonId : undefined} title={entry.copyBlocked ?? undefined}
      {...onceClicked(() => { if (!isLocked && entry.copyBlocked === null) onCopy(entry); })}>
      {copyInProgress ? "Kopie wird angelegt …" : "Als Kopie"}
    </button>}
    {entry.canCopy && entry.copyBlocked && <span id={reasonId} className="sr-only">{entry.copyBlocked}</span>}
  </div>;
}

/** Eine Art unter „Neu anlegen“. Ein Doppelklick legt eines an. */
function Kind({ entry: { kind, name, detail, blocked, existing }, pending, isLocked, itemRef, onPick, onCreate }: {
  entry: AddKind; pending: NewKind | null; isLocked: boolean; itemRef?: { current: HTMLButtonElement | null };
  onPick: (entry: AddEntry) => void; onCreate: (kind: NewKind) => void;
}) {
  const shown = pending === kind ? CREATING_TEXT : blocked ?? detail;
  const isOff = isLocked || blocked !== null;
  return <button ref={itemRef} type="button" className="scene-add-item" data-item data-add-kind={kind} aria-disabled={isOff || undefined}
    {...onceClicked(() => { if (isOff) return; if (existing) onPick(existing); else onCreate(kind); })}>
    {kind === "alert" ? <span className="ev-icon"><Icon name="alerts" size={18} /></span>
      : <SceneIcon icon={{ type: "widget", kind }} />}
    <span><strong>{name}</strong><small title={shown}>{shown}</small></span>
  </button>;
}
