/** „Neu anlegen“ im Fenster „Hinzufügen“: sofort angelegt, über denselben Schreibweg wie unter „Widgets“. */
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { WidgetKind, WidgetView } from "../../shared/widgets";
import { keys } from "../data/keys";
import { useWidgetWrites } from "../widgets/widget-data";
import { createProblem, type CreateProblem } from "./scene-add";

/** `isLeft`: Die Szene wurde währenddessen verlassen; dann kommt nichts mehr in ihren Entwurf. */
export type CreateResult = { isLeft: boolean } & ({ widget: WidgetView } | { problem: CreateProblem });

interface Attempt { isLeft: boolean; isSent: boolean }

const silent = (): void => undefined;

export function useCreateWidget(channelId: string, isActive: boolean) {
  const queryClient = useQueryClient();
  const { createWidget } = useWidgetWrites(channelId, { onCreateError: silent });
  const [pending, setPending] = useState<WidgetKind | null>(null);
  const [problem, setProblem] = useState<CreateProblem | null>(null);
  const running = useRef<Attempt | null>(null);
  const leave = useRef((): void => { if (running.current) running.current.isLeft = true; });
  useEffect(() => { if (!isActive) leave.current(); }, [isActive]);
  useEffect(() => leave.current, []);

  /** `null`, solange schon eines unterwegs ist. */
  async function create(kind: WidgetKind): Promise<CreateResult | null> {
    if (running.current) return null;
    const attempt: Attempt = { isLeft: false, isSent: false };
    running.current = attempt;
    setPending(kind);
    setProblem(null);
    try {
      const widget = await createWidget.run({ kind, onSend: () => { attempt.isSent = true; } });
      return widget ? { widget, isLeft: attempt.isLeft } : null;
    } catch (error) {
      // Der Grund soll neben der Liste stehen, die dazu passt.
      await queryClient.invalidateQueries({ queryKey: keys.widgets(channelId) });
      const found = createProblem(error, kind, attempt.isSent);
      if (!attempt.isLeft) setProblem(found);
      return { problem: found, isLeft: attempt.isLeft };
    } finally {
      running.current = null;
      setPending(null);
    }
  }

  return { pending, problem, create, clearProblem: () => setProblem(null) };
}
