import {
  APEX_LOGO_BBOX,
  buildApexLogoPdfObjects,
} from '../quotations/apex-logo-pdf.util.js';

export interface CustomerReceiptPdfInput {
  receiptNumber: string;
  receiptDate: string;
  status: string;
  paymentMethod: string;
  referenceNo?: string;
  manualReceiptNo?: string;
  checkNumber?: string;
  bankName?: string;
  currencyCode: string;
  totalAmount: string;
  bankAccountLabel?: string;
  customerName: string;
  customerCode?: string;
  customerAddress?: string;
  contactPerson?: string;
  customerEmail?: string;
  customerPhone?: string;
  notes?: string;
  preparedBy?: string;
  allocations: Array<{
    invoiceNumber: string;
    jobNo?: string;
    invoiceDate?: string;
    invoiceTotal: string;
    allocatedAmount: string;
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
 * Generates an A4 PDF Customer Payment Receipt styled with the Apex Global
 * Logistics header, logo, customer block, and allocated invoices table.
 */
export function buildCustomerReceiptPdf(data: CustomerReceiptPdfInput): Buffer {
  const commands: string[] = [];
  const marginX = 36;
  const pageW = 595;
  const contentW = pageW - marginX * 2;
  const rightEdge = marginX + contentW;

  const drawText = (
    text: string,
    x: number,
    yPos: number,
    size = 9,
    bold = false,
    rgb: [number, number, number] = [0.06, 0.09, 0.16],
  ) => {
    const font = bold ? '/F2' : '/F1';
    const [r, g, b] = rgb;
    commands.push(
      `BT ${r.toFixed(2)} ${g.toFixed(2)} ${b.toFixed(2)} rg ${font} ${size} Tf 1 0 0 1 ${x.toFixed(1)} ${yPos.toFixed(1)} Tm (${escapePdfText(text)}) Tj ET`,
    );
  };

  const drawRightText = (
    text: string,
    rightX: number,
    yPos: number,
    size = 9,
    bold = false,
    rgb: [number, number, number] = [0.06, 0.09, 0.16],
  ) => {
    const approxWidth = text.length * size * (bold ? 0.54 : 0.49);
    drawText(text, Math.max(marginX, rightX - approxWidth), yPos, size, bold, rgb);
  };

  const drawCenteredText = (
    text: string,
    centerX: number,
    yPos: number,
    size = 9,
    bold = false,
    rgb: [number, number, number] = [0.06, 0.09, 0.16],
  ) => {
    const approxWidth = text.length * size * (bold ? 0.54 : 0.49);
    drawText(text, centerX - approxWidth / 2, yPos, size, bold, rgb);
  };

  const drawLine = (
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    width = 0.6,
    rgb: [number, number, number] = [0.85, 0.88, 0.92],
  ) => {
    const [r, g, b] = rgb;
    commands.push(
      `${width.toFixed(2)} w ${r.toFixed(2)} ${g.toFixed(2)} ${b.toFixed(2)} RG ${x1.toFixed(1)} ${y1.toFixed(1)} m ${x2.toFixed(1)} ${y2.toFixed(1)} l S`,
    );
  };

  const fillRect = (
    x: number,
    yRect: number,
    w: number,
    h: number,
    rgb: [number, number, number],
  ) => {
    const [r, g, b] = rgb;
    commands.push(
      `${r.toFixed(2)} ${g.toFixed(2)} ${b.toFixed(2)} rg ${x.toFixed(1)} ${yRect.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re f`,
    );
  };

  const strokeRect = (
    x: number,
    yRect: number,
    w: number,
    h: number,
    rgb: [number, number, number] = [0.82, 0.86, 0.9],
  ) => {
    const [r, g, b] = rgb;
    commands.push(
      `0.60 w ${r.toFixed(2)} ${g.toFixed(2)} ${b.toFixed(2)} RG ${x.toFixed(1)} ${yRect.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re S`,
    );
  };

  // Header Logo & Centered Company Info
  const logoH = 42;
  const logoScale = logoH / APEX_LOGO_BBOX.height;
  const logoW = APEX_LOGO_BBOX.width * logoScale;
  const logoX = marginX;
  const logoY = 763;
  const tx = logoX - APEX_LOGO_BBOX.minX * logoScale;
  const ty = logoY - APEX_LOGO_BBOX.minY * logoScale;
  commands.push(
    `q ${logoScale.toFixed(6)} 0 0 ${logoScale.toFixed(6)} ${tx.toFixed(2)} ${ty.toFixed(2)} cm /ApexLogo Do Q`,
  );

  const badgeW = 140;
  const headerMidX = (logoX + logoW + (rightEdge - badgeW)) / 2;
  drawCenteredText('APEX GLOBAL LOGISTICS', headerMidX, 792, 13, true, [0.06, 0.09, 0.16]);
  drawCenteredText(
    'Freight Forwarding & Supply Chain Solutions',
    headerMidX,
    777,
    8.5,
    false,
    [0.39, 0.45, 0.55],
  );

  // Title Badge
  fillRect(rightEdge - badgeW, 772, badgeW, 30, [0.06, 0.09, 0.16]);
  drawCenteredText('PAYMENT RECEIPT', rightEdge - badgeW / 2, 783, 11, true, [1, 1, 1]);

  drawLine(marginX, 750, rightEdge, 750, 1.2, [1.0, 0.4, 0.0]);

  // Two-column summary: Received From (left) and Receipt Details (right)
  let y = 730;
  fillRect(marginX, 622, 260, 112, [0.97, 0.98, 0.99]);
  strokeRect(marginX, 622, 260, 112);
  drawText('RECEIVED FROM', marginX + 10, 720, 8, true, [0.39, 0.45, 0.55]);
  drawText(truncateText(data.customerName, 36), marginX + 10, 704, 10.5, true);
  let leftY = 690;
  if (data.customerCode) {
    drawText(`Account Code: ${data.customerCode}`, marginX + 10, leftY, 8.5);
    leftY -= 12;
  }
  if (data.contactPerson) {
    drawText(`Attn: ${truncateText(data.contactPerson, 34)}`, marginX + 10, leftY, 8.5);
    leftY -= 12;
  }
  if (data.customerEmail) {
    drawText(`Email: ${truncateText(data.customerEmail, 34)}`, marginX + 10, leftY, 8.5);
    leftY -= 12;
  }
  if (data.customerPhone) {
    drawText(`Phone: ${truncateText(data.customerPhone, 34)}`, marginX + 10, leftY, 8.5);
    leftY -= 12;
  }
  if (data.customerAddress) {
    drawText(truncateText(data.customerAddress, 42), marginX + 10, leftY, 8);
  }

  const rightBoxX = marginX + 274;
  const rightBoxW = contentW - 274;
  fillRect(rightBoxX, 594, rightBoxW, 140, [0.97, 0.98, 0.99]);
  strokeRect(rightBoxX, 594, rightBoxW, 140);
  drawText('RECEIPT DETAILS', rightBoxX + 10, 720, 8, true, [0.39, 0.45, 0.55]);

  const detailRows: Array<[string, string]> = [
    ['Receipt #', data.receiptNumber],
    ['Receipt Date', data.receiptDate],
    ['Status', data.status],
    ['Payment Method', data.paymentMethod],
    ['Manual Receipt #', data.manualReceiptNo || '-'],
    ['Check Number', data.checkNumber || '-'],
    ['Bank Name', truncateText(data.bankName || '-', 24)],
    ['Reference No', data.referenceNo || '-'],
    ['Deposit Account', truncateText(data.bankAccountLabel || '-', 24)],
  ];
  let rightY = 704;
  for (const [label, val] of detailRows) {
    drawText(label, rightBoxX + 10, rightY, 8, false, [0.39, 0.45, 0.55]);
    drawRightText(val, rightEdge - 10, rightY, 8, true);
    rightY -= 12.5;
  }

  // Amount Received Highlight Box
  y = 562;
  fillRect(marginX, y, contentW, 30, [1.0, 0.96, 0.92]);
  strokeRect(marginX, y, contentW, 30, [1.0, 0.72, 0.5]);
  drawText('TOTAL AMOUNT RECEIVED', marginX + 12, y + 11, 9.5, true, [0.6, 0.24, 0.0]);
  drawRightText(
    `${data.currencyCode} ${data.totalAmount}`,
    rightEdge - 12,
    y + 10,
    12,
    true,
    [1.0, 0.4, 0.0],
  );

  // Allocations Table
  y -= 28;
  drawText('ALLOCATED INVOICES', marginX, y + 8, 9, true, [0.06, 0.09, 0.16]);
  y -= 18;
  fillRect(marginX, y, contentW, 20, [0.06, 0.09, 0.16]);
  drawText('INVOICE #', marginX + 10, y + 6, 8, true, [1, 1, 1]);
  drawText('JOB #', marginX + 135, y + 6, 8, true, [1, 1, 1]);
  drawText('INVOICE DATE', marginX + 250, y + 6, 8, true, [1, 1, 1]);
  drawRightText(`INV. TOTAL (${data.currencyCode})`, rightEdge - 115, y + 6, 8, true, [1, 1, 1]);
  drawRightText(`ALLOCATED (${data.currencyCode})`, rightEdge - 10, y + 6, 8, true, [1, 1, 1]);

  y -= 20;
  const rows = data.allocations.slice(0, 14);
  if (rows.length === 0) {
    strokeRect(marginX, y, contentW, 22);
    drawText('No invoice allocations recorded.', marginX + 10, y + 7, 8.5, false, [0.45, 0.5, 0.58]);
    y -= 22;
  } else {
    rows.forEach((alloc, idx) => {
      if (idx % 2 === 1) {
        fillRect(marginX, y, contentW, 20, [0.98, 0.98, 0.99]);
      }
      strokeRect(marginX, y, contentW, 20, [0.9, 0.92, 0.95]);
      drawText(truncateText(alloc.invoiceNumber, 22), marginX + 10, y + 6, 8.5, true);
      drawText(truncateText(alloc.jobNo || '-', 18), marginX + 135, y + 6, 8.5);
      drawText(alloc.invoiceDate || '-', marginX + 250, y + 6, 8.5);
      drawRightText(alloc.invoiceTotal, rightEdge - 115, y + 6, 8.5);
      drawRightText(alloc.allocatedAmount, rightEdge - 10, y + 6, 8.5, true);
      y -= 20;
    });
  }

  // Notes
  if (data.notes && data.notes.trim()) {
    y -= 14;
    drawText('NOTES', marginX, y, 8, true, [0.39, 0.45, 0.55]);
    y -= 13;
    drawText(truncateText(data.notes, 92), marginX, y, 8.5);
  }

  // Footer
  drawLine(marginX, 74, rightEdge, 74, 0.6, [0.85, 0.88, 0.92]);
  drawText(
    `Prepared By: ${truncateText(data.preparedBy || 'System', 30)}`,
    marginX,
    56,
    8,
    false,
    [0.39, 0.45, 0.55],
  );
  drawRightText(
    'Thank you for your business — Apex Global Logistics',
    rightEdge,
    56,
    8,
    false,
    [0.39, 0.45, 0.55],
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
