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
      return 'Per kg';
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

  const common = [
    'Common Conditions:',
    '1. Validity: Rates are valid until the date stated above and subject to carrier/space availability.',
    '2. Duties & Taxes: Local customs duties, VAT, inspection, and storage/demurrage charges are excluded unless specified.',
    '3. Insurance: Cargo insurance is not included unless explicitly quoted.',
  ];

  let modeSpecific: string[] = [];
  if (l === 'COURIER') {
    modeSpecific = [
      'Courier Conditions:',
      '- Chargeable weight is calculated on actual vs. volumetric weight (L x W x H / 5000), whichever is higher.',
      '- Prohibited or restricted dangerous goods are excluded.',
    ];
  } else if (m === 'AIR') {
    modeSpecific = [
      'Air Freight Conditions:',
      '- Chargeable weight is based on gross vs. volumetric weight (1:167 / 6000 cm3/kg), whichever is higher.',
      '- Rates are subject to airline fuel/security surcharges prevailing at the time of uplift.',
    ];
  } else if (m === 'SEA') {
    modeSpecific = [
      l === 'FCL' || l === 'FCL_EMPTY'
        ? 'Sea FCL Conditions:'
        : 'Sea LCL / FCL Conditions:',
      l === 'FCL' || l === 'FCL_EMPTY'
        ? '- Container freight is quoted per container; free time at destination is as per carrier tariff.'
        : '- LCL freight is calculated per CBM or 1,000 kg (W/M), whichever is higher.',
      '- Subject to carrier BAF/CAF/PSS and port congestion surcharges at time of shipment.',
    ];
  }

  return [...modeSpecific, ...common].join('\n');
}
