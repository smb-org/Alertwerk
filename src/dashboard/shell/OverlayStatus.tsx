import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { useSavedSceneSize } from "../data/scene-size";
import { CloseButton } from "./close-details";
import { overlayOutdated, overlayOutdatedHints, overlayState, useConnectionLinks, useConnectionStatus } from "../sections/connection-data";
import { copyText } from "./clipboard";
import { Icon } from "./icons";

interface OverlayWarningProps {
  channelId: string;
  /** Wechselt zu "Verbindung und Status" und meldet, ob der Bereich gewechselt wurde. */
  onOpenConnection: () => boolean;
  /** Overlay verbunden, aber veraltet: je Grund ein Text, Warnzustand statt Fehler. */
  outdatedHints?: string[];
}

export function HeaderOverlayStatus({ channelId, onOpenConnection }: OverlayWarningProps) {
  const status = useConnectionStatus(channelId, { live: true });
  const socket = status.data?.overlay_socket;
  // Ohne Daten und nach einem gescheiterten Versuch nicht auf "wird geprüft" zurückspringen.
  const failed = status.isError || (status.isPending && status.errorUpdateCount > 0);
  const checking = status.isPending && !failed;
  const overlay = overlayState(socket, failed);
  const outdated = overlayOutdated(socket, failed);
  const count = Number.isSafeInteger(socket?.count) ? socket?.count : null;
  const text = overlay === "ready" ? `Overlay verbunden${count === null ? "" : ` · ${String(count)}`}`
    : overlay === "disconnected" ? "Overlay getrennt" : "Overlay-Status nicht verfügbar";
  const state = overlay === "ready" ? "ok" : overlay === "disconnected" ? "error" : "muted";
  return (overlay === "disconnected" || outdated) && !checking
    ? <OverlayWarning channelId={channelId} onOpenConnection={onOpenConnection} outdatedHints={overlayOutdatedHints(socket, failed)} />
    : <span className="status-chip" data-state={checking ? "muted" : state} data-shell-status>
      <Icon name={checking ? "clock" : overlay === "ready" ? "obs" : "unknown"} size={18} />
      <span className="status-text">{checking ? "Verbindung wird geprüft" : text}</span>
    </span>;
}

/** Nur eingehängt, solange das Overlay getrennt oder veraltet ist. Danach ist das Popover deshalb immer wieder zu. */
function OverlayWarning({ channelId, onOpenConnection, outdatedHints = [] }: OverlayWarningProps) {
  const outdated = outdatedHints.length > 0;
  const [open, setOpen] = useState(false);
  const chipRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  // Laufend mitgeführt: Nach dem Entfernen oder Ausblenden ist activeElement schon body.
  const focusInside = useRef(false);
  const popoverId = useId();

  useLayoutEffect(() => {
    const header = chipRef.current?.closest<HTMLElement>("header");
    const isInside = (node: EventTarget | null) => node instanceof Node &&
      (Boolean(chipRef.current?.contains(node)) || Boolean(popoverRef.current?.contains(node)));
    let frame = 0;
    const onFocusIn = (event: FocusEvent) => {
      focusInside.current = isInside(event.target);
      if (focusInside.current) return;
      // Erst im nächsten Frame: Der Ersatzweg beim Kopieren legt den Fokus kurz auf sein Textfeld.
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const active = document.activeElement;
        // Safari gibt beim Drücken auf einen Knopf dem Kopf darum den Fokus. Beim Antippen kommt dieser Frame
        // erst nach dem Klick und nähme das eben geöffnete Popover wieder weg.
        if (active && active !== document.body && !isInside(active) && !active.contains(chipRef.current)) setOpen(false);
      });
    };
    const onPointerDown = (event: PointerEvent) => {
      if (isInside(event.target)) return;
      focusInside.current = false;
      setOpen(false);
    };
    // Unter 1280 px blendet der offene Editor den Chip aus, dann meldet der Beobachter die Größe 0.
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver((entries) => {
      const size = entries.at(-1)?.contentRect;
      if (!size || size.width > 0 || size.height > 0) return;
      setOpen(false);
      if (!focusInside.current) return;
      focusInside.current = false;
      document.querySelector<HTMLElement>("[data-alert-back]")?.focus({ preventScroll: true });
    });
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("pointerdown", onPointerDown, true);
    if (chipRef.current) observer?.observe(chipRef.current);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("pointerdown", onPointerDown, true);
      observer?.disconnect();
      if (focusInside.current) header?.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    // Capture-Phase: Regeln, Szene und Event-Log hören selbst am Dokument auf Escape.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      chipRef.current?.focus({ preventScroll: true });
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [open]);

  return <>
    <button ref={chipRef} type="button" className="status-chip float-trigger" data-state={outdated ? "warning" : "error"} data-shell-status
      data-overlay-warning aria-expanded={open} aria-controls={popoverId} onClick={() => setOpen(!open)}>
      <Icon name="warning" size={18} /><span className="status-text">{outdated ? "Overlay veraltet" : "Overlay getrennt"}</span></button>
    {open && <div ref={popoverRef} id={popoverId} className="overlay-popover float" role="group"
      aria-label={outdated ? "Overlay veraltet" : "Overlay verbinden"} data-overlay-popover tabIndex={-1}>
      <CloseButton onClose={() => { setOpen(false); chipRef.current?.focus({ preventScroll: true }); }} />
      <h3 className="float-title">{outdated ? "Overlay veraltet" : "Overlay verbinden"}</h3>
      {outdated ? outdatedHints.map((hint) => <p key={hint}>{hint}</p>) : <>
        <OverlayUrlAction channelId={channelId} onActionReplaced={() => {
          if (focusInside.current) popoverRef.current?.focus({ preventScroll: true });
        }} />
        <OverlaySizeHint channelId={channelId} />
      </>}
      <a href="#kanal/verbindung" onClick={(event) => {
        event.preventDefault();
        if (onOpenConnection()) setOpen(false);
      }}>Verbindung und Status</a>
    </div>}
  </>;
}

function OverlayUrlAction({ channelId, onActionReplaced }: { channelId: string; onActionReplaced: () => void }) {
  const links = useConnectionLinks(channelId, { reloadOnMount: true });
  // Eine URL von vor dem Öffnen kann nach einer Rotation tot sein, deshalb zählt nur eine neue Antwort.
  const loaded = links.isSuccess && links.isFetchedAfterMount;
  const url = loaded ? links.data.links?.overlay : undefined;
  const failed = !links.isFetching && (links.isError || (loaded && !url));

  // Der fokussierte Knopf verschwindet beim Wechsel, der Fokus bleibt trotzdem im Popover.
  const previousFailed = useRef(failed);
  useLayoutEffect(() => {
    if (previousFailed.current === failed) return;
    previousFailed.current = failed;
    if (document.activeElement === document.body) onActionReplaced();
  }, [failed, onActionReplaced]);

  if (failed) return <>
    <p role="alert">Die Overlay-URL konnte nicht geladen werden.</p>
    <button key="retry" type="button" className="btn-small" onClick={() => { void links.refetch(); }}>Erneut versuchen</button>
  </>;
  return <button key="copy" type="button" className="btn-small" disabled={!url} onClick={() => {
    if (url) void copyText(url, {
      success: "Overlay-URL kopiert.",
      failure: "Die Overlay-URL konnte nicht kopiert werden."
    });
  }}>Overlay-URL kopieren</button>;
}

function OverlaySizeHint({ channelId }: { channelId: string }) {
  const size = useSavedSceneSize(channelId);
  return size
    ? <p>In OBS als Browserquelle einfügen, Breite × Höhe: <span className="mono">{size.w} × {size.h} px</span>.</p>
    : <p>In OBS als Browserquelle einfügen. Die Größe steht in der Szene.</p>;
}
