/** „Neu anlegen“ im Fenster „Hinzufügen“: sofort angelegt, über denselben Schreibweg wie unter „Widgets“. */
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { WidgetKind, WidgetView } from "../../shared/widgets";
import { keys } from "../data/keys";
import { isWholeWidget, readWidgets, useWidgetWrites } from "../widgets/widget-data";
import { copyProblem, createProblem, type CreateProblem } from "./scene-add";

/** `isLeft`: Die Szene wurde währenddessen verlassen; dann kommt nichts mehr in ihren Entwurf. */
type CreateResult = { isLeft: boolean } & ({ widget: WidgetView } | { createdName: string } | { problem: CreateProblem });
type CopyResult = { isLeft: boolean; widget: WidgetView; source?: WidgetView } | { isLeft: boolean; createdName: string; id?: number };

/** `name`: Die Anfrage zum Anlegen ist unterwegs, und so soll es heißen. */
interface Attempt { isLeft: boolean; name: string | null }

const silent = (): void => undefined;
/** So lange wartet das Fenster auf die Antwort; dann gilt der Ausgang als unklar. */
const ANSWER_MS = 15_000;
/** So lange warten der Grund und eine lückenhafte Antwort darauf, dass die Liste neu da ist. */
const RELOAD_MS = 3_000;

/** Die Liste nach einer Ablehnung kurz nachladen und eine späte Antwort verwerfen. */
async function reloadWidgets(queryClient: ReturnType<typeof useQueryClient>, channelId: string): Promise<void> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const reload = async (): Promise<void> => {
    await queryClient.cancelQueries({ queryKey: keys.widgets(channelId), exact: true });
    const widgets = await readWidgets(channelId, controller.signal);
    if (!controller.signal.aborted) queryClient.setQueryData(keys.widgets(channelId), widgets);
  };
  try {
    await Promise.race([reload().catch(() => undefined), new Promise<void>((resolve) => {
      timer = setTimeout(() => { controller.abort(); resolve(); }, RELOAD_MS);
    })]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function useCreateWidget(channelId: string, isActive: boolean) {
  const queryClient = useQueryClient();
  const { createWidget, copyWidget } = useWidgetWrites(channelId, { onCreateError: silent, createdReloadMs: RELOAD_MS });
  const [pending, setPending] = useState<WidgetKind | null>(null);
  const [problem, setProblem] = useState<CreateProblem | null>(null);
  const [copyPending, setCopyPending] = useState<string | null>(null);
  const [copyProblemState, setCopyProblem] = useState<CreateProblem | null>(null);
  const running = useRef<Attempt | null>(null);
  const copyNames = useRef(new Map<string, string>());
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
      await reloadWidgets(queryClient, channelId);
      const found = createProblem(error, kind, attempt.name !== null);
      if (!attempt.isLeft) setProblem(found);
      return { problem: found, isLeft: attempt.isLeft };
    } finally {
      running.current = null;
      setPending(null);
    }
  }

  async function copy(widget: WidgetView, expected: { expected_content_print: string; expected_address_revision: number | null },
    requireFreshSource = false): Promise<(CopyResult | { isLeft: boolean; problem: CreateProblem }) | null> {
    if (running.current) return null;
    const attempt: Attempt = { isLeft: false, name: null };
    const key = `${widget.record_id}:${expected.expected_content_print}:${String(expected.expected_address_revision)}`;
    running.current = attempt;
    setCopyPending(widget.record_id);
    setCopyProblem(null);
    try {
      const answer = await copyWidget.run({ sourceName: widget.name, retryName: copyNames.current.get(key), copy_of: widget.record_id,
        ...expected, requireFreshSource, answerWithin: ANSWER_MS,
        onSend: (name) => { attempt.name = name; copyNames.current.set(key, name); } });
      if (answer === undefined) return null;
      copyNames.current.delete(key);
      const refreshed = queryClient.getQueryData<WidgetView[]>(keys.widgets(channelId));
      const answerRecordId = isRecord(answer) && typeof answer.record_id === "string" ? answer.record_id : undefined;
      const answerId = isRecord(answer) && typeof answer.id === "number" ? answer.id : undefined;
      const saved = isWholeWidget(answer) ? answer : refreshed?.find(({ record_id, id }) =>
        record_id === answerRecordId || id === answerId);
      if (!saved) return { isLeft: attempt.isLeft, createdName: attempt.name ?? widget.name,
        ...(answerId !== undefined ? { id: answerId } : {}) };
      const state = queryClient.getQueryState<WidgetView[]>(keys.widgets(channelId));
      const source = requireFreshSource && state?.status === "success" && state.fetchStatus === "idle"
        ? state.data?.find(({ record_id }) => record_id === widget.record_id) : undefined;
      return { isLeft: attempt.isLeft, widget: saved, ...(requireFreshSource ? { source } : {}) };
    } catch (error) {
      await reloadWidgets(queryClient, channelId);
      const found = copyProblem(error, attempt.name !== null);
      if (!found.isUnclear) copyNames.current.delete(key);
      if (!attempt.isLeft) setCopyProblem(found);
      return { isLeft: attempt.isLeft, problem: found };
    } finally {
      running.current = null;
      setCopyPending(null);
    }
  }

  return { pending, problem, copyPending, copyProblem: copyProblemState, create, copy,
    clearProblem: () => { setProblem(null); setCopyProblem(null); } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
