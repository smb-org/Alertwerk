/** Bildauswahl: Knopf mit Vorschau und Name, dazu ein schwebendes Fenster mit allen Bildern des Kanals. */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import type { EditorMedia } from "../editor/preview";
import { ignoreHeldEnter } from "../scenes/once-clicked";
import { registerBackStop } from "../shell/back-stop";
import { CloseButton } from "../shell/close-details";
import { markMore, useFollowViewport, useIsNarrow, useMarkMore, wrapTab } from "../shell/float-window";
import { Icon } from "../shell/icons";
import { hashOf } from "../shell/views";
import { foundImages, imagesOf, NARROW_BELOW, placeImageWindow, SEARCH_FROM } from "./image-picker";
import { imagePickerText as text } from "./widget-texts";
import "../styles/widgets.css";

interface Images { media: readonly EditorMedia[]; isLoaded: boolean; isError: boolean }

export function ImagePicker({ id, value, belongsTo, describedBy, isInvalid, onChange, ...images }: Images & {
  /** Steht am Knopf, der das Fenster öffnet. */
  id: string;
  value: number | null;
  /** Woran das Bild hängt. Ist es beim Wählen ein anderes als beim Öffnen, schließt das Fenster ohne Übernahme. */
  belongsTo: string;
  /** Zeile mit Fehler oder Hinweis unter dem Feld. */
  describedBy: string;
  isInvalid: boolean;
  onChange: (id: number | null) => void;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const openedFor = useRef(belongsTo);
  const row = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const chosen = imagesOf(images.media).find((image) => image.id === value);
  const isMissing = value !== null && !chosen && images.isLoaded;
  const name = value === null ? text.none : chosen?.name ?? (isMissing ? text.missing : text.unknown);
  const nameId = `${id}-name`;

  const close = (): void => {
    // Erst weg mit dem Dialog: Solange er offen ist, nimmt der Knopf dahinter keinen Fokus an.
    flushSync(() => setIsOpen(false));
    opener.current!.focus();
  };

  return <div ref={row} className="image-pick" data-invalid={isInvalid || undefined}>
    <Thumb image={chosen} isMissing={isMissing} />
    <span className="image-pick-info">
      <span id={nameId} className="image-pick-name" title={name}>{name}</span>
      <span className="image-pick-actions">
        <button type="button" id={id} ref={opener} className="image-pick-link float-trigger" aria-haspopup="dialog" aria-expanded={isOpen}
          aria-describedby={`${nameId} ${describedBy}`} aria-invalid={isInvalid || undefined} onKeyDown={ignoreHeldEnter}
          onClick={() => { openedFor.current = belongsTo; setIsOpen(true); }}>{value === null ? text.choose : text.change}</button>
        {value !== null && <button type="button" className="image-pick-link" onKeyDown={ignoreHeldEnter}
          onClick={() => { onChange(null); opener.current!.focus(); }}>{text.remove}</button>}
      </span>
    </span>
    {isOpen && <ImageWindow {...images} value={value} anchor={row} onClose={close} onLeave={() => setIsOpen(false)}
      onPick={(picked) => {
        if (picked !== value && belongsTo === openedFor.current) onChange(picked);
        close();
      }} />}
  </div>;
}

function Thumb({ image, isMissing = false }: { image?: EditorMedia; isMissing?: boolean }) {
  return <span className="image-thumb" data-missing={isMissing || undefined} aria-hidden="true">
    {image ? <img src={image.url} alt="" loading="lazy" /> : isMissing && <Icon name="warning" size={18} />}
  </span>;
}

function ImageWindow({ media, isLoaded, isError, value, anchor, onPick, onClose, onLeave }: Images & {
  value: number | null;
  anchor: { current: HTMLElement | null };
  onPick: (id: number | null) => void;
  /** Ohne Auswahl geschlossen, der Fokus geht zum Knopf. */
  onClose: () => void;
  /** Auf dem Weg in eine andere Ansicht. */
  onLeave: () => void;
}) {
  const [query, setQuery] = useState("");
  const isNarrow = useIsNarrow(NARROW_BELOW);
  const dialog = useRef<HTMLDialogElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const images = imagesOf(media);
  const hasSearch = images.length >= SEARCH_FROM;
  const wanted = hasSearch ? query.trim() : "";
  const found = foundImages(images, wanted);
  const isGone = value !== null && !images.some(({ id }) => id === value);
  // Beim Suchen stehen nur Treffer da: Die Eingabetaste nähme sonst das Bild heraus.
  const entries: Array<{ id: number | null; name: string; image?: EditorMedia }> = [
    ...(wanted ? [] : [{ id: null, name: text.none },
      ...(isGone ? [{ id: value, name: isLoaded ? text.missing : text.unknown }] : [])]),
    ...found.map((image) => ({ id: image.id, name: image.name, image }))];
  /** Der eine Eintrag, den die Tabulatortaste erreicht. */
  const tabAt = entries.some(({ id }) => id === value) ? value : entries[0]?.id;

  useLayoutEffect(() => { if (!dialog.current!.open) dialog.current!.showModal(); }, []);
  // Die Höhe des Inhalts wird nur gemessen, wenn sich sein Bestand ändert: Beim Suchen springt das Fenster nicht.
  const contentHeight = useRef<number | null>(null);
  useLayoutEffect(() => { contentHeight.current = null; }, [images.length, isLoaded, isError, isNarrow]);
  useFollowViewport(() => {
    const node = dialog.current;
    const row = anchor.current;
    if (!node || !row) return;
    const visible = window.visualViewport;
    const button = row.getBoundingClientRect();
    const spot = (height: number) => placeImageWindow({ viewport: { width: window.innerWidth,
      height: visible?.height ?? window.innerHeight, offsetTop: visible?.offsetTop ?? 0 }, button, column: button, height });
    if (contentHeight.current === null) {
      Object.assign(node.style, { width: `${String(spot(0).width)}px`, height: "" });
      contentHeight.current = node.offsetHeight;
    }
    const { left, top, width, height } = spot(contentHeight.current);
    Object.assign(node.style, { left: `${String(left)}px`, top: `${String(top)}px`, width: `${String(width)}px`,
      height: `${String(height)}px` });
  });
  useMarkMore(dialog, ".image-list");

  const options = (): HTMLButtonElement[] => [...dialog.current!.querySelectorAll<HTMLButtonElement>('[role="option"]')];
  useEffect(() => {
    const selected = dialog.current!.querySelector<HTMLElement>('[aria-selected="true"]');
    selected?.scrollIntoView?.({ block: "nearest" });
    (search.current ?? selected ?? options()[0])?.focus({ preventScroll: true });
  }, []);
  // Ein Abruf kann den Eintrag mit dem Fokus wegnehmen: Der Fokus bleibt im Fenster.
  useLayoutEffect(() => {
    if (dialog.current!.contains(document.activeElement)) return;
    (search.current ?? dialog.current!.querySelector<HTMLElement>('[role="option"][tabindex="0"]'))?.focus({ preventScroll: true });
  }, [media]);

  const leave = useRef(onClose);
  useEffect(() => { leave.current = onClose; });
  const release = useRef<() => void>(() => {});
  useEffect(() => {
    release.current = registerBackStop(() => leave.current());
    return () => release.current();
  }, []);

  function handleKey(event: KeyboardEvent<HTMLDialogElement>): void {
    // Was hier getippt wird, erreicht die Ansicht dahinter nicht.
    event.stopPropagation();
    if (ignoreHeldEnter(event)) return;
    const at = event.target as HTMLElement;
    const all = options();
    const index = all.findIndex((item) => item === at);
    const to = (next: HTMLElement | null | undefined): void => {
      event.preventDefault();
      next?.focus();
    };
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "Tab") {
      wrapTab(event, dialog.current!);
    } else if (at === search.current) {
      if (event.key === "ArrowDown") to(all.find((item) => item.tabIndex === 0));
      else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
        event.preventDefault();
        if (wanted) all[0]?.click();
      }
    } else if (index >= 0) {
      if (event.key === "ArrowDown") to(all[index + 1]);
      else if (event.key === "ArrowUp") to(index > 0 ? all[index - 1] : search.current);
      else if (event.key === "Home") to(all[0]);
      else if (event.key === "End") to(all.at(-1));
    }
  }

  return <dialog ref={dialog} className="float image-window" aria-label={text.title} onKeyDown={handleKey}
    onClose={() => leave.current()} onCancel={(event) => { event.preventDefault(); onClose(); }}
    // Der zweite Klick eines Doppelklicks auf den Knopf landet schon im Fenster oder daneben: Er schließt nichts, wählt
    // nichts und nimmt keinen Fokus weg.
    onMouseDown={(event) => {
      // Nur der Hintergrund trifft den Dialog selbst.
      const isBeside = event.target === event.currentTarget;
      if (isBeside || event.detail > 1) event.preventDefault();
      if (isBeside && event.detail < 2) onClose();
    }}
    onClickCapture={(event) => {
      if (event.detail <= 1) return;
      event.preventDefault();
      event.stopPropagation();
    }}>
    <div className="image-window-body">
      {isNarrow && <><h2 className="float-title">{text.title}</h2><CloseButton onClose={onClose} /></>}
      {hasSearch && <label className="image-search"><Icon name="search" size={16} /><span className="sr-only">{text.search}</span>
        <input ref={search} type="search" placeholder={text.search} autoComplete="off" value={query}
          onChange={(event) => setQuery(event.currentTarget.value)} /></label>}
      <div className="image-list-scroll more-below">
        <div className="image-list" onScroll={(event) => markMore(event.currentTarget)}>
          <div role="listbox" aria-label={text.list}>
            {entries.map(({ id, name, image }) => <button type="button" role="option" key={String(id)} aria-selected={id === value}
              tabIndex={id === tabAt ? 0 : -1} title={name} onClick={() => onPick(id)}>
              <Thumb image={image} isMissing={id !== null && !image && isLoaded} /><span>{name}</span>
              {id === value && <Icon name="check" size={16} />}
            </button>)}
          </div>
          <p className="image-note" role="status">{isError ? text.failed : !isLoaded ? text.loading
            : images.length === 0 ? text.empty : found.length === 0 ? text.nothing(wanted) : ""}</p>
        </div>
      </div>
      <p className="image-hint">{text.upload} „<a href={hashOf("media")} onClick={(event) => {
        // Vor dem Wechsel abmelden, sonst hielte das Fenster ihn für „Zurück“ und bliebe in der Ansicht.
        event.preventDefault();
        release.current();
        onLeave();
        window.location.hash = hashOf("media");
      }}>{text.material}</a>“ {text.uploadEnd}</p>
    </div>
  </dialog>;
}
