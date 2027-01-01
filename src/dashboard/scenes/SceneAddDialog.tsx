/** Das Fenster „Hinzufügen“: was es schon gibt, in die Szene holen. Bestand und Suche rechnet `scene-add.ts`. */
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { EventIcon, Glyph } from "../event-log/icons";
import { registerBackStop } from "../shell/back-stop";
import { CloseButton } from "../shell/close-details";
import { Icon } from "../shell/icons";
import { addView, type AddEntry, type AddFilter, type AddIcon, type AddStock } from "./scene-add";
import { NARROW_BELOW, placeAddWindow } from "./scene-add-place";
import { ADD_FOOT_TEXT, addCountText, addNoneText, addTitle, moreHereText, NEW_ALERTS_TEXT, NEW_WIDGETS_TEXT } from "./scene-texts";

const filters: ReadonlyArray<readonly [AddFilter, string]> = [["all", "Alle"], ["widgets", "Widgets"], ["alerts", "Alerts"]];
const groups = [["topfi", "Topfi"], ["widgets", "Widgets"], ["alerts", "Alerts"]] as const;

function onResize(notify: () => void): () => void {
  window.addEventListener("resize", notify);
  return () => { window.removeEventListener("resize", notify); };
}

/** Stellt das Fenster an den Knopf, auch wenn sich Fenster oder Bildschirmtastatur ändern. */
function usePlacement(dialog: { current: HTMLDialogElement | null }, anchor: () => HTMLElement | null): void {
  useLayoutEffect(() => {
    const place = (): void => {
      const button = anchor();
      const node = dialog.current;
      if (!node || !button) return;
      const visible = window.visualViewport;
      const spot = placeAddWindow({ viewport: { width: window.innerWidth, height: visible?.height ?? window.innerHeight,
        offsetTop: visible?.offsetTop ?? 0 }, button: button.getBoundingClientRect(),
        column: (button.closest("[data-scene-list]") ?? button).getBoundingClientRect() });
      Object.assign(node.style, { left: `${String(spot.left)}px`, top: `${String(spot.top)}px`,
        width: `${String(spot.width)}px`, height: `${String(spot.height)}px` });
    };
    place();
    const targets = [window.visualViewport, window].filter((target) => target !== null && target !== undefined);
    for (const target of targets) for (const name of ["resize", "scroll"]) target.addEventListener(name, place);
    return () => {
      for (const target of targets) for (const name of ["resize", "scroll"]) target.removeEventListener(name, place);
    };
  });
}

export function SceneAddDialog({ sceneName, stock, anchor, onPick, onClose }: {
  sceneName: string;
  stock: AddStock;
  /** Der Knopf, an dem es hängt. */
  anchor: () => HTMLElement | null;
  onPick: (entry: AddEntry) => void;
  /** Ohne Auswahl geschlossen. */
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<AddFilter>("all");
  const [tab, setTab] = useState<"have" | "new">("have");
  const isNarrow = useSyncExternalStore(onResize, () => window.innerWidth < NARROW_BELOW);
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const [titleId, haveId, newId] = [useId(), useId(), useId()];
  const view = addView(stock, filter, query);

  usePlacement(dialog, anchor);
  useEffect(() => {
    const node = dialog.current!;
    if (!node.open) node.showModal();
    search.current!.focus({ preventScroll: true });
  }, []);
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });
  useEffect(() => registerBackStop(() => close.current()), []);
  // Ein Abruf kann den Eintrag mit dem Fokus wegnehmen: Der Fokus bleibt im Fenster.
  useLayoutEffect(() => {
    if (!dialog.current!.contains(document.activeElement)) search.current!.focus({ preventScroll: true });
  }, [stock]);

  /** Sagt einer rollenden Spalte, ob unter dem Sichtbaren noch etwas steht. */
  const markMore = (list: HTMLElement): void => {
    list.parentElement!.toggleAttribute("data-more", list.scrollHeight - list.scrollTop - list.clientHeight > 6);
  };
  useLayoutEffect(() => { for (const list of dialog.current!.querySelectorAll<HTMLElement>(".scene-add-list")) markMore(list); });

  const items = (): HTMLButtonElement[] => [...dialog.current!.querySelectorAll<HTMLButtonElement>("[data-item]")]
    .filter((item) => item.closest("[hidden]") === null);

  function handleKey(event: KeyboardEvent<HTMLDialogElement>): void {
    // Was hier getippt wird, erreicht die Szene dahinter nicht.
    event.stopPropagation();
    const at = event.target as HTMLElement;
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "Tab") {
      const all = [...dialog.current!.querySelectorAll<HTMLElement>("button,input")].filter((item) => item.closest("[hidden]") === null);
      const edge = event.shiftKey ? all[0] : all.at(-1);
      if (at !== edge && all.includes(at)) return;
      event.preventDefault();
      (event.shiftKey ? all.at(-1) : all[0])?.focus();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const found = items();
      const index = found.findIndex((item) => item === at);
      const next = event.key === "ArrowDown" ? found[index + 1] : index > 0 ? found[index - 1] : search.current;
      event.preventDefault();
      next?.focus();
    } else if (event.key === "Enter" && at === search.current && !event.nativeEvent.isComposing) {
      event.preventDefault();
      items().find((item) => item.getAttribute("aria-disabled") !== "true")?.click();
    }
  }

  return <dialog ref={dialog} className="float scene-add-window" data-scene-add-window aria-labelledby={titleId}
    onKeyDown={handleKey} onClose={() => close.current()} onCancel={(event) => { event.preventDefault(); onClose(); }}
    // Nur der Hintergrund trifft den Dialog selbst: Sein Inhalt füllt ihn aus.
    onPointerDown={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="scene-add-body">
      <h2 id={titleId} className="float-title" title={addTitle(sceneName)}>{addTitle(sceneName)}</h2>
      <CloseButton onClose={onClose} />
      <label className="scene-add-search"><Icon name="search" size={18} /><span className="sr-only">Widgets und Alerts suchen</span>
        <input ref={search} type="search" placeholder="Widgets und Alerts suchen" autoComplete="off" value={query}
          onChange={(event) => setQuery(event.currentTarget.value)} /></label>
      {isNarrow && <div className="seg scene-add-tabs" role="group" aria-label="Spalte wählen">
        <button type="button" aria-pressed={tab === "have"} onClick={() => setTab("have")}>Vorhandenes <small>{view.counts.all}</small></button>
        <button type="button" aria-pressed={tab === "new"} onClick={() => setTab("new")}>Neu anlegen</button>
      </div>}
      <div className="scene-add-columns">
        <section className="scene-add-have" aria-labelledby={haveId} hidden={isNarrow && tab !== "have"}>
          <h3 id={haveId}>Vorhandenes dazuholen</h3>
          <div className="seg scene-add-filter" role="group" aria-label="Filter">
            {filters.map(([id, label]) => <button key={id} type="button" aria-pressed={filter === id}
              onClick={() => setFilter(id)}>{label} <small>{view.counts[id]}</small></button>)}
          </div>
          <div className="scene-add-scroll"><div className="scene-add-list" onScroll={(event) => markMore(event.currentTarget)}>
            {groups.map(([group, label]) => {
              const found = view.entries.filter((entry) => entry.group === group);
              return found.length > 0 && <div key={group} role="group" aria-label={label}>
                {filter === "all" && <p className="scene-add-group" aria-hidden="true">{label}</p>}
                {found.map((entry) => <Entry key={String(entry.target)} entry={entry} onPick={onPick} />)}
              </div>;
            })}
            {view.entries.length === 0 ? <p className="scene-add-none">{addNoneText(filter, query)}</p>
              : filter === "all" && query.trim() === "" && stock.here > 0 &&
                <p className="scene-add-end">{moreHereText(stock.here, sceneName)}</p>}
          </div></div>
        </section>
        <section className="scene-add-new" aria-labelledby={newId} hidden={isNarrow && tab !== "new"}>
          <h3 id={newId}>Neu anlegen</h3>
          <p>{NEW_WIDGETS_TEXT}</p>
          <p>{NEW_ALERTS_TEXT}</p>
        </section>
      </div>
      <p className="scene-add-foot">{ADD_FOOT_TEXT}</p>
      <p className="sr-only" aria-live="polite" data-add-count>{addCountText(view.entries.length)}</p>
    </div>
  </dialog>;
}

/** Gesperrt bleibt der Eintrag fokussierbar, damit sein Grund zu hören ist. */
function Entry({ entry, onPick }: { entry: AddEntry; onPick: (entry: AddEntry) => void }) {
  const detail = entry.blocked ?? entry.detail;
  return <button type="button" className="scene-add-item" data-item aria-disabled={entry.blocked !== null || undefined}
    onClick={() => { if (entry.blocked === null) onPick(entry); }}>
    <EntryIcon icon={entry.icon} />
    <span><strong title={entry.name}>{entry.name}</strong><small title={detail}>{detail}</small></span>
  </button>;
}

function EntryIcon({ icon }: { icon: AddIcon }) {
  if (icon.type === "topfi") return <span className="ev-icon" data-event-kind="points"><Icon name="topfi" size={18} /></span>;
  if (icon.type === "widget") {
    return <span className="ev-icon">{icon.kind === "hot_words" ? <Glyph name="chat" size={18} />
      : <Icon name={icon.kind === "web_page" ? "globe" : "image"} size={18} />}</span>;
  }
  return icon.event ? <EventIcon type={icon.event} /> : <span className="ev-icon"><Glyph name="none" size={18} /></span>;
}
