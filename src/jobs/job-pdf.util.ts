import {
  APEX_LOGO_BBOX,
  buildApexLogoPdfObjects,
} from '../quotations/apex-logo-pdf.util.js';

export interface JobBookingPdfInput {
  jobNo: string;
  jobTypeLabel: string;
  createdDate: string;
  mode: string;
  status: string;
  customerName: string;
  customerCode: string;
  origin: string;
  destination: string;
  currencyCode: string;
  quotationNo?: string | null;
  bookingNo?: string | null;
  localContactName?: string | null;
  localContactPhone?: string | null;
  localContactEmail?: string | null;
  detailRows: Array<[string, string]>;
  vendorRateLines?: Array<{
    chargeCode: string;
    vendorName: string;
    quantity: string;
    cost: string;
    currencyCode: string;
  }>;
}

function escapePdfText(text: string): string {
  return String(text ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function truncateText(text: string, maxLen: number): string {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(0, maxLen - 3))}...`;
}

export function buildJobBookingPdf(data: JobBookingPdfInput): Buffer {
  const commands: string[] = [];

  const drawText = (
    text: string,
    x: number,
    y: number,
    size = 9,
    bold = false,
    r = 0.06,
    g = 0.09,
    b = 0.16,
  ) => {
    const font = bold ? '/F2' : '/F1';
    commands.push(
      `BT ${r.toFixed(2)} ${g.toFixed(2)} ${b.toFixed(2)} rg ${font} ${size} Tf 1 0 0 1 ${x.toFixed(1)} ${y.toFixed(1)} Tm (${escapePdfText(text)}) Tj ET`,
    );
  };

  const drawRect = (x: number, y: number, w: number, h: number) => {
    commands.push(
      `0.78 0.80 0.84 RG 0.6 w ${x.toFixed(1)} ${y.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re S`,
    );
  };

  const drawLine = (x1: number, y1: number, x2: number, y2: number) => {
    commands.push(
      `0.78 0.80 0.84 RG 0.6 w ${x1.toFixed(1)} ${y1.toFixed(1)} m ${x2.toFixed(1)} ${y2.toFixed(1)} l S`,
    );
  };

  const marginX = 40;
  const contentWidth = 515;

  // Company Header + Logo
  const logoTargetW = 105;
  const logoScale = logoTargetW / APEX_LOGO_BBOX.width;
  const logoTx = marginX - APEX_LOGO_BBOX.minX * logoScale;
  const logoTy = 740 - APEX_LOGO_BBOX.minY * logoScale;
  commands.push(
    `q ${logoScale.toFixed(6)} 0 0 ${logoScale.toFixed(6)} ${logoTx.toFixed(2)} ${logoTy.toFixed(2)} cm /ApexLogo Do Q`,
  );

  drawText('APEX GLOBAL LOGISTICS', 160, 790, 12, true);
  drawText('Kuwait Operations Desk', 160, 776, 8.5, false, 0.35, 0.4, 0.48);
  drawText('JOB / BOOKING CONFIRMATION', 160, 756, 13, true, 0.95, 0.4, 0.0);

  drawText('Office #5, Floor 5, Arbeed Gallery', 370, 790, 7.5, false, 0.35, 0.4, 0.48);
  drawText('Habib Munawer Street', 370, 780, 7.5, false, 0.35, 0.4, 0.48);
  drawText('Farwaniya - Kuwait', 370, 770, 7.5, false, 0.35, 0.4, 0.48);
  drawText('Tel: +965 55404634 | info.kw@apexfls.com', 370, 760, 7.5, false, 0.35, 0.4, 0.48);

  // Box 1: Job Summary
  const box1Top = 724;
  const box1H = 92;
  drawRect(marginX, box1Top - box1H, contentWidth, box1H);
  const leftMeta: Array<[string, string]> = [
    ['Job Number:', data.jobNo],
    ['Job Type:', data.jobTypeLabel],
    ['Transport Mode:', data.mode],
    ['Created Date:', data.createdDate],
    ['Status:', data.status],
  ];
  leftMeta.forEach(([k, v], i) => {
    const y = box1Top - 16 - i * 15;
    drawText(k, marginX + 10, y, 8.5, true);
    drawText(truncateText(v, 36), marginX + 105, y, 8.5);
  });

  const rightMeta: Array<[string, string]> = [
    ['Customer:', `${data.customerName} (${data.customerCode})`],
    ['Origin:', data.origin || '-'],
    ['Destination:', data.destination || '-'],
    ['Quotation Ref:', data.quotationNo || '-'],
    ['Booking Ref:', data.bookingNo || '-'],
  ];
  rightMeta.forEach(([k, v], i) => {
    const y = box1Top - 16 - i * 15;
    drawText(k, marginX + 270, y, 8.5, true);
    drawText(truncateText(v, 34), marginX + 350, y, 8.5);
  });

  // Box 2: Kuwait Local Contact Details (for Overseas Agent)
  const box2Top = box1Top - box1H - 14;
  const box2H = 66;
  drawRect(marginX, box2Top - box2H, contentWidth, box2H);
  drawLine(marginX, box2Top - 20, marginX + contentWidth, box2Top - 20);
  drawText('LOCAL CONTACT DETAILS (KUWAIT)', marginX + 10, box2Top - 14, 8.5, true);
  drawText(
    `Contact Person: ${truncateText(data.localContactName || '-', 38)}`,
    marginX + 10,
    box2Top - 36,
    8.5,
  );
  drawText(
    `Phone: ${truncateText(data.localContactPhone || '-', 32)}`,
    marginX + 270,
    box2Top - 36,
    8.5,
  );
  drawText(
    `Email: ${truncateText(data.localContactEmail || '-', 60)}`,
    marginX + 10,
    box2Top - 52,
    8.5,
  );

  // Box 3: Shipment / Direct Job Details
  const box3Top = box2Top - box2H - 14;
  const rowCount = Math.max(data.detailRows.length, 1);
  const box3H = Math.min(230, 32 + Math.min(rowCount, 12) * 15);
  drawRect(marginX, box3Top - box3H, contentWidth, box3H);
  drawLine(marginX, box3Top - 20, marginX + contentWidth, box3Top - 20);
  drawText('SHIPMENT & OPERATIONAL DETAILS', marginX + 10, box3Top - 14, 8.5, true);

  let yRow = box3Top - 36;
  if (data.detailRows.length === 0) {
    drawText('Standard freight job created.', marginX + 10, yRow, 8.5, false, 0.4, 0.45, 0.5);
  } else {
    for (const [label, val] of data.detailRows.slice(0, 12)) {
      drawText(`${truncateText(label, 28)}:`, marginX + 10, yRow, 8.5, true);
      drawText(truncateText(val || '-', 68), marginX + 160, yRow, 8.5);
      yRow -= 15;
    }
  }

  // Box 4: Vendor Rates (Cost Only — Never Revenue or Total Budget)
  const vLines = data.vendorRateLines ?? [];
  let nextBottomY = box3Top - box3H;
  if (vLines.length > 0) {
    const box4Top = nextBottomY - 12;
    const shownLines = vLines.slice(0, 8);
    const box4H = 38 + shownLines.length * 15;
    drawRect(marginX, box4Top - box4H, contentWidth, box4H);
    drawLine(marginX, box4Top - 20, marginX + contentWidth, box4Top - 20);
    drawText('VENDOR RATES', marginX + 10, box4Top - 14, 8.5, true);

    drawLine(marginX, box4Top - 34, marginX + contentWidth, box4Top - 34);
    drawText('CHARGE', marginX + 10, box4Top - 30, 8, true);
    drawText('VENDOR', marginX + 185, box4Top - 30, 8, true);
    drawText('QTY', marginX + 355, box4Top - 30, 8, true);
    drawText('VENDOR RATE', marginX + 425, box4Top - 30, 8, true);

    let vy = box4Top - 48;
    for (const vl of shownLines) {
      drawText(truncateText(vl.chargeCode, 28), marginX + 10, vy, 8);
      drawText(truncateText(vl.vendorName || '-', 28), marginX + 185, vy, 8);
      drawText(vl.quantity, marginX + 355, vy, 8);
      drawText(`${vl.currencyCode} ${vl.cost}`, marginX + 425, vy, 8, true);
      vy -= 15;
    }
    nextBottomY = box4Top - box4H;
  }

  // Footer
  const footerY = Math.max(48, nextBottomY - 24);
  drawText(
    'Please confirm receipt of this booking confirmation and share agent handling updates with our Kuwait desk.',
    marginX,
    footerY,
    8,
    false,
    0.35,
    0.4,
    0.48,
  );
  drawText('For APEX GLOBAL LOGISTICS', 405, footerY - 22, 8.5, true);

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
  const offsets: number[] = [0];
  let byteOffset = chunks[0].length;

  for (const objBuf of baseObjects) {
    offsets.push(byteOffset);
    chunks.push(objBuf);
    byteOffset += objBuf.length;
  }

  const xrefOffset = byteOffset;
  const xrefLines = [
    `xref\n0 ${baseObjects.length + 1}`,
    '0000000000 65535 f ',
    ...offsets
      .slice(1)
      .map((off) => `${String(off).padStart(10, '0')} 00000 n `),
  ];
  const trailer = `trailer\n<< /Size ${baseObjects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(Buffer.from(`${xrefLines.join('\n')}\n${trailer}`, 'utf8'));

  return Buffer.concat(chunks);
}
