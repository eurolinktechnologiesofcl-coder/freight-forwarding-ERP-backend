import { describe, expect, it } from 'vitest';
import {
  buildCustomerQuotationPdf,
  type CustomerQuotationPdfInput,
} from './quotation-pdf.util.js';
import { getDefaultQuotationTerms } from './quotation-format.util.js';

function baseInput(
  overrides: Partial<CustomerQuotationPdfInput> = {},
): CustomerQuotationPdfInput {
  return {
    quotationNo: 'QTN-2027-0001',
    versionNo: 1,
    status: 'APPROVED',
    quotationDate: '2027-01-01',
    validUntil: '2027-01-15',
    currencyCode: 'KWD',
    customerName: 'Al-Bader Trading Co.',
    customerAccountNo: 'CUS-0001',
    customerAddress: 'Kuwait City, Kuwait',
    contactPerson: 'Tariq Al-Bader',
    customerEmail: 'tariq@albader.kw',
    customerPhone: '+965 22001122',
    enquiryNo: 'ENQ-2027-0001',
    executive: 'Ahmed Sales',
    preparedBy: 'Super Administrator',
    mode: 'Sea FCL',
    originPort: 'INMAA - Chennai',
    destinationPort: 'KWKWI - Shuwaikh Port, Kuwait',
    incoterm: 'FOB - Free on Board',
    cargoDescription: '2 x 40ft HC',
    commodityDescription: 'Industrial Machinery',
    chargeableWeight: '24000 KG',
    weight: '24000 KG',
    packageCount: '12',
    courierCharges: null,
    subtotal: '1000.000',
    taxTotal: '50.000',
    grandTotal: '1050.000',
    termsAndConditions: 'Standard sea freight terms.',
    lines: [
      {
        lineNo: 1,
        chargeCode: 'FRT',
        description: 'Ocean Freight',
        basis: 'PER_CONTAINER',
        quantity: '2',
        unitPrice: '450.000',
        taxPercent: '5.00',
        taxAmount: '45.000',
        lineTotal: '945.000',
      },
      {
        lineNo: 2,
        chargeCode: 'EXW',
        description: 'Ex-Works Origin Pickup',
        basis: 'EX_WORKS',
        quantity: '1',
        unitPrice: '100.000',
        taxPercent: '5.00',
        taxAmount: '5.000',
        lineTotal: '105.000',
      },
    ],
    ...overrides,
  };
}

describe('buildCustomerQuotationPdf', () => {
  it('renders standard quotation with basis labels, totals, currency, and no internal margin/buying info', () => {
    const pdf = buildCustomerQuotationPdf(
      baseInput({
        lines: [
          {
            lineNo: 1,
            chargeCode: 'AIR',
            description: 'Air Freight',
            basis: 'PER_KG',
            quantity: '100',
            unitPrice: '1.500',
            taxPercent: '0',
            taxAmount: '0.000',
            lineTotal: '150.000',
          },
          {
            lineNo: 2,
            chargeCode: 'LCL',
            description: 'Consolidation',
            basis: 'PER_CBM',
            quantity: '5',
            unitPrice: '20.000',
            taxPercent: '0',
            taxAmount: '0.000',
            lineTotal: '100.000',
          },
          {
            lineNo: 3,
            chargeCode: 'DOC',
            description: 'Documentation',
            basis: 'LUMP_SUM',
            quantity: '1',
            unitPrice: '25.000',
            taxPercent: '0',
            taxAmount: '0.000',
            lineTotal: '25.000',
          },
          {
            lineNo: 4,
            chargeCode: 'SHP',
            description: 'Courier Handling',
            basis: 'PER_SHIPMENT',
            quantity: '1',
            unitPrice: '15.000',
            taxPercent: '0',
            taxAmount: '0.000',
            lineTotal: '15.000',
          },
          {
            lineNo: 5,
            chargeCode: 'FCL',
            description: 'Ocean Freight 40ft HC with a long description that wraps cleanly inside CHARGES',
            basis: 'PER_CONTAINER',
            quantity: '2',
            unitPrice: '500.000',
            taxPercent: '0',
            taxAmount: '0.000',
            lineTotal: '1000.000',
          },
          {
            lineNo: 6,
            chargeCode: 'EXW',
            description: 'Ex-Works Origin Pickup',
            basis: 'EX_WORKS',
            quantity: '1',
            unitPrice: '100.000',
            taxPercent: '0',
            taxAmount: '0.000',
            lineTotal: '100.000',
          },
        ],
        subtotal: '1390.000',
        taxTotal: '0.000',
        grandTotal: '1390.000',
      }),
    );

    const text = pdf.toString('latin1');
    expect(text).toContain('%PDF-1.4');
    expect(text).toContain('/Count 1');
    expect(text).toContain('Per KG');
    expect(text).toContain('Per CBM');
    expect(text).toContain('Lump Sum');
    expect(text).toContain('Per Shipment');
    expect(text).toContain('Per Container');
    expect(text).not.toContain('Per Conta...');
    expect(text).toContain('Ex-Works');
    expect(text).toContain('Subtotal: KWD 1390.000');
    expect(text).toContain('KWD 1390.000');
    expect(text).toContain('Page 1 of 1');
    expect(text).not.toContain('Buying');
    expect(text).not.toContain('Margin');
    expect(text).not.toContain('Profit');
  });

  it('continues >11 charge lines onto multiple pages, repeats table header, and prints totals once', () => {
    const manyLines = Array.from({ length: 28 }, (_, idx) => ({
      lineNo: idx + 1,
      chargeCode: `CHG${idx + 1}`,
      description: `Charge Line Description Item ${idx + 1}`,
      basis: idx % 2 === 0 ? 'PER_CONTAINER' : 'EX_WORKS',
      quantity: '1',
      unitPrice: '10.000',
      taxPercent: '0',
      taxAmount: '0.000',
      lineTotal: '10.000',
    }));

    const pdf = buildCustomerQuotationPdf(
      baseInput({
        lines: manyLines,
        subtotal: '280.000',
        taxTotal: '0.000',
        grandTotal: '280.000',
      }),
    );
    const text = pdf.toString('latin1');

    // Must span multiple pages
    expect(text).not.toContain('/Count 1 ');
    expect(text).toContain('Page 1 of 2');
    expect(text).toContain('Page 2 of 2');

    // Every single one of the 28 lines must appear
    for (let i = 1; i <= 28; i++) {
      expect(text).toContain(`CHG${i} - Charge Line Description Item ${i}`);
    }

    // Table header repeated on continuation page
    const headerMatches = text.match(/\(CHARGES\) Tj/g) ?? [];
    expect(headerMatches.length).toBeGreaterThanOrEqual(2);

    // Full basis labels preserved across pages
    expect(text).toContain('Per Container');
    expect(text).not.toContain('Per Conta...');
    expect(text).toContain('Ex-Works');

    // Grand total printed once after final line
    const totalMatches = text.match(/\(KWD 280\.000\) Tj/g) ?? [];
    expect(totalMatches.length).toBe(1);
  });

  it('wraps long Terms & Conditions (>8 lines and >98 chars) across pages without truncation', () => {
    const longParagraph =
      'CLAUSE_START_98_CHARS_PLUS: All sea and air freight quotations are strictly subject to carrier space availability, equipment release at origin, customs inspection schedules at destination port, and standard international forwarding liability limits. CLAUSE_END_TOKEN.';
    const multiLineTerms = [
      longParagraph,
      ...Array.from(
        { length: 24 },
        (_, i) => `Term Line ${i + 1}: Detailed legal condition number ${i + 1} applies to this shipment.`,
      ),
      'FINAL_CLAUSE_MARKER_PRESENT',
    ].join('\n');

    const pdf = buildCustomerQuotationPdf(
      baseInput({
        termsAndConditions: multiLineTerms,
      }),
    );
    const text = pdf.toString('latin1');

    expect(text).toContain('CLAUSE_START_98_CHARS_PLUS:');
    expect(text).toContain('CLAUSE_END_TOKEN.');
    expect(text).toContain('Term Line 24:');
    expect(text).toContain('FINAL_CLAUSE_MARKER_PRESENT');
    expect(text).toContain('TERMS & CONDITIONS \\(Continued\\)');
    expect(text).toContain('Page 2 of 2');
  });

  it('supports header-only Courier quotations without itemized lines', () => {
    const pdf = buildCustomerQuotationPdf(
      baseInput({
        mode: 'Air Courier',
        lines: [],
        courierCharges: '125.000',
        subtotal: '125.000',
        taxTotal: '0.000',
        grandTotal: '125.000',
      }),
    );
    const text = pdf.toString('latin1');

    expect(text).toContain('Air Courier');
    expect(text).toContain('COURIER CHARGES');
    expect(text).toContain('Lump Sum');
    expect(text).toContain('KWD 125.000');
  });

  it('omits ENQUIRY NO row from the customer quotation PDF', () => {
    const pdf = buildCustomerQuotationPdf(baseInput());
    const text = pdf.toString('latin1');

    expect(text).not.toContain('ENQUIRY NO');
    expect(text).not.toContain('ENQ-2027-0001');
    expect(text).toContain('QUOTATION NO');
    expect(text).toContain('ACCOUNT NO');
  });

  it('renders complete Sea Freight, Air Freight (1:6), and Courier (1:5) client terms without truncation', () => {
    const seaPdf = buildCustomerQuotationPdf(
      baseInput({
        mode: 'Sea LCL',
        termsAndConditions: getDefaultQuotationTerms('SEA', 'LCL'),
      }),
    ).toString('latin1');
    expect(seaPdf).toContain('1. Subject to local charges and agent handling fee.');
    expect(seaPdf).toContain('13. Payment terms: On arrival of cargo.');

    const airPdf = buildCustomerQuotationPdf(
      baseInput({
        mode: 'Air Freight',
        termsAndConditions: getDefaultQuotationTerms('AIR', 'AIR_CARGO'),
      }),
    ).toString('latin1');
    expect(airPdf).toContain('4. Air freight volume ratio: 1:6 \\(1 CBM = 167 KG\\).');
    expect(airPdf).toContain('14. Shipper/consignee must provide all necessary shipment documents.');

    const courierPdf = buildCustomerQuotationPdf(
      baseInput({
        mode: 'Air Courier',
        termsAndConditions: getDefaultQuotationTerms('AIR', 'COURIER'),
      }),
    ).toString('latin1');
    expect(courierPdf).toContain('4. Air Freight is calculated based on a volume ratio of 1:5 \\(1 CBM = 200 KG\\).');
    expect(courierPdf).toContain('14. Shipper/consignee must provide all necessary shipment documents.');
  });
});
