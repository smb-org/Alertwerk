/**
 * Holt den Regel-Editor unter einer langen Liste in den sichtbaren Bereich und setzt den Fokus an seinen Kopf, damit
 * Tab dort weitergeht. Sind Kopf und „Wann?“ schon zu sehen, bleibt die Seite stehen.
 */
export function revealRuleEditor(): void {
  const editor = document.querySelector<HTMLElement>(".rule-editor");
  const head = editor?.querySelector<HTMLElement>(".satz-head");
  if (!editor || !head) return;
  // Dieselben Ränder wie beim Tastaturfokus: Kopf und Reiterleiste oben, Speichern-Leiste unten.
  const { scrollPaddingTop, scrollPaddingBottom } = getComputedStyle(document.documentElement);
  const top = head.getBoundingClientRect().top;
  const bottom = (editor.querySelector("#wann-heading") ?? head).getBoundingClientRect().bottom;
  if (top < parseFloat(scrollPaddingTop) || bottom > window.innerHeight - parseFloat(scrollPaddingBottom)) {
    editor.scrollIntoView({ behavior: "instant", block: "start" });
  }
  head.focus({ preventScroll: true });
}
