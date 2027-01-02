import type { Page } from "@playwright/test";

const base = "/api/c/4567";

interface ApiResult<T> { status: number; body: T }

/** Führt einen API-Aufruf für den Testkanal aus und gibt Status samt Antwort zurück. */
export function call<T>(page: Page, method: string, path: string, body?: unknown): Promise<ApiResult<T>> {
  return page.evaluate(async ({ method, url, body }) => {
    const response = await fetch(url, { method, ...(body === undefined ? {} :
      { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
    const text = await response.text();
    let parsed: unknown = text;
    try { parsed = JSON.parse(text); } catch { /* kein JSON */ }
    return { status: response.status, body: parsed };
  }, { method, url: `${base}${path}`, body }) as Promise<ApiResult<T>>;
}

/** Wie `call`, mit Fehler bei einer abgelehnten Anfrage. */
export async function api<T>(page: Page, method: string, path: string, body: unknown = {}): Promise<T> {
  const result = await call<T>(page, method, path, method === "GET" ? undefined : body);
  if (result.status < 200 || result.status >= 300) {
    throw new Error(`${method} ${path}: ${String(result.status)} ${JSON.stringify(result.body)}`);
  }
  return result.body;
}
