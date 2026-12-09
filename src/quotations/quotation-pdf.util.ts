export interface CustomerQuotationPdfInput {
  quotationNo: string;
  versionNo: number;
  status: string;
  quotationDate: string;
  validUntil: string;
  currencyCode: string;
  customerName: string;
  contactPerson: string;
  customerEmail: string;
  customerPhone: string;
  enquiryNo: string;
  mode: string;
  originPort: string;
  destinationPort: string;
  incoterm: string;
  cargoDescription: string;
  subtotal: string;
  taxTotal: string;
  grandTotal: string;
  lines: Array<{
    lineNo: number;
    chargeCode: string;
    description: string;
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

/**
 * Generates a customer-facing Quotation PDF (PDF 1.4, Type1 Helvetica).
 * Intentionally accepts and renders ONLY customer-facing fields (never buying rates,
 * vendor details, costing sheets, or internal margins).
 */
export function buildCustomerQuotationPdf(
  data: CustomerQuotationPdfInput,
): Buffer {
  const commands: string[] = [];
  const pageWidth = 595; // A4 width in pt
  const marginX = 40;
  let y = 800;

  const drawText = (
    text: string,
    x: number,
    yPos: number,
    size = 10,
    bold = false,
  ) => {
    const font = bold ? '/F2' : '/F1';
    commands.push(
      `BT ${font} ${size} Tf 1 0 0 1 ${x.toFixed(1)} ${yPos.toFixed(1)} Tm (${escapePdfText(text)}) Tj ET`,
    );
  };

  const drawLine = (yPos: number) => {
    commands.push(
      `0.6 w 0.85 0.85 0.85 RG ${marginX} ${yPos.toFixed(1)} m ${pageWidth - marginX} ${yPos.toFixed(1)} l S`,
    );
  };

  // Header
  drawText('APEX GLOBAL FREIGHT SERVICES', marginX, y, 16, true);
  drawText('CUSTOMER QUOTATION', 410, y, 13, true);
  y -= 18;
  drawText(`Quotation No: ${data.quotationNo} (v${data.versionNo})`, marginX, y, 10, true);
  drawText(`Status: ${data.status}`, 410, y, 10, false);
  y -= 14;
  drawText(`Date: ${data.quotationDate}`, marginX, y, 9, false);
  drawText(`Valid Until: ${data.validUntil}`, 410, y, 9, false);
  y -= 12;
  drawLine(y);
  y -= 18;

  // Customer & Shipment Block
  drawText('PREPARED FOR', marginX, y, 9, true);
  drawText('SHIPMENT DETAILS', 310, y, 9, true);
  y -= 14;
  drawText(`Customer: ${truncateText(data.customerName || '-', 38)}`, marginX, y, 9);
  drawText(`Enquiry Ref: ${truncateText(data.enquiryNo || '-', 32)}`, 310, y, 9);
  y -= 13;
  drawText(`Contact: ${truncateText(data.contactPerson || '-', 38)}`, marginX, y, 9);
  drawText(`Mode: ${truncateText(data.mode || '-', 32)}`, 310, y, 9);
  y -= 13;
  drawText(`Email: ${truncateText(data.customerEmail || '-', 38)}`, marginX, y, 9);
  drawText(`Origin: ${truncateText(data.originPort || '-', 34)}`, 310, y, 9);
  y -= 13;
  drawText(`Phone: ${truncateText(data.customerPhone || '-', 38)}`, marginX, y, 9);
  drawText(`Destination: ${truncateText(data.destinationPort || '-', 32)}`, 310, y, 9);
  y -= 13;
  drawText(`Currency: ${data.currencyCode}`, marginX, y, 9);
  drawText(`Incoterm: ${truncateText(data.incoterm || '-', 32)}`, 310, y, 9);
  y -= 13;
  if (data.cargoDescription) {
    drawText(
      `Cargo: ${truncateText(data.cargoDescription, 78)}`,
      marginX,
      y,
      9,
    );
    y -= 14;
  }
  y -= 6;
  drawLine(y);
  y -= 16;

  // Charge Lines Table Header
  drawText('#', marginX, y, 9, true);
  drawText('Service / Description', marginX + 24, y, 9, true);
  drawText('Qty', 315, y, 9, true);
  drawText('Unit Price', 355, y, 9, true);
  drawText('Tax', 435, y, 9, true);
  drawText('Total', 495, y, 9, true);
  y -= 8;
  drawLine(y);
  y -= 14;

  const maxLines = Math.min(data.lines.length, 24);
  for (let i = 0; i < maxLines; i++) {
    const line = data.lines[i];
    const label = line.description
      ? `${line.chargeCode} - ${line.description}`
      : line.chargeCode;
    drawText(String(line.lineNo), marginX, y, 9);
    drawText(truncateText(label, 42), marginX + 24, y, 9);
    drawText(line.quantity, 315, y, 9);
    drawText(`${data.currencyCode} ${line.unitPrice}`, 355, y, 9);
    drawText(`${line.taxAmount}`, 435, y, 9);
    drawText(`${data.currencyCode} ${line.lineTotal}`, 495, y, 9);
    y -= 15;
  }

  y -= 6;
  drawLine(y);
  y -= 18;

  // Financial Totals
  drawText(`Subtotal:`, 380, y, 10, false);
  drawText(`${data.currencyCode} ${data.subtotal}`, 465, y, 10, true);
  y -= 15;
  drawText(`Tax Total:`, 380, y, 10, false);
  drawText(`${data.currencyCode} ${data.taxTotal}`, 465, y, 10, true);
  y -= 16;
  drawText(`Grand Total:`, 380, y, 11, true);
  drawText(`${data.currencyCode} ${data.grandTotal}`, 465, y, 11, true);
  y -= 28;

  drawText(
    'Thank you for your business. Please confirm acceptance to proceed with booking.',
    marginX,
    Math.max(y, 50),
    8.5,
  );

  const stream = commands.join('\n');
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n',
    `6 0 obj\n<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}\nendstream\nendobj\n`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}
