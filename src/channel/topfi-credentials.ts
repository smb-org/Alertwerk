import { isRecord, parseJson, readGeneration } from "./helpers";

/** What these functions need of a channel. */
export interface TopfiCredentialContext {
  readKv(key: string): string | null;
  writeKv(key: string, value: string): void;
  transaction(run: () => void): void;
}

export function topfiDelegationEnabled(storedSettings: string | null): boolean {
  const settings = parseJson(storedSettings);
  return isRecord(settings) && settings.enabled === true;
}

export function hasStoredTopfiSecret(storedSecret: string | null): boolean {
  return isRecord(parseJson(storedSecret));
}

/**
 * Forgets the Topfi credentials and switches the delegation off, all at once. The credential version only ever rises:
 * events that carry an older one can tell that their credentials are gone, even after a new setup.
 * Without credentials and with the delegation off there is nothing to do, so a repeated call changes nothing.
 */
export function removeTopfiCredentials(context: TopfiCredentialContext): boolean {
  if (!hasStoredTopfiSecret(context.readKv("topfi_secret")) &&
      !topfiDelegationEnabled(context.readKv("topfi"))) return false;
  context.transaction(() => {
    const settings = parseJson(context.readKv("topfi"));
    context.writeKv("topfi_secret", "null");
    context.writeKv("topfi_secret_version", String(readGeneration(context.readKv("topfi_secret_version")) + 1));
    if (isRecord(settings)) context.writeKv("topfi", JSON.stringify({ ...settings, enabled: false }));
    for (const key of ["topfi_last", "topfi_warning", "topfi_check_requested"]) context.writeKv(key, "null");
    context.writeKv("topfi_overlay_config_version",
      String(readGeneration(context.readKv("topfi_overlay_config_version")) + 1));
  });
  return true;
}
