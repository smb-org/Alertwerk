/** Der Ablauf von „Alert testen“: Fenster, Wahl, Haken und das eine laufende Abspielen. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { ApiError } from "../data/api";
import { keys } from "../data/keys";
import { initialPreviewTypeForAlert, type EditorAlert, type EditorPreviewRule } from "../editor/preview";
import { createEditorStore } from "../editor/store";
import { alertTestFailed, useAlertTest } from "../editor/use-alert-test";
import { confirmLive } from "../shell/live-ask";
import { clearToastIf, getToastSnapshot, toast, type ToastSnapshot } from "../shell/toast";
import { scrollToStage } from "./scene-focus";
import { firstPick, savedScenesOf, testEntries, testStand } from "./scene-test";
import type { SceneSelection } from "./scene-selection";
import { PLAY_AGAIN_LABEL, playEndedText, playingText, playStoppedText, SOUND_BLOCKED_TEXT, TEST_LOADING_TEXT, TEST_NO_MEDIA_TEXT,
  testText } from "./scene-texts";
import { activePendingSceneRules } from "./scene-new-alert";
import type { SceneColumns } from "./use-scene-columns";
import type { SceneEdits } from "./use-scene-draft";

/** Woraus ein Test neben der Szene besteht. */
export interface SceneTestSource {
  /** `undefined`, solange sie laden: Sie bestimmen, mit welchem Ereignis ein Alert spielt. */
  rules: readonly EditorPreviewRule[] | undefined;
  mediaStatus: "ready" | "loading" | "error";
}

/** Ein Abspielen im Szenenbild. Jedes hat eine eigene Nummer. */
interface SceneRun {
  id: number;
  alert: EditorAlert;
  inObs: boolean;
  stand: string;
}

export function useSceneTest({ channelId, sceneKey, active, alerts, edits, source: { rules, mediaStatus }, blockTerms, selection, columns, buttonRef, onTold }: {
  channelId: string;
  sceneKey: string;
  active: boolean;
  /** Alle Alerts mit dem Entwurf darüber. */
  alerts: readonly EditorAlert[];
  edits: SceneEdits;
  source: SceneTestSource;
  blockTerms: readonly string[];
  selection: SceneSelection;
  columns: SceneColumns;
  /** „Testen“: Schließt das Fenster, geht der Fokus dorthin zurück. */
  buttonRef: RefObject<HTMLButtonElement | null>;
  /** Für die Statuszeile. */
  onTold: (text: string) => void;
}) {
  const { saved, scenes, mainSize, sceneSize, isPeeking, isDirty } = edits;
  const queryClient = useQueryClient();
  const [store] = useState(() => createEditorStore());
  const [isOpen, setIsOpen] = useState(false);
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [inObs, setInObs] = useState(false);
  const [run, setRun] = useState<SceneRun | null>(null);
  /** Der Server kennt für diesen Alert keine Szene. Das gilt, bis sich der gespeicherte Stand ändert. */
  const [refused, setRefused] = useState<{ recordId: string; alerts: typeof saved.alerts } | null>(null);
  const entries = useMemo(() => testEntries(alerts, sceneKey), [alerts, sceneKey]);
  const picked = entries.find(({ alert }) => alert.record_id === pickedId) ?? entries[0] ?? null;
  const savedIn = !picked || (refused?.recordId === picked.alert.record_id && refused.alerts === saved.alerts) ? []
    : savedScenesOf(picked.alert.record_id, saved.alerts);

  const standOf = (recordId: string): string | null => testStand(recordId, { entries, sceneKey, mainSize, sceneSize, isPeeking });
  if (run && (!active || standOf(run.alert.record_id) !== run.stand)) {
    setRun(null);
    if (active) onTold(playStoppedText(run.alert.name));
  }
  if (!active && (isOpen || inObs)) { setIsOpen(false); setInObs(false); }
  const isSingle = columns.count === 1;
  // Das Fenster liegt über den Einstellungen: Ohne deren Spalte verdeckte es die Bühne.
  if (isOpen && !isSingle && !columns.open.settings) { stop(); setIsOpen(false); }

  const runId = run?.id;
  // In einer Spalte kann die Bühne aus dem Bild gerollt sein.
  useEffect(() => {
    const stage = document.querySelector<HTMLElement>("[data-scene-stage]");
    if (runId !== undefined && isSingle && stage) scrollToStage(stage);
  }, [isSingle, runId]);

  /** Der Stand für alles, was nach einer Rückfrage oder aus einer Meldung kommt; `null`, wenn die Szene verlassen ist. */
  const now = useRef<{ isOpen: boolean; entries: typeof entries; standOf: typeof standOf; savedAlerts: typeof saved.alerts } | null>(null);
  useLayoutEffect(() => { now.current = active ? { isOpen, entries, standOf, savedAlerts: saved.alerts } : null; });
  useLayoutEffect(() => () => { now.current = null; }, []);

  const test = useAlertTest(channelId, (error, { forceAlertRecordId: recordId }) => {
    setRun((current) => current?.alert.record_id === recordId ? { ...current, inObs: false } : current);
    if (!(error instanceof ApiError && error.code === "alert_not_in_scene")) { alertTestFailed(error); return; }
    setRefused({ recordId, alerts: now.current?.savedAlerts });
    void queryClient.invalidateQueries({ queryKey: keys.alerts(channelId) });
  });

  /** „Noch einmal“ gehört zum Fenster und verschwindet mit ihm. */
  const blockedToast = useRef<ToastSnapshot | null>(null);
  useEffect(() => isOpen ? () => clearToastIf(blockedToast.current) : undefined, [isOpen]);

  const runs = useRef(0);
  const typeOf = (alert: EditorAlert): string => {
    const pending = activePendingSceneRules(edits.draft).find(({ alert: target }) => target.record_id === alert.record_id);
    return initialPreviewTypeForAlert(alert, pending ? [{ event_type: pending.event_type,
      always_actions: [{ type: "alert", alert_id: alert.id }] }] : rules ?? []);
  };

  /** Nur im Klick oder gleich danach: Sonst lässt der Browser Ton und Stimme nicht zu. */
  function begin(alert: EditorAlert, isInObs: boolean): void {
    const stand = now.current?.standOf(alert.record_id);
    if (stand == null) return;
    clearToastIf(blockedToast.current);
    flushSync(() => setRun(null));
    store.actions.setDocument(alert.doc, alert.name, { id: alert.id, recordId: alert.record_id, revision: alert.revision });
    store.actions.setBlockTerms(blockTerms);
    store.actions.setPreview({ playing: false, loop: false, sound: true, state: "normal", type: typeOf(alert) });
    store.actions.setPreviewTime(0);
    runs.current += 1;
    flushSync(() => setRun({ id: runs.current, alert, inObs: isInObs, stand }));
    onTold(playingText(alert.name, isInObs));
  }

  const isAsking = useRef(false);
  async function play(): Promise<void> {
    if (!picked || blockedReason !== null || isAsking.current) return;
    const { record_id: recordId } = picked.alert;
    if (!inObs || savedIn.length === 0) { begin(picked.alert, false); return; }
    if (test.isPending) return;
    isAsking.current = true;
    let isAllowed: boolean;
    try {
      const answer = confirmLive("test");
      isAllowed = answer === true || await answer;
    } finally { isAsking.current = false; }
    const alert = now.current?.isOpen && now.current.entries.find((entry) => entry.alert.record_id === recordId)?.alert;
    if (!isAllowed || !alert) return;
    begin(alert, true);
    try { await test.run({ type: typeOf(alert), forceAlertId: alert.id, forceAlertRecordId: recordId }, true); }
    catch { /* Meldet `useAlertTest`. */ }
  }

  function stop(): void {
    if (!run) return;
    setRun(null);
    onTold(playStoppedText(run.alert.name));
  }

  const again = useRef<(recordId: string) => void>(() => undefined);
  useLayoutEffect(() => {
    again.current = (recordId) => {
      const entry = now.current?.entries.find(({ alert }) => alert.record_id === recordId);
      if (entry) begin(entry.alert, false);
    };
  });

  const onIssue = useCallback((text: string, isBlocked: boolean): void => {
    if (!isBlocked) { toast(text, "hint"); return; }
    // Stumm darf das Bild weiterlaufen.
    store.actions.setPreview({ sound: false });
    const { recordId } = store.getSnapshot().alert;
    toast.action(<>{SOUND_BLOCKED_TEXT}{" "}<button type="button" className="toast-action"
      onClick={() => again.current(recordId)}>{PLAY_AGAIN_LABEL}</button></>);
    blockedToast.current = getToastSnapshot();
  }, [store]);

  const blockedReason = mediaStatus === "error" ? TEST_NO_MEDIA_TEXT : mediaStatus === "loading" || !rules ? TEST_LOADING_TEXT : null;

  return {
    store, entries, picked, inObs, run, blockedReason, isOpen,
    /** Was „Abspielen“ gerade tut. */
    text: testText({ inObs, isDirty, scenes: savedIn.map((key) => scenes?.find((scene) => scene.key === key)?.name ?? "gelöschte Szene") }),
    open: () => {
      if (!isSingle && !columns.open.settings) columns.reveal("settings");
      setPickedId(firstPick(entries, selection));
      setIsOpen(true);
    },
    close: () => {
      stop();
      setIsOpen(false);
      buttonRef.current?.focus({ preventScroll: true });
    },
    pick: setPickedId, setInObs, play, stop, onIssue,
    /** Das Abspielen ist von selbst fertig. */
    onEnd: (ended: SceneRun) => {
      setRun((current) => current?.id === ended.id ? null : current);
      onTold(playEndedText(ended.alert.name));
    }
  };
}

export type SceneTest = ReturnType<typeof useSceneTest>;
