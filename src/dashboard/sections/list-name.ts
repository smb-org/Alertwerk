/** Die Systemliste heißt am Server „blocklist“. */
export function shownListName(name: string): string {
  return name.toLowerCase() === "blocklist" ? "Sperrliste" : name;
}
