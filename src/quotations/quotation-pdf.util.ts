import {
  APEX_LOGO_BBOX,
  buildApexLogoPdfObjects,
} from './apex-logo-pdf.util.js';
import { formatRateBasisLabel } from './quotation-format.util.js';

export interface CustomerQuotationPdfInput {
  quotationNo: string;
  versionNo: number;
  status: string;
  quotationDate: string;
  validUntil: string;
  currencyCode: string;
  customerName: string;
  customerAccountNo?: string;
  customerAddress?: string;
  contactPerson: string;
  customerEmail: string;
  customerPhone: string;
  enquiryNo: string;
  executive?: string;
  preparedBy?: string;
  mode: string;
  originPort: string;
  destinationPort: string;
  incoterm: string;
  cargoDescription: string;
  commodityDescription?: string;
  chargeableWeight?: string;
  weight?: string;
  packageCount?: string;
  courierCharges?: string | null;
  subtotal: string;
  taxTotal: string;
  grandTotal: string;
  termsAndConditions?: string | null;
  lines: Array<{
    lineNo: number;
    chargeCode: string;
    description: string;
    basis?: string | null;
    quantity: string;
    unitPrice: string;
    taxPercent: string;
    taxAmount: string;
    lineTotal: string;
  }>;
}

function escapePdfText(text: string): string {
  return text
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function truncateText(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(0, maxLen - 3))}...`;
}

function integerToWords(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return 'ZERO';
  const ones = [
    '',
    'ONE',
    'TWO',
    'THREE',
    'FOUR',
    'FIVE',
    'SIX',
    'SEVEN',
    'EIGHT',
    'NINE',
    'TEN',
    'ELEVEN',
    'TWELVE',
    'THIRTEEN',
    'FOURTEEN',
    'FIFTEEN',
    'SIXTEEN',
    'SEVENTEEN',
    'EIGHTEEN',
    'NINETEEN',
  ];
  const tens = [
    '',
    '',
    'TWENTY',
    'THIRTY',
    'FORTY',
    'FIFTY',
    'SIXTY',
    'SEVENTY',
    'EIGHTY',
    'NINETY',
  ];

  const underThousand = (num: number): string => {
    const parts: string[] = [];
    if (num >= 100) {
      parts.push(`${ones[Math.floor(num / 100)]} HUNDRED`);
      num %= 100;
    }
    if (num >= 20) {
      const t = tens[Math.floor(num / 10)];
      const o = ones[num % 10];
      parts.push(o ? `${t}-${o}` : t);
    } else if (num > 0) {
      parts.push(ones[num]);
    }
    return parts.join(' ');
  };

  const scales = ['', 'THOUSAND', 'MILLION', 'BILLION'];
  let remaining = Math.floor(n);
  let scaleIdx = 0;
  const chunks: string[] = [];
  while (remaining > 0 && scaleIdx < scales.length) {
    const chunk = remaining % 1000;
    if (chunk > 0) {
      const words = underThousand(chunk);
      chunks.unshift(scales[scaleIdx] ? `${words} ${scales[scaleIdx]}` : words);
    }
    remaining = Math.floor(remaining / 1000);
    scaleIdx++;
  }
  return chunks.join(' ');
}

function formatTotalInWords(amountStr: string): string {
  const num = Number.parseFloat(amountStr);
  if (!Number.isFinite(num) || num <= 0) return 'ZERO ONLY';
  const whole = Math.floor(num);
  const decimals = Math.round((num - whole) * 100);
  if (decimals > 0) {
    return `${integerToWords(whole)} AND ${decimals}/100 ONLY`;
  }
  return `${integerToWords(whole)} ONLY`;
}

/**
 * Generates a customer-facing Quotation PDF (PDF 1.4, Type1 Helvetica)
 * following the Apex Global Logistics company document template.
 * Intentionally excludes buying rates, vendor details, costing sheets, and margins.
 */
export function buildCustomerQuotationPdf(
  data: CustomerQuotationPdfInput,
): Buffer {
  const commands: string[] = [];
  const pageWidth = 595; // A4 width in pt
  const marginX = 36;
  const contentWidth = pageWidth - marginX * 2; // 523

  const drawText = (
    text: string,
    x: number,
    yPos: number,
    size = 9,
    bold = false,
    r = 0.08,
    g = 0.09,
    b = 0.12,
  ) => {
    const font = bold ? '/F2' : '/F1';
    commands.push(
      `BT ${r.toFixed(2)} ${g.toFixed(2)} ${b.toFixed(2)} rg ${font} ${size} Tf 1 0 0 1 ${x.toFixed(1)} ${yPos.toFixed(1)} Tm (${escapePdfText(text)}) Tj ET`,
    );
  };

  const drawRect = (x: number, yBottom: number, w: number, h: number) => {
    commands.push(
      `0.7 w 0.25 0.28 0.33 RG ${x.toFixed(1)} ${yBottom.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re S`,
    );
  };

  const drawLine = (x1: number, y1: number, x2: number, y2: number) => {
    commands.push(
      `0.6 w 0.25 0.28 0.33 RG ${x1.toFixed(1)} ${y1.toFixed(1)} m ${x2.toFixed(1)} ${y2.toFixed(1)} l S`,
    );
  };

  // Header: Vector Apex Global Logistics Logo (top-left)
  const headerLogoTargetW = 128;
  const headerScale = headerLogoTargetW / APEX_LOGO_BBOX.width;
  const headerTx = marginX - APEX_LOGO_BBOX.minX * headerScale;
  const headerTy = 746 - APEX_LOGO_BBOX.minY * headerScale;
  commands.push(
    `q ${headerScale.toFixed(6)} 0 0 ${headerScale.toFixed(6)} ${headerTx.toFixed(2)} ${headerTy.toFixed(2)} cm /ApexLogo Do Q`,
  );

  drawText('QUOTATION', 252, 756, 15, true, 0.05, 0.11, 0.17);

  const rx = 388;
  drawText('APEX GLOBAL LOGISTICS', rx, 804, 10, true);
  drawText('Office#5, Floor 5, Arbeed Gallery', rx, 792, 8);
  drawText('Habib Munawer Street', rx, 782, 8);
  drawText('Farwaniya - Kuwait', rx, 772, 8);
  drawText('Tel: +965 55404634', rx, 762, 8);
  drawText('email: info.kw@apexfls.com', rx, 752, 8);

  // Row 1: Customer "To," box (left) & Quotation metadata table (right)
  const row1Top = 738;
  const row1Height = 105;
  const leftBoxW = 258;
  const rightBoxX = marginX + leftBoxW + 8;
  const rightBoxW = contentWidth - leftBoxW - 8;

  drawRect(marginX, row1Top - row1Height, leftBoxW, row1Height);
  drawText('To,', marginX + 8, row1Top - 14, 8.5);
  drawText(
    truncateText(data.customerName || 'Customer', 40),
    marginX + 8,
    row1Top - 27,
    9,
    true,
  );
  if (data.customerAddress) {
    drawText(
      truncateText(data.customerAddress, 44),
      marginX + 8,
      row1Top - 40,
      8,
    );
  }
  if (data.contactPerson) {
    drawText(
      `ATTN: ${truncateText(data.contactPerson, 36)}`,
      marginX + 8,
      row1Top - 54,
      8,
    );
  }
  if (data.customerPhone) {
    drawText(
      `TEL: ${truncateText(data.customerPhone, 40)}`,
      marginX + 8,
      row1Top - 68,
      7.5,
      true,
    );
  }
  if (data.customerEmail) {
    drawText(
      `EMAIL: ${truncateText(data.customerEmail, 48)}`,
      marginX + 8,
      data.customerPhone ? row1Top - 80 : row1Top - 68,
      7.5,
      true,
    );
  }

  // Right metadata table (7 rows x 15pt = 105pt)
  drawRect(rightBoxX, row1Top - row1Height, rightBoxW, row1Height);
  const metaSplitX = rightBoxX + 96;
  drawLine(metaSplitX, row1Top, metaSplitX, row1Top - row1Height);
  const metaRows: Array<[string, string, boolean]> = [
    ['QUOTATION NO', `${data.quotationNo} (v${data.versionNo})`, true],
    ['QUOTATION DATE', data.quotationDate, false],
    ['VALID UNTIL', data.validUntil, false],
    ['EXECUTIVE', truncateText(data.executive || '-', 24), false],
    ['ENQUIRY NO', truncateText(data.enquiryNo || '-', 24), false],
    ['ACCOUNT NO', truncateText(data.customerAccountNo || '-', 24), false],
    ['PREPARED BY', truncateText(data.preparedBy || '-', 24), false],
  ];
  metaRows.forEach(([label, val, isBold], idx) => {
    const rowY = row1Top - (idx + 1) * 15;
    if (idx < metaRows.length - 1) {
      drawLine(rightBoxX, rowY, rightBoxX + rightBoxW, rowY);
    }
    drawText(label, rightBoxX + 6, rowY + 4.5, 7.5, true);
    drawText(val, metaSplitX + 6, rowY + 4.5, 8, isBold);
  });

  // Row 2: Shipment & Cargo Details Box
  const row2Top = row1Top - row1Height - 8;
  const row2Height = 110;
  drawRect(marginX, row2Top - row2Height, contentWidth, row2Height);

  const c1LabelX = marginX + 8;
  const c1ValX = marginX + 82;
  const c2LabelX = marginX + 290;
  const c2ValX = marginX + 388;

  const leftDetails: Array<[string, string]> = [
    ['Origin:', truncateText(data.originPort || '-', 34)],
    ['Discharge:', truncateText(data.destinationPort || '-', 34)],
    ['Mode:', truncateText(data.mode || '-', 34)],
    ['Incoterms:', truncateText(data.incoterm || '-', 34)],
    ['Commodity:', truncateText(data.commodityDescription || '-', 34)],
    ['Cargo:', truncateText(data.cargoDescription || '-', 34)],
  ];
  leftDetails.forEach(([lbl, val], idx) => {
    const yLine = row2Top - 16 - idx * 15;
    drawText(lbl, c1LabelX, yLine, 8, true);
    drawText(val, c1ValX, yLine, 8);
  });

  const rightDetails: Array<[string, string]> = [
    ['Chargable Weight:', truncateText(data.chargeableWeight || '-', 22)],
    ['Gross Weight:', truncateText(data.weight || '-', 22)],
    ['Number Of Pkg:', truncateText(data.packageCount || '-', 22)],
    ['Executive:', truncateText(data.executive || '-', 22)],
  ];
  rightDetails.forEach(([lbl, val], idx) => {
    const yLine = row2Top - 16 - idx * 15;
    drawText(lbl, c2LabelX, yLine, 8, true);
    drawText(val, c2ValX, yLine, 8);
  });

  // Row 3: Charges Table Box
  const tableTop = row2Top - row2Height - 10;
  const tableHeight = 200;
  const headerH = 20;
  drawRect(marginX, tableTop - tableHeight, contentWidth, tableHeight);
  drawLine(marginX, tableTop - headerH, marginX + contentWidth, tableTop - headerH);

  const colBasisX = marginX + 250;
  const colQtyX = marginX + 315;
  const colRateX = marginX + 365;
  const colAmtX = marginX + 440;

  drawLine(colBasisX, tableTop, colBasisX, tableTop - tableHeight);
  drawLine(colQtyX, tableTop, colQtyX, tableTop - tableHeight);
  drawLine(colRateX, tableTop, colRateX, tableTop - tableHeight);
  drawLine(colAmtX, tableTop, colAmtX, tableTop - tableHeight);

  drawText('CHARGES', marginX + 8, tableTop - 14, 8, true);
  drawText('BASIS', colBasisX + 8, tableTop - 14, 8, true);
  drawText('QTY', colQtyX + 8, tableTop - 14, 8, true);
  drawText('RATE', colRateX + 8, tableTop - 14, 8, true);
  drawText(`AMOUNT ${data.currencyCode}`, colAmtX + 6, tableTop - 14, 8, true);

  let rowY = tableTop - headerH - 15;
  if (data.lines.length > 0) {
    const maxLines = Math.min(data.lines.length, 11);
    for (let i = 0; i < maxLines; i++) {
      const line = data.lines[i];
      const label = line.description
        ? `${line.chargeCode ? `${line.chargeCode} - ` : ''}${line.description}`
        : line.chargeCode;
      drawText(truncateText(label, 42), marginX + 8, rowY, 8);
      drawText(
        truncateText(formatRateBasisLabel(line.basis), 12),
        colBasisX + 8,
        rowY,
        8,
      );
      drawText(line.quantity, colQtyX + 8, rowY, 8);
      drawText(line.unitPrice, colRateX + 8, rowY, 8);
      drawText(line.lineTotal, colAmtX + 8, rowY, 8);
      rowY -= 15;
    }
  } else if (data.courierCharges !== null && data.courierCharges !== undefined) {
    drawText('COURIER CHARGES', marginX + 8, rowY, 8);
    drawText('Lump Sum', colBasisX + 8, rowY, 8);
    drawText('1', colQtyX + 8, rowY, 8);
    drawText(data.courierCharges, colRateX + 8, rowY, 8);
    drawText(data.courierCharges, colAmtX + 8, rowY, 8);
  } else {
    drawText('No charge lines specified', marginX + 8, rowY, 8, false, 0.45, 0.48, 0.54);
  }

  // Total Row Box
  const totalTop = tableTop - tableHeight - 6;
  const totalH = 22;
  drawRect(marginX, totalTop - totalH, contentWidth, totalH);
  drawText(
    `Total : ${truncateText(formatTotalInWords(data.grandTotal), 64)}`,
    marginX + 8,
    totalTop - 15,
    8.5,
    true,
  );
  drawText(
    `${data.currencyCode} ${data.grandTotal}`,
    colAmtX + 6,
    totalTop - 15,
    8.5,
    true,
  );

  // Terms & Conditions + Footer
  const footerY = totalTop - totalH - 18;
  drawText('TERMS & CONDITIONS', marginX, footerY, 8, true);
  const termsLines = (data.termsAndConditions ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 8);
  let termY = footerY - 12;
  for (const tLine of termsLines) {
    drawText(truncateText(tLine, 98), marginX, termY, 6.8);
    termY -= 10;
  }

  const sigY = Math.max(42, termY - 10);
  drawText('E&OE', marginX, sigY, 8);
  drawText('For APEX GLOBAL LOGISTICS', 412, sigY, 8.5, true);

  // Small logo in bottom-right footer (matching company template)
  const footerLogoTargetW = 68;
  const footerScale = footerLogoTargetW / APEX_LOGO_BBOX.width;
  const footerTx = 472 - APEX_LOGO_BBOX.minX * footerScale;
  const footerTy = Math.max(18, sigY - 52) - APEX_LOGO_BBOX.minY * footerScale;
  commands.push(
    `q ${footerScale.toFixed(6)} 0 0 ${footerScale.toFixed(6)} ${footerTx.toFixed(2)} ${footerTy.toFixed(2)} cm /ApexLogo Do Q`,
  );

  const logoResult = buildApexLogoPdfObjects(7);
  const stream = commands.join('\n');
  const baseObjects: Buffer[] = [
    Buffer.from('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n', 'utf8'),
    Buffer.from('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n', 'utf8'),
    Buffer.from(
      `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> /XObject << /ApexLogo ${logoResult.formObjId} 0 R >> >> /Contents 6 0 R >>\nendobj\n`,
      'utf8',
    ),
    Buffer.from('4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n', 'utf8'),
    Buffer.from('5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n', 'utf8'),
    Buffer.from(
      `6 0 obj\n<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}\nendstream\nendobj\n`,
      'utf8',
    ),
    ...logoResult.objects,
  ];

  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n', 'utf8')];
  let byteLength = chunks[0].length;
  const offsets: number[] = [0];
  for (const objBuf of baseObjects) {
    offsets.push(byteLength);
    chunks.push(objBuf);
    byteLength += objBuf.length;
  }
  const xrefOffset = byteLength;
  let xref = `xref\n0 ${baseObjects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= baseObjects.length; i++) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  xref += `trailer\n<< /Size ${baseObjects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(Buffer.from(xref, 'utf8'));
  return Buffer.concat(chunks);
}
