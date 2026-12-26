// Plus und Minus an Zählern, für die Zählerseite und das Pult.
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { request } from "../data/api";
import { keys } from "../data/keys";
import { useWrite } from "../data/writes";

export interface Counter {
  name: string;
  label: string;
  value: number;
  goal: number | null;
}

export function counterApi(channelId: string, path: string): string {
  return `/api/c/${encodeURIComponent(channelId)}${path}`;
}

export function postCounterValue(channelId: string, name: string, body: { value: number; generation?: number } | { delta: number }): Promise<Counter> {
  return request<Counter>(counterApi(channelId, `/counters/${encodeURIComponent(name)}/value`), { method: "POST", body });
}

export function useCounterSteps(channelId: string, onError: (error: unknown, name: string) => void) {
  const queryClient = useQueryClient();
  /** Geklickte, aber noch nicht bestätigte Schritte je Zähler. */
  const [steps, setSteps] = useState<Record<string, number>>({});
  const addSteps = (name: string, delta: number) => setSteps((current) => ({ ...current, [name]: (current[name] ?? 0) + delta }));
  // Jeder Klick ist ein eigener Schritt, nacheinander gesendet: Der Server addiert, so geht keiner verloren.
  const stepWrite = useWrite<{ name: string; delta: number }, Counter>({
    // Gezählt wird während des Streams.
    ask: false,
    channelId,
    resource: "counters",
    queue: true,
    fn: async ({ name, delta }) => {
      try {
        const counter = await postCounterValue(channelId, name, { delta });
        queryClient.setQueryData<{ counters: Counter[] }>(keys.counters(channelId), (current) => current && {
          ...current, counters: current.counters.map((item) => item.name === name ? counter : item)
        });
        return counter;
      } finally { addSteps(name, -delta); }
    },
    onError: (error, variables) => onError(error, variables.name)
  });

  function step(name: string, delta: number): void {
    addSteps(name, delta);
    void stepWrite.run({ name, delta }).catch(() => { /* The write hook reports the error. */ });
  }

  return { step, shownValue: (counter: Counter) => counter.value + (steps[counter.name] ?? 0) };
}
