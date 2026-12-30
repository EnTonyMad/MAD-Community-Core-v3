/**
 * A complete approved revision is entered through the existing protected publish command.
 * A JSON file is never itself authorization. Actual confirmation comes from the separate UI
 * control and the server still validates every localized section and current owner's Access.
 */
export function parseCharterRevisionImport(text: string, confirmed: boolean): Record<string, unknown> | null {
  if (!confirmed || typeof text !== 'string' || text.length === 0 || text.length > 1_000_000) return null;
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const row = value as Record<string, unknown>;
    const keys = ['revisionId', 'versionLabel', 'effectiveAt', 'sourceRef', 'title', 'summary', 'sections'];
    if (Object.keys(row).some(key => !keys.includes(key) && key !== 'confirmCritical')
      || keys.some(key => !Object.hasOwn(row, key))) return null;
    if ((row.effectiveAt !== null && (typeof row.effectiveAt !== 'string' || !row.effectiveAt.trim()))
      || !Array.isArray(row.sections) || row.sections.length === 0) return null;
    return { ...Object.fromEntries(keys.map(key => [key, row[key]])), confirmCritical: true };
  } catch { return null; }
}
