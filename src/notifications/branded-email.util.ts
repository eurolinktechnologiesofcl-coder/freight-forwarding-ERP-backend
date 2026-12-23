function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Wraps a plain-text notification body in an Apex Global Logistics branded HTML layout.
 * Automatically formats `Label : Value` lines as a structured key-value table.
 */
export function buildBrandedHtmlEmail(subject: string, body: string): string {
  const lines = body.split(/\r?\n/);
  const blocks: string[] = [];
  let tableRows: Array<{ label: string; value: string }> = [];

  const flushTable = () => {
    if (tableRows.length === 0) return;
    const rowsHtml = tableRows
      .map(
        (r) =>
          `<tr>` +
          `<td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;font-size:13px;font-weight:600;color:#475569;width:36%;vertical-align:top;">${escapeHtml(r.label)}</td>` +
          `<td style="padding:8px 12px;border-bottom:1px solid #e2e8f0;font-size:13px;color:#0f172a;vertical-align:top;">${escapeHtml(r.value || '—')}</td>` +
          `</tr>`,
      )
      .join('');
    blocks.push(
      `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:14px 0;border:1px solid #e2e8f0;border-radius:8px;border-collapse:collapse;background:#f8fafc;">${rowsHtml}</table>`,
    );
    tableRows = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || /^---.*---$/.test(trimmed)) {
      flushTable();
      if (/^---.*---$/.test(trimmed)) {
        const heading = trimmed.replace(/^-+\s*|\s*-+$/g, '');
        if (heading) {
          blocks.push(
            `<p style="margin:16px 0 6px;font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:#ff6600;">${escapeHtml(heading)}</p>`,
          );
        }
      }
      continue;
    }

    const kvMatch = rawLine.match(/^([A-Za-z0-9 /&().-]+?)\s{2,}:\s*(.*)$/);
    if (kvMatch) {
      tableRows.push({ label: kvMatch[1].trim(), value: kvMatch[2].trim() });
      continue;
    }

    flushTable();
    blocks.push(
      `<p style="margin:0 0 10px;font-size:14px;line-height:1.55;color:#1e293b;">${escapeHtml(trimmed)}</p>`,
    );
  }
  flushTable();

  return [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>',
    '<body style="margin:0;padding:0;background-color:#f1f5f9;font-family:Arial,Helvetica,sans-serif;">',
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f1f5f9;padding:24px 12px;">',
    '<tr><td align="center">',
    '<table role="presentation" width="620" cellpadding="0" cellspacing="0" style="max-width:620px;width:100%;background-color:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e2e8f0;">',
    '<tr><td style="background-color:#0d1b2a;padding:20px 24px;border-bottom:4px solid #ff6600;">',
    '<div style="font-size:18px;font-weight:700;letter-spacing:0.04em;color:#ffffff;">APEX GLOBAL LOGISTICS</div>',
    `<div style="margin-top:4px;font-size:12px;color:#cbd5e1;">${escapeHtml(subject)}</div>`,
    '</td></tr>',
    `<tr><td style="padding:24px;">${blocks.join('')}</td></tr>`,
    '<tr><td style="background-color:#f8fafc;padding:14px 24px;border-top:1px solid #e2e8f0;font-size:11.5px;color:#64748b;">',
    'Apex Global Logistics &middot; Freight Management',
    '</td></tr>',
    '</table>',
    '</td></tr></table></body></html>',
  ].join('');
}
