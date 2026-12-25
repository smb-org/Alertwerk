/** Unter 900 px steht das Detail über oder unter der Liste: nach einer Auswahl dorthin springen. */
export function revealStacked(element: () => Element | null | undefined): void {
  if (window.matchMedia("(max-width: 899px)").matches) {
    window.requestAnimationFrame(() => element()?.scrollIntoView({ block: "start" }));
  }
}
