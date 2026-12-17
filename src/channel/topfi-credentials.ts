import { isRecord, parseJson, readGeneration } from "./helpers";

export interface TopfiCredentialReader {
  readKv(key: string): string | null;
}

/** What the changing functions need of a channel. */
export interface TopfiCredentialContext extends TopfiCredentialReader {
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
 * Whether Topfi was withdrawn from an event that started with this credential version: the delegation is off, or
 * credentials were removed since. A removal counts for every version stored up to then, also for one that had been
 * replaced before, and it outlasts a new setup. Without a later removal, replaced credentials do not count.
 */
export function topfiWithdrawn(context: TopfiCredentialReader, credentialVersion: unknown): boolean {
  return !topfiDelegationEnabled(context.readKv("topfi")) || typeof credentialVersion === "number" &&
    credentialVersion <= readGeneration(context.readKv("topfi_secret_removed_version"));
}

/** Rises with every switch of the delegation. A status answer counts only for the generation it was asked in. */
export function topfiSwitchGeneration(context: TopfiCredentialReader): number {
  return readGeneration(context.readKv("topfi_switch_generation"));
}

/** The last status describes Topfi with or without the widget, so it does not outlive the switch. */
export function recordTopfiSwitch(context: Omit<TopfiCredentialContext, "transaction">): void {
  context.writeKv("topfi_last", "null");
  context.writeKv("topfi_switch_generation", String(topfiSwitchGeneration(context) + 1));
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
    const version = readGeneration(context.readKv("topfi_secret_version"));
    context.writeKv("topfi_secret", "null");
    context.writeKv("topfi_secret_removed_version", String(version));
    context.writeKv("topfi_secret_version", String(version + 1));
    if (isRecord(settings)) context.writeKv("topfi", JSON.stringify({ ...settings, enabled: false }));
    for (const key of ["topfi_last", "topfi_warning", "topfi_check_requested"]) context.writeKv(key, "null");
    context.writeKv("topfi_overlay_config_version",
      String(readGeneration(context.readKv("topfi_overlay_config_version")) + 1));
  });
  return true;
}
