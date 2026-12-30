import { toast } from "./toast";

export interface CopyMessages {
  success: string;
  failure: string;
}

async function writeClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const input = document.createElement("textarea");
  input.value = text;
  input.setAttribute("readonly", "");
  input.style.position = "fixed";
  input.style.opacity = "0";
  document.body.appendChild(input);
  try {
    input.select();
    if (!document.execCommand("copy")) throw new Error("Clipboard fallback rejected the copy command.");
  } finally {
    input.remove();
    previous?.focus({ preventScroll: true });
  }
}

/**
 * Hands the text in as a promise, so the write starts right now. A Blob, because Chrome before 133 takes no string there.
 * Resolves to whether it worked and never throws.
 */
async function writeOnceLoaded(loading: Promise<string>): Promise<boolean> {
  try {
    if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") return false;
    const blob = loading.then((text) => new Blob([text], { type: "text/plain" }));
    // The browser may refuse without ever looking at it.
    blob.catch(() => undefined);
    await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]);
    return true;
  } catch { return false; }
}

/** Copies text, shows exactly one toast and never throws. Resolves to whether the copy worked. */
export async function copyText(text: string, messages: CopyMessages): Promise<boolean> {
  try {
    await writeClipboard(text);
  } catch {
    toast(messages.failure, "error");
    return false;
  }
  toast(messages.success);
  return true;
}

/**
 * Like `copyText` for text that is still loading. Call it directly in the click: Safari allows a write only then, not
 * after a request. Resolves to `null` without a toast if the text does not load; nothing is copied then.
 */
export async function copyLoadedText(loading: Promise<string>, messages: CopyMessages): Promise<boolean | null> {
  const writing = writeOnceLoaded(loading);
  let text: string;
  try { text = await loading; }
  catch { return null; }
  if (!(await writing)) return copyText(text, messages);
  toast(messages.success);
  return true;
}
