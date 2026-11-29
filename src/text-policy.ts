const URL_OR_DOMAIN = /(?:https?:\/\/|www\.)\S+|(?:[\p{L}\p{N}-]+\.)+[a-z]{2,}(?::\d+)?(?:\/\S*)?/iu;

export function normalizePolicyText(value: string): string {
  return value.normalize("NFKC").replace(/[\p{Cf}\p{Cc}]/gu, "").replace(/[<>&]/gu, "")
    .replace(/\s+/gu, " ").trim();
}

export function hasUrlOrDomain(value: string): boolean {
  return URL_OR_DOMAIN.test(normalizePolicyText(value));
}

export function matchesBlockTerms(value: string, terms: string[]): boolean {
  const normalized = normalizePolicyText(value).toLocaleLowerCase("de-DE");
  return terms.some((term) => {
    const needle = normalizePolicyText(term).toLocaleLowerCase("de-DE");
    return needle !== "" && normalized.includes(needle);
  });
}

export function startsWithChatCommand(value: string): boolean {
  return /^[!/.]/u.test(normalizePolicyText(value));
}

export function isSafeMessage(value: string, terms: string[]): boolean {
  const normalized = normalizePolicyText(value);
  return normalized.length > 0 && !hasUrlOrDomain(normalized) && !matchesBlockTerms(normalized, terms);
}

export function capCharacters(value: string, limit: number): string {
  return Array.from(value).slice(0, Math.max(0, limit)).join("");
}
