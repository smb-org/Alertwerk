import type { Page } from "@playwright/test";

export interface E2ESession {
  settings: string;
}

/** Die Specs gehen von den Regeln aus, nicht von der Startansicht „Pult“. */
export function settingsPath(session: E2ESession): string {
  return `${session.settings}#regeln`;
}

export function channelPickerPath(): string {
  return "/channels";
}

/** Legt eine lokale Testsitzung an, setzt ihr Cookie und öffnet die Einstellungen. */
export async function openSettingsPage(page: Page): Promise<E2ESession> {
  const port = process.env.E2E_PORT ?? "22175";
  const origin = `http://localhost:${port}`;
  const response = await page.context().request.post("/__test/session", { headers: { origin } });
  const body = await response.text();
  if (!response.ok()) throw new Error(`Testanmeldung fehlgeschlagen: ${String(response.status())} ${body}`);
  const cookie = response.headers()["set-cookie"]?.split(";", 1)[0];
  if (!cookie?.startsWith("__Host-aw_session=")) throw new Error("Die Testsitzung hat kein Cookie geliefert.");
  await page.context().addCookies([{ name: "__Host-aw_session", value: cookie.slice("__Host-aw_session=".length),
    url: `https://localhost:${port}`, secure: true, httpOnly: true, sameSite: "Lax" }]);
  const session = JSON.parse(body) as E2ESession;
  await page.goto(settingsPath(session));
  return session;
}
