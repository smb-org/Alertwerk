/** Beim Aufruf gelesen, nicht beim Laden: So lässt sich das System in Tests setzen. */
export function isMac(): boolean {
  return /Mac/u.test(navigator.platform);
}

/** Die Tasten, die eine gewählte Ebene löschen. Am Mac zählt die Rücktaste mit: MacBooks haben keine eigene Entf-Taste. */
export function deleteKeys(): string[] {
  return isMac() ? ["Delete", "Backspace"] : ["Delete"];
}
