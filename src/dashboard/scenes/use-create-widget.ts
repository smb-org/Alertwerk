/** „Neu anlegen“ im Fenster „Hinzufügen“: sofort angelegt, über denselben Schreibweg wie unter „Widgets“. */
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { WidgetKind, WidgetView } from "../../shared/widgets";
import { keys } from "../data/keys";
import { isWholeWidget, useWidgetWrites } from "../widgets/widget-data";
import { createProblem, type CreateProblem } from "./scene-add";

/** `isLeft`: Die Szene wurde währenddessen verlassen; dann kommt nichts mehr in ihren Entwurf. */
type CreateResult = { isLeft: boolean } & ({ widget: WidgetView } | { createdName: string } | { problem: CreateProblem });

/** `name`: Die Anfrage zum Anlegen ist unterwegs, und so soll es heißen. */
interface Attempt { isLeft: boolean; name: string | null }

const silent = (): void => undefined;
/** So lange wartet das Fenster auf die Antwort; dann gilt der Ausgang als unklar. */
const ANSWER_MS = 15_000;
/** So lange warten der Grund und eine lückenhafte Antwort darauf, dass die Liste neu da ist. */
const RELOAD_MS = 3_000;

export function useCreateWidget(channelId: string, isActive: boolean) {
  const queryClient = useQueryClient();
  const { createWidget } = useWidgetWrites(channelId, { onCreateError: silent, createdReloadMs: RELOAD_MS });
  const [pending, setPending] = useState<WidgetKind | null>(null);
  const [problem, setProblem] = useState<CreateProblem | null>(null);
  const running = useRef<Attempt | null>(null);
  const leave = useRef((): void => { if (running.current) running.current.isLeft = true; });
  useEffect(() => { if (!isActive) leave.current(); }, [isActive]);
  useEffect(() => leave.current, []);

  /** `null`, solange schon eines unterwegs ist. `createdName`: angelegt, aber mehr ist darüber noch nicht bekannt. */
  async function create(kind: WidgetKind): Promise<CreateResult | null> {
    if (running.current) return null;
    const attempt: Attempt = { isLeft: false, name: null };
    running.current = attempt;
    setPending(kind);
    setProblem(null);
    try {
      const answer = await createWidget.run({ kind, answerWithin: ANSWER_MS, onSend: (name) => { attempt.name = name; } });
      if (answer === undefined) return null;
      // Ein Name geht nur einmal: Der angenommene gehört dem Neuen.
      const widget = isWholeWidget(answer) ? answer
        : queryClient.getQueryData<WidgetView[]>(keys.widgets(channelId))?.find(({ name }) => name === attempt.name);
      return { isLeft: attempt.isLeft, ...(widget ? { widget } : { createdName: attempt.name! }) };
    } catch (error) {
      // Der Grund soll neben der Liste stehen, die dazu passt. Ohne Antwort kommt er allein.
      await Promise.race([queryClient.invalidateQueries({ queryKey: keys.widgets(channelId) }),
        new Promise((done) => { setTimeout(done, RELOAD_MS); })]);
      const found = createProblem(error, kind, attempt.name !== null);
      if (!attempt.isLeft) setProblem(found);
      return { problem: found, isLeft: attempt.isLeft };
    } finally {
      running.current = null;
      setPending(null);
    }
  }

  return { pending, problem, create, clearProblem: () => setProblem(null) };
}
