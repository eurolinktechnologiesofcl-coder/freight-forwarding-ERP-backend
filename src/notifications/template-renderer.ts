const PLACEHOLDER_REGEX = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;

export function renderTemplateString(
  template: string,
  variables: Record<string, string | number | boolean | null | undefined>,
): string {
  return template.replace(PLACEHOLDER_REGEX, (_match, key: string) => {
    if (!Object.prototype.hasOwnProperty.call(variables, key)) {
      return '';
    }
    const raw = variables[key];
    if (raw === null || raw === undefined) {
      return '';
    }
    return String(raw).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '');
  });
}

export function isValidEmailAddress(email: string | null | undefined): boolean {
  if (!email) {
    return false;
  }
  const trimmed = email.trim();
  if (trimmed.length === 0 || trimmed.length > 255) {
    return false;
  }
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed);
}
