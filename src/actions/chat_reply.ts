import { GIFT_RECIPIENT_FALLBACK } from "../shared/gift-recipient";
import { capCharacters, hasUrlOrDomain, matchesBlockTerms, normalizePolicyText, startsWithChatCommand } from "../text-policy";
import { renderActionTemplate } from "./template";

export function renderChatReply(template: string, placeholders: Record<string, string | number | null>,
  blocked: boolean): string {
  const values: Record<string, string | number | null | undefined> = {
    ...placeholders, ...(blocked ? { name: "", message: "", args: "", command: "" } : {})
  };
  return renderActionTemplate(template, values).replace(/[\t\n\r ]+/gu, " ").replace(/\s+([,.:;?])/gu, "$1").trim();
}

export function renderSafeChatReply(template: string, placeholders: Record<string, string | number | null>,
  blocked: boolean, blockTerms: string[], maxChars = 200): string | null {
  const values = { ...placeholders };
  if (blocked) {
    values.name = "";
    values.login = "";
    values.user_name = "";
    values.message = "";
    values.args = "";
    values.command = "";
  } else {
    values.message = capCharacters(normalizePolicyText(String(values.message ?? "")), 200);
    values.args = capCharacters(normalizePolicyText(String(values.args ?? "")), 200);
  }
  const recipient = normalizePolicyText(String(values.recipient ?? ""));
  if (recipient && (blocked || hasUrlOrDomain(recipient) || matchesBlockTerms(recipient, blockTerms))) {
    values.recipient = GIFT_RECIPIENT_FALLBACK;
  }
  const limit = Math.min(1_900, Math.max(1, Number.isSafeInteger(maxChars) ? maxChars : 200));
  const render = (source: Record<string, string | number | null>): string | null => {
    const text = capCharacters(normalizePolicyText(renderChatReply(template, source, blocked)), limit);
    if (!text || startsWithChatCommand(text) || hasUrlOrDomain(text) || matchesBlockTerms(text, blockTerms)) return null;
    return text;
  };
  return render(values);
}

export function capChatReply(text: string, maxChars = 200): string {
  const limit = Math.min(300, Math.max(1, Number.isSafeInteger(maxChars) ? maxChars : 200));
  return Array.from(text).slice(0, limit).join("");
}
