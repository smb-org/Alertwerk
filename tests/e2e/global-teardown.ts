import { expect, request, type FullConfig } from "@playwright/test";

/**
 * Schlussprüfung jedes Laufs, also auch jeder CI-Gruppe: Kein Ereignis bleibt in der Warteschlange oder in der
 * Wiedergabe hängen. Wartende verfallen nach 120 s, deshalb die lange Frist.
 */
export default async function globalTeardown(config: FullConfig): Promise<void> {
  const baseURL = config.projects[0]!.use.baseURL!;
  const api = await request.newContext({ baseURL });
  try {
    const session = await api.post("/__test/session", { headers: { origin: baseURL } });
    expect(session.ok(), `${session.status()}`).toBeTruthy();
    const headers = { cookie: session.headers()["set-cookie"]!.split(";", 1)[0]! };
    await expect.poll(async () => {
      const open = await Promise.all(["queued", "playing"].map(async (status) => {
        const response = await api.get(`/api/c/4567/events?status=${status}&limit=100`, { headers });
        expect(response.ok(), `${response.status()}`).toBeTruthy();
        return (await response.json() as { events: Array<{ seq: number; status: string; event_type: string }> }).events;
      }));
      return open.flat().map((event) => `${event.seq} ${event.event_type} ${event.status}`);
    }, { timeout: 135_000, intervals: [1_000] }).toEqual([]);
  } finally {
    await api.dispose();
  }
}
