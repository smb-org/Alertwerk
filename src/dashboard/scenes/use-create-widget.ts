/** „Neu anlegen“ im Fenster „Hinzufügen“: sofort angelegt, über denselben Schreibweg wie unter „Widgets“. */
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { WidgetKind, WidgetView } from "../../shared/widgets";
import { keys } from "../data/keys";
import { useWidgetWrites } from "../widgets/widget-data";
import { createProblem, type CreateProblem } from "./scene-add";

/** `isLeft`: Die Szene wurde währenddessen verlassen; dann kommt nichts mehr in ihren Entwurf. */
type CreateResult = { isLeft: boolean } & ({ widget: WidgetView } | { problem: CreateProblem });

interface Attempt { isLeft: boolean; isSent: boolean }

const silent = (): void => undefined;
/** So lange wartet das Fenster auf die Antwort; dann gilt der Ausgang als unklar. */
const ANSWER_MS = 15_000;
/** So lange wartet der Grund darauf, dass die Liste neu da ist. */
const RELOAD_MS = 3_000;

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
      const widget = await createWidget.run({ kind, answerWithin: ANSWER_MS, onSend: () => { attempt.isSent = true; } });
      return widget ? { widget, isLeft: attempt.isLeft } : null;
    } catch (error) {
      // Der Grund soll neben der Liste stehen, die dazu passt. Ohne Antwort kommt er allein.
      await Promise.race([queryClient.invalidateQueries({ queryKey: keys.widgets(channelId) }),
        new Promise((done) => { setTimeout(done, RELOAD_MS); })]);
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
