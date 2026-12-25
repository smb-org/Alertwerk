export interface E2ESession {
  settings: string;
}

/** Die Specs gehen von den Regeln aus, nicht von der Startansicht „Pult“. */
export function settingsPath(session: E2ESession): string {
  return `${session.settings}#regeln`;
}

export function channelPickerPath(): string {
  return "/channels";
}
