export interface E2ESession {
  settings: string;
}

export function settingsPath(session: E2ESession): string {
  return session.settings;
}

export function channelPickerPath(): string {
  return "/channels";
}
