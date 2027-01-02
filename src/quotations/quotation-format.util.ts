export function formatQuotationFreightMode(
  mode?: string | null,
  loadType?: string | null,
): string {
  const m = (mode ?? '').trim().toUpperCase();
  const l = (loadType ?? '').trim().toUpperCase();

  if (m === 'SEA') {
    if (l === 'LCL') return 'Sea LCL';
    if (l === 'FCL') return 'Sea FCL';
    if (l === 'FCL_EMPTY') return 'Sea FCL Empty';
    if (l === 'BREAKBULK') return 'Sea Breakbulk';
    return 'Sea Freight';
  }
  if (m === 'AIR') {
    if (l === 'COURIER') return 'Air Courier';
    if (l === 'CHARTER') return 'Air Charter';
    return 'Air Freight';
  }
  if (m === 'ROAD') {
    if (l === 'FTL') return 'Road FTL';
    if (l === 'LTL') return 'Road LTL';
    return 'Road Freight';
  }
  if (m === 'RAIL') {
    return l ? `Rail ${l}` : 'Rail Freight';
  }
  if (m === 'MULTIMODAL') {
    return l ? `Multimodal ${l.replace(/_/g, ' ')}` : 'Multimodal';
  }
  return [mode, loadType].filter(Boolean).join(' ') || '-';
}

export function formatRateBasisLabel(basis?: string | null): string {
  switch ((basis ?? '').trim().toUpperCase()) {
    case 'PER_KG':
      return 'Per KG';
    case 'PER_CBM':
      return 'Per CBM';
    case 'PER_CONTAINER':
      return 'Per Container';
    case 'EX_WORKS':
      return 'Ex-Works';
    case 'LUMP_SUM':
      return 'Lump Sum';
    case 'PER_SHIPMENT':
      return 'Per Shipment';
    case 'UNIT':
      return 'Unit';
    default:
      return basis?.trim() || 'Unit';
  }
}

export function getDefaultQuotationTerms(
  mode?: string | null,
  loadType?: string | null,
): string {
  const m = (mode ?? '').trim().toUpperCase();
  const l = (loadType ?? '').trim().toUpperCase();

  if (l === 'COURIER') {
    return [
      'Courier Terms & Conditions:',
      '1. Rates are not applicable for hazardous, perishable, oversized, and non-stackable cargo.',
      '2. Quotation excludes tax, customs duty, chamber attestation, legalization, loading at shipper site, packing, insurance, courier, etc. Additional charges apply if incurred.',
      '3. Apex Global Logistics Co. is not responsible for checking/verifying shipping documents.',
      '4. Air Freight is calculated based on a volume ratio of 1:5 (1 CBM = 200 KG).',
      '5. Rates are valid only for mentioned cargo details. Changes may result in price variations.',
      '6. Secondary screening at origin, if required, will incur additional charges.',
      '7. Rates are subject to applicable surcharges (FSC, SSC, WRS) in the tariff at shipment time. Changes will be applied as actual.',
      '8. Quoted rates are subject to applicable surcharges in effect at shipment time. Only surcharges included in the current tariff at quotation time are covered.',
      '9. All shipments are subject to re-weighing and re-measurement by the airline or subcontractors.',
      '10. Origin and destination local charges are additional if not included in the quotation.',
      '11. Rates are subject to space and booking availability at shipment time.',
      '12. Insurance is excluded. Shipper/consignee must arrange cargo insurance.',
      '13. Quoted rates supersede prior quotations and oral agreements/discussions pertaining to the quoted rates.',
      '14. Shipper/consignee must provide all necessary shipment documents.',
    ].join('\n');
  }

  if (m === 'AIR') {
    return [
      'Air Freight Terms & Conditions:',
      '1. Rates are not applicable for hazardous, perishable, oversized, and non-stackable cargo.',
      '2. Quotation excludes tax, customs duty, chamber attestation, legalization, loading at shipper site, packing, insurance, courier, etc. Additional charges apply if incurred.',
      '3. Apex Global Logistics Co. is not responsible for checking/verifying shipping documents.',
      '4. Air freight volume ratio: 1:6 (1 CBM = 167 KG).',
      '5. Rates are valid only for mentioned cargo details. Changes may result in price variations.',
      '6. Secondary screening at origin, if required, will incur additional charges.',
      '7. Rates are subject to applicable surcharges (FSC, SSC, WRS) in the tariff at shipment time. Changes will be applied as actual.',
      '8. Quoted rates are subject to applicable surcharges in effect at shipment time. Only surcharges included in the current tariff at quotation time are covered.',
      '9. All shipments are subject to re-weighing and re-measurement by the airline or subcontractors.',
      '10. Origin and destination local charges are additional if not included in the quotation.',
      '11. Rates are subject to space and booking availability at shipment time.',
      '12. Insurance is excluded. Shipper/consignee must arrange cargo insurance.',
      '13. Quoted rates supersede prior quotations and oral agreements/discussions pertaining to the quoted rates.',
      '14. Shipper/consignee must provide all necessary shipment documents.',
    ].join('\n');
  }

  if (m === 'SEA') {
    return [
      'Sea Freight Terms & Conditions:',
      '1. Subject to local charges and agent handling fee.',
      '2. Subject to WRS (if applicable).',
      '3. Rates are valid only for mentioned cargo details; any change may result in price variation and will be charged proportionately.',
      '4. Rates are subject to space and equipment availability.',
      '5. Rates are subject to general cargo and weight acceptance by carrier. Please provide weight.',
      '6. Packing/crating will be extra if required.',
      '7. Subject to VGM (if applicable).',
      '8. Offer valid for 15 days unless specified otherwise.',
      '9. Congestion surcharge at Shuwaikh Port (if applicable).',
      '10. Applicable for general cargo and stackable cargo only.',
      '11. Apex Global Logistics Co. will not be responsible for delays from liners, port authorities, or force majeure conditions.',
      '12. Insurance is not included. Shipper or consignee must arrange it. If Apex arranges it, additional cost will apply.',
      '13. Payment terms: On arrival of cargo.',
    ].join('\n');
  }

  return [
    'Common Conditions:',
    '1. Validity: Rates are valid until the date stated above and subject to carrier/space availability.',
    '2. Duties & Taxes: Local customs duties, VAT, inspection, and storage/demurrage charges are excluded unless specified.',
    '3. Insurance: Cargo insurance is not included unless explicitly quoted.',
  ].join('\n');
}
