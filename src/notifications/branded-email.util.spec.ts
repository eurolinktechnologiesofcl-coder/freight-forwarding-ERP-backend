import { describe, expect, it } from 'vitest';
import { buildBrandedHtmlEmail } from './branded-email.util.js';

describe('buildBrandedHtmlEmail', () => {
  it('renders Apex Global header, structured table rows, and escapes HTML', () => {
    const html = buildBrandedHtmlEmail(
      'New Lead <LD-1>',
      [
        'Dear Partner,',
        '--- SHIPMENT DETAILS ---',
        'Customer            : Acme & Co',
        'Route               : INNSA -> KWKWI',
        'Best regards,',
      ].join('\n'),
    );

    expect(html).toContain('APEX GLOBAL LOGISTICS');
    expect(html).toContain('New Lead &lt;LD-1&gt;');
    expect(html).toContain('SHIPMENT DETAILS');
    expect(html).toContain('Acme &amp; Co');
    expect(html).toContain('<table');
  });
});
