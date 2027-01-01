/** Das Fenster „Alert testen“. Es lässt das Szenenbild frei und die Seite dahinter bedienbar. */
import { useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent, type Ref } from "react";
import type { CanvasSize } from "../../shared/types";
import { EditorIcon } from "../editor/EditorIcon";
import type { EditorMedia } from "../editor/preview";
import type { EditorStore } from "../editor/store";
import { usePreviewInput } from "../editor/use-preview-playback";
import { CloseButton } from "../shell/close-details";
import { ignoreHeldEnter, onceClicked } from "./once-clicked";
import { alertIcon } from "./scene-rows";
import { OFF_TEXT, TEST_EMPTY_TEXT, TEST_IN_OBS_LABEL, TEST_LABEL, TEST_PLAY_LABEL, TEST_RUNS_OUT_TEXT, TEST_STOP_LABEL, TEST_TITLE } from "./scene-texts";
import { SceneIcon } from "./SceneIcon";
import type { SceneTest } from "./use-scene-test";

/** Im Kopf des Editors. */
export function SceneTestButton({ controls, isOpen, onClick, ref }: {
  controls: string; isOpen: boolean; onClick: () => void; ref: Ref<HTMLButtonElement>;
}) {
  return <button ref={ref} type="button" className="scene-test-open float-trigger" data-scene-test-open aria-haspopup="dialog"
    aria-expanded={isOpen} aria-controls={isOpen ? controls : undefined} onClick={onClick} onKeyDown={ignoreHeldEnter}>
    <EditorIcon name="play" />{TEST_LABEL}</button>;
}

export function SceneTestWindow({ id, test, media, mainSize }: {
  id: string;
  test: SceneTest;
  media: readonly EditorMedia[];
  mainSize: CanvasSize;
}) {
  const { entries, picked, inObs, run, blockedReason, play, stop, close } = test;
  const titleId = useId();
  const textId = useId();
  const windowRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const isPlaying = run !== null;
  const pickedId = picked?.alert.record_id;
  const optionId = (recordId: string): string => `${id}-${recordId}`;

  useEffect(() => {
    (listRef.current ?? windowRef.current)?.focus({ preventScroll: true });
    // In einer Spalte liegt es unter der Bühne: ganz ins Bild, über die untere Leiste. Sonst steht es schon richtig.
    windowRef.current?.scrollIntoView({ block: "nearest" });
  }, []);

  // Nur die Liste rollt, nie die Seite.
  useLayoutEffect(() => {
    const list = listRef.current;
    const option = list?.querySelector<HTMLElement>("[aria-selected=true]");
    if (!list || !option) return;
    const [top, bottom] = [option.offsetTop, option.offsetTop + option.offsetHeight];
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }, [pickedId]);

  // Solange etwas spielt, hält Escape von überall an, vor allem, was sonst darauf hört.
  const stopNow = useRef(stop);
  useLayoutEffect(() => { stopNow.current = stop; });
  useEffect(() => {
    if (!isPlaying) return;
    const onEscape = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== "Escape" || document.querySelector("dialog[open]")) return;
      event.preventDefault();
      event.stopPropagation();
      stopNow.current();
    };
    document.addEventListener("keydown", onEscape, true);
    return () => document.removeEventListener("keydown", onEscape, true);
  }, [isPlaying]);

  function handleKey(event: KeyboardEvent): void {
    if (ignoreHeldEnter(event) || event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    close();
  }

  function handleListKey(event: KeyboardEvent): void {
    const at = entries.findIndex(({ alert }) => alert.record_id === pickedId);
    const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: entries.length - 1 }[event.key];
    if (next !== undefined) {
      event.preventDefault();
      const entry = entries[next];
      if (entry) test.pick(entry.alert.record_id);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (!event.repeat) void play();
    }
  }

  return <div ref={windowRef} id={id} className="scene-test float" role="dialog" aria-labelledby={titleId} tabIndex={-1} data-scene-test-window
    onKeyDown={handleKey}>
    <CloseButton onClose={close} />
    <h2 className="float-title" id={titleId}>{TEST_TITLE}</h2>
    {picked ? <>
      <div ref={listRef} className="scene-test-list" role="listbox" aria-label="Alerts in dieser Szene" tabIndex={0}
        aria-activedescendant={optionId(picked.alert.record_id)} onKeyDown={handleListKey}>
        {entries.map(({ alert, isOn }) => <div key={alert.record_id} id={optionId(alert.record_id)} role="option"
          aria-selected={alert === picked.alert} onClick={() => test.pick(alert.record_id)}>
          <SceneIcon icon={alertIcon(alert)} /><span title={alert.name}>{alert.name}</span>{!isOn && <small>{OFF_TEXT}</small>}
        </div>)}
      </div>
      <label className="scene-test-obs"><input type="checkbox" checked={inObs}
        onChange={(event) => test.setInObs(event.currentTarget.checked)} />{TEST_IN_OBS_LABEL}</label>
      <p id={textId} aria-live="polite" data-scene-test-text>{run?.inObs ? TEST_RUNS_OUT_TEXT : blockedReason ?? test.text}</p>
      <div className="scene-test-progress" data-idle={isPlaying ? undefined : ""}>
        {isPlaying && <TestProgress store={test.store} media={media} mainSize={mainSize} name={run.alert.name} />}</div>
      <button type="button" className={isPlaying ? "scene-test-stop" : "btn-primary"} aria-describedby={textId} data-scene-test-play
        aria-disabled={(!isPlaying && blockedReason !== null) || undefined} {...onceClicked(() => { if (isPlaying) stop(); else void play(); })}>
        <EditorIcon name={isPlaying ? "stop" : "play"} />{isPlaying ? TEST_STOP_LABEL : TEST_PLAY_LABEL}</button>
    </> : <p>{TEST_EMPTY_TEXT}</p>}
  </div>;
}

/** Folgt der Uhr am DOM vorbei, damit nicht jedes Bild das Fenster neu zeichnet. */
function TestProgress({ store, media, mainSize, name }: { store: EditorStore; media: readonly EditorMedia[]; mainSize: CanvasSize; name: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const visibleMs = usePreviewInput(store, media, mainSize)?.scene.visible_ms ?? 0;
  useLayoutEffect(() => {
    const show = (): void => {
      const share = visibleMs > 0 ? Math.min(1, store.getTimeSnapshot() / visibleMs) : 0;
      ref.current?.setAttribute("aria-valuenow", String(Math.round(share * 100)));
      ref.current?.style.setProperty("--share", String(share));
    };
    show();
    return store.subscribeTime(show);
  }, [store, visibleMs]);
  return <div ref={ref} role="progressbar" aria-label={`${name} spielt`} aria-valuemin={0} aria-valuemax={100} />;
}
