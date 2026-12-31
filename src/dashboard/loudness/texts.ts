const videos = (count: number): string => count === 1 ? "1 Video" : `${String(count)} Videos`;

/** Message after a run that the button of the library started; empty if there is nothing to tell. */
export function summaryText({ measured, unreadable, failed }: { measured: number; unreadable: number; failed: number }): string {
  const parts: string[] = [];
  if (measured > 0) {
    parts.push(`${videos(measured)} gemessen${unreadable > 0 ? `, ${String(unreadable)} nicht messbar` : ""}.`);
  } else if (unreadable > 0) parts.push(`${videos(unreadable)} nicht messbar.`);
  if (failed > 0) parts.push(`${videos(failed)} ${failed === 1 ? "konnte" : "konnten"} nicht gemessen werden.`);
  return parts.join(" ");
}

export const unmeasuredText = (count: number): string => `${videos(count)} noch nicht gemessen`;
export const progressText = (current: number, total: number): string =>
  `Lautstärke wird gemessen: ${String(current)} von ${String(total)}`;
