import { speak, type VoiceOptions } from "./voice";

export type SpokenPart = Awaited<ReturnType<typeof speak>>;

/** Erzeugt alle Audios eines Alerts gleichzeitig unter einer gemeinsamen Frist.
 *  Was bis dahin nicht fertig ist, ist `null`. */
export async function speakParts(options: Omit<VoiceOptions, "text" | "timeoutMs" | "signal"> &
  { texts: string[]; timeoutMs: number }): Promise<SpokenPart[]> {
  const { texts, ...shared } = options;
  if (texts.length === 0) return [];
  const timeoutMs = Math.min(4_000, Math.max(1, Math.floor(options.timeoutMs) || 1));
  const deadline = new AbortController();
  const results: SpokenPart[] = texts.map(() => null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<void>((resolve) => {
    timer = setTimeout(() => { deadline.abort(); resolve(); }, timeoutMs);
  });
  const finished = Promise.all(texts.map(async (text, index) => {
    // Wirft ein Teil, bleiben die anderen.
    const spoken = await speak({ ...shared, text, timeoutMs, signal: deadline.signal }).catch(() => null);
    if (!deadline.signal.aborted) results[index] = spoken;
  }));
  try {
    await Promise.race([finished, expired]);
    return [...results];
  } finally { clearTimeout(timer); }
}
