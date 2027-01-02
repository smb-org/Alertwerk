/** Legt einen Alert sofort an; Platz und Regel bleiben bis zum Speichern der Szene ausstehend. */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { SceneRule } from "../../shared/overlays";
import type { EditorAlert } from "../editor/preview";
import { request } from "../data/api";
import { keys } from "../data/keys";
import type { CreateProblem } from "./scene-add";
import { createProblem } from "./scene-add";
import type { AlertsResponse } from "./use-scene-draft";
import { createSceneAlertDocument, createSceneRule, newSceneRuleRecordId, type SceneAlertPreset } from "./scene-new-alert";
import type { SceneRuleType } from "../../shared/overlays";

const ANSWER_MS = 15_000;
const RELOAD_MS = 3_000;

interface Attempt { isLeft: boolean; name: string | null; sceneKey?: string }
export type CreateAlertResult = { isLeft: boolean } & ({ alert: EditorAlert; rule?: SceneRule } | { problem: CreateProblem });

async function reloadAlerts(queryClient: ReturnType<typeof useQueryClient>, channelId: string): Promise<void> {
  // Ein Abruf von vor dem Anlegen kennt den neuen Alert nicht.
  await queryClient.cancelQueries({ queryKey: keys.alerts(channelId), exact: true });
  await queryClient.fetchQuery({ queryKey: keys.alerts(channelId), staleTime: 0, retry: false,
    queryFn: async ({ signal }) => {
      const found = await request<AlertsResponse>(`/api/c/${encodeURIComponent(channelId)}/alerts`, { signal });
      if (!Array.isArray(found.alerts)) throw new TypeError("Alert-Antwort ist unvollständig.");
      return found;
    } });
}

function isWholeAlert(value: unknown): value is EditorAlert {
  if (typeof value !== "object" || value === null) return false;
  const alert = value as Partial<EditorAlert>;
  return typeof alert.id === "number" && typeof alert.record_id === "string" && typeof alert.name === "string" &&
    typeof alert.revision === "number" && typeof alert.doc === "object" && alert.doc !== null && Array.isArray(alert.places);
}

export function useCreateAlert(channelId: string, isActive: boolean, sceneKey?: string) {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<CreateProblem | null>(null);
  const running = useRef<Attempt | null>(null);
  const leave = useRef((): void => { if (running.current) running.current.isLeft = true; });
  const currentScene = useRef(sceneKey);
  useLayoutEffect(() => {
    if (!isActive || currentScene.current !== sceneKey) leave.current();
    currentScene.current = sceneKey;
  }, [isActive, sceneKey]);
  useEffect(() => leave.current, []);

  async function create({ name, preset, eventType, ruleRecordId }: {
    name: string;
    preset: SceneAlertPreset;
    eventType?: SceneRuleType;
    /** Wird bei der Wahl des Auslösers vergeben; weitere Versuche behalten dieselbe Kennung. */
    ruleRecordId?: string;
  }): Promise<CreateAlertResult | null> {
    if (!isActive || running.current) return null;
    const attempt: Attempt = { isLeft: false, name: null, sceneKey };
    running.current = attempt;
    setPending(true);
    setProblem(null);
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), ANSWER_MS);
    try {
      const document = createSceneAlertDocument(preset, eventType);
      attempt.name = name;
      const created = await request<unknown>(`/api/c/${encodeURIComponent(channelId)}/alerts`, { method: "POST",
        body: { name, doc: document, expected_revision: 0 }, signal: deadline.signal });
      if (!isWholeAlert(created)) throw new TypeError("Alert-Antwort ist unvollständig.");
      await queryClient.cancelQueries({ queryKey: keys.alerts(channelId), exact: true });
      let alert = created;
      queryClient.setQueryData<AlertsResponse>(keys.alerts(channelId), (current) => {
        if (!current || !Array.isArray(current.alerts)) return current;
        const latest = current.alerts.find(({ id, record_id }) => id === created.id && record_id === created.record_id);
        if (latest) alert = latest;
        return { alerts: [...current.alerts.filter(({ id }) => id !== created.id), alert] };
      });
      const rule = eventType ? createSceneRule(alert, eventType, ruleRecordId ?? newSceneRuleRecordId()) : undefined;
      return { alert, ...(rule ? { rule } : {}), isLeft: attempt.isLeft || attempt.sceneKey !== currentScene.current };
    } catch (error) {
      let reloadTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([reloadAlerts(queryClient, channelId).catch(() => undefined),
          new Promise<void>((resolve) => { reloadTimer = setTimeout(resolve, RELOAD_MS); })]);
      } finally {
        if (reloadTimer !== undefined) clearTimeout(reloadTimer);
      }
      const found = createProblem(error, "alert", attempt.name !== null);
      if (!attempt.isLeft) setProblem(found);
      return { problem: found, isLeft: attempt.isLeft };
    } finally {
      clearTimeout(timer);
      running.current = null;
      setPending(false);
    }
  }

  return { pending, problem, create, clearProblem: () => setProblem(null) };
}
