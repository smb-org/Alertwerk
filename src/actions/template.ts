export function renderActionTemplate(template: string,
  values: Record<string, string | number | null | undefined>,
  transformValue: (key: string, value: string) => string = (_key, value) => value): string {
  return template.replace(/\{([a-z_]+)\}/giu, (_match, rawKey: string) => {
    const key = rawKey.toLowerCase();
    const value = values[key];
    return value === null || value === undefined ? "" : transformValue(key, String(value));
  });
}
