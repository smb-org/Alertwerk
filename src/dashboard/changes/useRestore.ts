import { useWrite } from "../data/writes";
import { ApiError } from "../data/api";
import type { RestoreRequest, RestoreResponse } from "../../shared/changes";
import { applyRestore } from "./restore";

export type ApplyResult = { response: RestoreResponse; error?: undefined } | { error: ApiError | Error };

/** Der eine Schreibweg. Ablehnungen kommen als Wert zurück: `plan_changed` und `in_use` zeigt die Prüfansicht selbst. */
export function useApplyRestore(channelId: string) {
  return useWrite<{ body: RestoreRequest; planId: string }, ApplyResult>({
    channelId,
    resource: "changes",
    fn: async ({ body, planId }) => {
      try { return { response: await applyRestore(channelId, body, planId) }; }
      catch (error) { return { error: error as Error }; }
    }
  });
}
