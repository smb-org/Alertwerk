export function liveLabel(since: number): string {
  const date = new Date(since);
  const sameDay = date.toDateString() === new Date().toDateString();
  return new Intl.DateTimeFormat("de-DE", sameDay ? { hour: "2-digit", minute: "2-digit" }
    : { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(date);
}
