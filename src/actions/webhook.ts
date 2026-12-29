import { GIFT_RECIPIENT_FALLBACK } from "../shared/gift-recipient";
import { capCharacters, hasUrlOrDomain, matchesBlockTerms, normalizePolicyText } from "../text-policy";
import { renderActionTemplate } from "./template";

export interface DiscordWebhookPayload { content: string; allowed_mentions: { parse: string[] } }

const VIEWER_PLACEHOLDERS = new Set(["name", "login", "user_name", "recipient", "message", "args", "command"]);

export function validateDiscordWebhookUrl(value: string): boolean {
  if (typeof value !== "string" || value.length > 2_048) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && ["discord.com", "discordapp.com"].includes(url.hostname) &&
      (url.port === "" || url.port === "443") && !url.username && !url.password && !url.search && !url.hash &&
      /^\/api\/webhooks\/[0-9]+\/[A-Za-z0-9_-]+$/u.test(url.pathname);
  } catch { return false; }
}

export function buildDiscordPayload(content: string): DiscordWebhookPayload {
  return { content: Array.from(content).slice(0, 1_900).join(""), allowed_mentions: { parse: [] } };
}

export function renderDiscordWebhookTemplate(template: string, placeholders: Record<string, string | number | null>,
  blocked: boolean, blockTerms: string[]): string | null {
  let rejectedViewerText = false;
  const content = renderActionTemplate(template, placeholders, (key, value) => {
    if (!VIEWER_PLACEHOLDERS.has(key)) return value;
    // Der Beschenkte hinterlässt keine Lücke: Statt eines gesperrten Werts steht der Ausweichtext.
    const fallback = key === "recipient" && value.trim() ? GIFT_RECIPIENT_FALLBACK : "";
    if (blocked || !value.trim()) return fallback;
    const safe = capCharacters(normalizePolicyText(value), 1_900);
    if (hasUrlOrDomain(safe) || matchesBlockTerms(safe, blockTerms)) {
      if (!fallback) rejectedViewerText = true;
      return fallback;
    }
    return safe;
  });
  const normalized = content.replace(/[\t\n\r ]+/gu, " ").replace(/\s+([,.:;?])/gu, "$1").trim();
  if (rejectedViewerText || !normalized) return null;
  return Array.from(normalized).slice(0, 1_900).join("");
}

export async function sendDiscordWebhook(url: string, content: string, fetcher: typeof fetch = fetch,
  timeoutMs = 3_000):
Promise<{ state: "done" | "failed" | "unknown"; status?: number }> {
  if (!validateDiscordWebhookUrl(url)) return { state: "failed" };
  try {
    const response = await fetcher(url, {
      method: "POST", redirect: "manual", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(buildDiscordPayload(content)),
      signal: AbortSignal.timeout(Math.min(3_000, Math.max(1, timeoutMs)))
    });
    return response.status >= 200 && response.status < 300
      ? { state: "done", status: response.status } : { state: "failed", status: response.status };
  } catch { return { state: "unknown" }; }
}
