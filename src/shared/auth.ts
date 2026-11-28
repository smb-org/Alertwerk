export function isConfiguredSuperAdmin(userId: string, configuredIds: string | undefined): boolean {
  if (!configuredIds) return false;
  return configuredIds.split(",").some((id) => id.trim() === userId);
}
