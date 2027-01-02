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

function wrapParagraphLines(text: string, maxChars: number): string[] {
  const rawParagraphs = text.split(/\r?\n/);
  const wrapped: string[] = [];

  for (const rawPara of rawParagraphs) {
    const clean = rawPara.replace(/\t/g, ' ').replace(/ +/g, ' ').trim();
    if (!clean) {
      if (wrapped.length > 0 && wrapped[wrapped.length - 1] !== '') {
        wrapped.push('');
      }
      continue;
    }

    const words = clean.split(' ');
    let current = '';
    for (const word of words) {
      if (word.length > maxChars) {
        if (current) {
          wrapped.push(current);
          current = '';
        }
        for (let i = 0; i < word.length; i += maxChars) {
          const chunk = word.slice(i, i + maxChars);
          if (chunk.length === maxChars) {
            wrapped.push(chunk);
          } else {
            current = chunk;
          }
        }
        continue;
      }

      if (!current) {
        current = word;
      } else if (current.length + 1 + word.length <= maxChars) {
        current = `${current} ${word}`;
      } else {
        wrapped.push(current);
        current = word;
      }
    }
    if (current) {
      wrapped.push(current);
    }
  }

  while (wrapped.length > 0 && wrapped[wrapped.length - 1] === '') {
    wrapped.pop();
  }
  return wrapped;
}

/**
 * Generates a customer-facing Quotation PDF (PDF 1.4, Type1 Helvetica)
 * following the Apex Global Logistics company document template.
 * Supports multi-page charge lines and full wrapped Terms & Conditions.
 * Intentionally excludes buying rates, vendor details, costing sheets, and margins.
 */
export function buildCustomerQuotationPdf(
  data: CustomerQuotationPdfInput,
): Buffer {
  const pageWidth = 595; // A4 width in pt
  const marginX = 36;
  const contentWidth = pageWidth - marginX * 2; // 523
  const minContentY = 82;

  const pages: string[][] = [[]];
  let pageIdx = 0;

  const pushCmd = (cmd: string) => {
    pages[pageIdx].push(cmd);
  };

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
    pushCmd(
      `BT ${r.toFixed(2)} ${g.toFixed(2)} ${b.toFixed(2)} rg ${font} ${size} Tf 1 0 0 1 ${x.toFixed(1)} ${yPos.toFixed(1)} Tm (${escapePdfText(text)}) Tj ET`,
    );
  };

  const drawRect = (x: number, yBottom: number, w: number, h: number) => {
    pushCmd(
      `0.7 w 0.25 0.28 0.33 RG ${x.toFixed(1)} ${yBottom.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re S`,
    );
  };

  const drawLine = (x1: number, y1: number, x2: number, y2: number) => {
    pushCmd(
      `0.6 w 0.25 0.28 0.33 RG ${x1.toFixed(1)} ${y1.toFixed(1)} m ${x2.toFixed(1)} ${y2.toFixed(1)} l S`,
    );
  };

  const startContinuationPage = (): number => {
    pages.push([]);
    pageIdx += 1;
    drawText(
      `QUOTATION — ${data.quotationNo} (v${data.versionNo})`,
      marginX,
      804,
      10,
      true,
      0.05,
      0.11,
      0.17,
    );
    drawText(
      `${truncateText(data.customerName || 'Customer', 38)} | Date: ${data.quotationDate}`,
      marginX,
      790,
      8,
      false,
      0.35,
      0.38,
      0.44,
    );
    drawText('APEX GLOBAL LOGISTICS', 415, 804, 9, true);
    drawLine(marginX, 782, marginX + contentWidth, 782);
    return 766;
  };

  // Page 1 Header: Vector Apex Global Logistics Logo (top-left)
  const headerLogoTargetW = 128;
  const headerScale = headerLogoTargetW / APEX_LOGO_BBOX.width;
  const headerTx = marginX - APEX_LOGO_BBOX.minX * headerScale;
  const headerTy = 746 - APEX_LOGO_BBOX.minY * headerScale;
  pushCmd(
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

  // Right metadata table (6 rows evenly filling row1Height)
  drawRect(rightBoxX, row1Top - row1Height, rightBoxW, row1Height);
  const metaSplitX = rightBoxX + 96;
  drawLine(metaSplitX, row1Top, metaSplitX, row1Top - row1Height);
  const metaRows: Array<[string, string, boolean]> = [
    ['QUOTATION NO', `${data.quotationNo} (v${data.versionNo})`, true],
    ['QUOTATION DATE', data.quotationDate, false],
    ['VALID UNTIL', data.validUntil, false],
    ['EXECUTIVE', truncateText(data.executive || '-', 24), false],
    ['ACCOUNT NO', truncateText(data.customerAccountNo || '-', 24), false],
    ['PREPARED BY', truncateText(data.preparedBy || '-', 24), false],
  ];
  const metaRowHeight = row1Height / metaRows.length;
  metaRows.forEach(([label, val, isBold], idx) => {
    const rowY = row1Top - (idx + 1) * metaRowHeight;
    if (idx < metaRows.length - 1) {
      drawLine(rightBoxX, rowY, rightBoxX + rightBoxW, rowY);
    }
    const textOffset = (metaRowHeight - 7.5) / 2;
    drawText(label, rightBoxX + 6, rowY + textOffset, 7.5, true);
    drawText(val, metaSplitX + 6, rowY + textOffset, 8, isBold);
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

  // Row 3: Charges Table Box (multi-page capable)
  const colBasisX = marginX + 240;
  const colQtyX = marginX + 315;
  const colRateX = marginX + 365;
  const colAmtX = marginX + 440;
  const headerH = 20;

  let curTableTop = row2Top - row2Height - 10;
  const drawTableHeader = (topY: number) => {
    drawLine(marginX, topY, marginX + contentWidth, topY);
    drawLine(marginX, topY - headerH, marginX + contentWidth, topY - headerH);
    drawText('CHARGES', marginX + 8, topY - 14, 8, true);
    drawText('BASIS', colBasisX + 8, topY - 14, 8, true);
    drawText('QTY', colQtyX + 8, topY - 14, 8, true);
    drawText('RATE', colRateX + 8, topY - 14, 8, true);
    drawText(`AMOUNT ${data.currencyCode}`, colAmtX + 6, topY - 14, 8, true);
  };

  const closeTableBox = (topY: number, bottomY: number) => {
    drawLine(marginX, bottomY, marginX + contentWidth, bottomY);
    drawLine(marginX, topY, marginX, bottomY);
    drawLine(colBasisX, topY, colBasisX, bottomY);
    drawLine(colQtyX, topY, colQtyX, bottomY);
    drawLine(colRateX, topY, colRateX, bottomY);
    drawLine(colAmtX, topY, colAmtX, bottomY);
    drawLine(marginX + contentWidth, topY, marginX + contentWidth, bottomY);
  };

  drawTableHeader(curTableTop);
  let rowY = curTableTop - headerH - 15;

  if (data.lines.length > 0) {
    for (let i = 0; i < data.lines.length; i++) {
      const line = data.lines[i];
      const label = line.description
        ? `${line.chargeCode ? `${line.chargeCode} - ` : ''}${line.description}`
        : line.chargeCode;
      const wrappedDesc = wrapParagraphLines(label, 40);
      const descLines = wrappedDesc.length > 0 ? wrappedDesc : ['-'];
      const rowHeightNeeded = descLines.length * 11 + 4;

      if (rowY - rowHeightNeeded < minContentY) {
        const boxBottom = Math.min(rowY + 8, curTableTop - headerH - 10);
        closeTableBox(curTableTop, boxBottom);
        curTableTop = startContinuationPage();
        drawTableHeader(curTableTop);
        rowY = curTableTop - headerH - 15;
      }

      drawText(descLines[0], marginX + 8, rowY, 8);
      drawText(
        truncateText(formatRateBasisLabel(line.basis), 16),
        colBasisX + 8,
        rowY,
        8,
      );
      drawText(line.quantity, colQtyX + 8, rowY, 8);
      drawText(line.unitPrice, colRateX + 8, rowY, 8);
      drawText(line.lineTotal, colAmtX + 8, rowY, 8);

      for (let dIdx = 1; dIdx < descLines.length; dIdx++) {
        rowY -= 11;
        drawText(descLines[dIdx], marginX + 8, rowY, 7.5);
      }
      rowY -= 15;
    }
  } else if (data.courierCharges !== null && data.courierCharges !== undefined) {
    drawText('COURIER CHARGES', marginX + 8, rowY, 8);
    drawText('Lump Sum', colBasisX + 8, rowY, 8);
    drawText('1', colQtyX + 8, rowY, 8);
    drawText(data.courierCharges, colRateX + 8, rowY, 8);
    drawText(data.courierCharges, colAmtX + 8, rowY, 8);
    rowY -= 15;
  } else {
    drawText(
      'No charge lines specified',
      marginX + 8,
      rowY,
      8,
      false,
      0.45,
      0.48,
      0.54,
    );
    rowY -= 15;
  }

  // Keep a clean minimum table height on single-page short quotations
  const minSinglePageBottom = pageIdx === 0 ? curTableTop - 160 : rowY - 4;
  const finalTableBottom = Math.min(rowY + 4, minSinglePageBottom);
  closeTableBox(curTableTop, Math.max(minContentY, finalTableBottom));

  // Subtotal, Tax & Total Row Box (printed once after final charge line)
  let cursorY = Math.max(minContentY, finalTableBottom) - 10;
  const totalBlockNeeded = 44;
  if (cursorY - totalBlockNeeded < minContentY) {
    cursorY = startContinuationPage();
  }

  drawText(
    `Subtotal: ${data.currencyCode} ${data.subtotal}   |   Tax: ${data.currencyCode} ${data.taxTotal}`,
    marginX + 8,
    cursorY - 2,
    8,
    false,
    0.25,
    0.28,
    0.33,
  );
  const totalTop = cursorY - 10;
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

  // Terms & Conditions (full wrapped text with multi-page continuation)
  let termY = totalTop - totalH - 18;
  if (termY - 22 < minContentY) {
    termY = startContinuationPage();
  }
  drawText('TERMS & CONDITIONS', marginX, termY, 8, true);
  termY -= 12;

  const wrappedTerms = wrapParagraphLines(data.termsAndConditions ?? '', 92);
  for (const tLine of wrappedTerms) {
    if (tLine === '') {
      termY -= 5;
      continue;
    }
    if (termY < minContentY) {
      termY = startContinuationPage();
      drawText('TERMS & CONDITIONS (Continued)', marginX, termY, 8, true);
      termY -= 12;
    }
    drawText(tLine, marginX, termY, 7.2);
    termY -= 10;
  }

  // Final signature & bottom-right logo on final page
  if (termY < 80) {
    termY = startContinuationPage();
  }
  const sigY = Math.max(54, Math.min(termY - 14, 140));
  drawText('E&OE', marginX, sigY, 8);
  drawText('For APEX GLOBAL LOGISTICS', 412, sigY, 8.5, true);

  const footerLogoTargetW = 68;
  const footerScale = footerLogoTargetW / APEX_LOGO_BBOX.width;
  const footerTx = 472 - APEX_LOGO_BBOX.minX * footerScale;
  const footerTy = Math.max(22, sigY - 46) - APEX_LOGO_BBOX.minY * footerScale;
  pushCmd(
    `q ${footerScale.toFixed(6)} 0 0 ${footerScale.toFixed(6)} ${footerTx.toFixed(2)} ${footerTy.toFixed(2)} cm /ApexLogo Do Q`,
  );

  // Page numbering footer on every page
  const totalPages = pages.length;
  for (let p = 0; p < totalPages; p++) {
    pages[p].push(
      `BT 0.40 0.43 0.48 rg /F1 7.5 Tf 1 0 0 1 275.0 16.0 Tm (${escapePdfText(`Page ${p + 1} of ${totalPages}`)}) Tj ET`,
    );
  }

  // Assemble multi-page PDF 1.4 objects
  const pageObjIds: number[] = [];
  const pageObjectBuffers: Buffer[] = [];
  const firstPageObjId = 3;
  const fontF1ObjId = firstPageObjId + totalPages * 2;
  const fontF2ObjId = fontF1ObjId + 1;
  const logoStartObjId = fontF2ObjId + 1;
  const logoResult = buildApexLogoPdfObjects(logoStartObjId);

  for (let p = 0; p < totalPages; p++) {
    const pObjId = firstPageObjId + p * 2;
    const cObjId = pObjId + 1;
    const stream = pages[p].join('\n');
    pageObjIds.push(pObjId);
    pageObjectBuffers.push(
      Buffer.from(
        `${pObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fontF1ObjId} 0 R /F2 ${fontF2ObjId} 0 R >> /XObject << /ApexLogo ${logoResult.formObjId} 0 R >> >> /Contents ${cObjId} 0 R >>\nendobj\n`,
        'utf8',
      ),
      Buffer.from(
        `${cObjId} 0 obj\n<< /Length ${Buffer.byteLength(stream, 'utf8')} >>\nstream\n${stream}\nendstream\nendobj\n`,
        'utf8',
      ),
    );
  }

  const baseObjects: Buffer[] = [
    Buffer.from('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n', 'utf8'),
    Buffer.from(
      `2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${totalPages} >>\nendobj\n`,
      'utf8',
    ),
    ...pageObjectBuffers,
    Buffer.from(
      `${fontF1ObjId} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n`,
      'utf8',
    ),
    Buffer.from(
      `${fontF2ObjId} 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>\nendobj\n`,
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
