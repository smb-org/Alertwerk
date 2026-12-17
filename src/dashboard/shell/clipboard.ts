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
