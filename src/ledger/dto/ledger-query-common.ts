import {
  registerDecorator,
  type ValidationArguments,
  type ValidationOptions,
} from 'class-validator';

/**
 * Phase 3A.6 General Ledger Reporting Accounting Rules (preserved for Stage 3A.6-B/C):
 * 1. Reporting includes journals with status POSTED and REVERSED.
 * 2. Reporting excludes DRAFT, PENDING_APPROVAL, and VOIDED.
 * 3. A reversed original (REVERSED) and its separately posted reversal (POSTED) both contribute to the ledger.
 * 4. A reversal affects the period/date in which that reversal was posted.
 * 5. Opening balance and period movement must use the same selected date basis.
 * 6. Financial totals and running balances use debitBase and creditBase.
 * 7. Do not automatically reset revenue or expense balances at fiscal-year boundaries.
 * 8. Do not generate retained-earnings closing entries in this stage.
 * 9. Inactive accounts must remain available for historical reporting.
 * 10. Dimension-filtered Trial Balance results are analytical subsets and must not be assumed to reconcile.
 */

export enum LedgerDateBasis {
  POSTING_DATE = 'POSTING_DATE',
  ENTRY_DATE = 'ENTRY_DATE',
}

export function transformQueryBoolean({
  obj,
  key,
}: {
  obj: Record<string, unknown>;
  key: string;
}): unknown {
  const raw = obj?.[key];
  if (raw === true || raw === 'true') {
    return true;
  }
  if (raw === false || raw === 'false') {
    return false;
  }
  return raw;
}

export function IsToDateOnOrAfterFromDate(
  fromField = 'fromDate',
  validationOptions?: ValidationOptions,
) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isToDateOnOrAfterFromDate',
      target: object.constructor,
      propertyName,
      constraints: [fromField],
      options: validationOptions,
      validator: {
        validate(value: unknown, args: ValidationArguments) {
          const [relatedPropertyName] = args.constraints as [string];
          const fromRaw = (args.object as Record<string, unknown>)[
            relatedPropertyName
          ];
          if (
            typeof fromRaw !== 'string' ||
            typeof value !== 'string' ||
            fromRaw.length === 0 ||
            value.length === 0
          ) {
            return true;
          }
          const fromTime = Date.parse(fromRaw);
          const toTime = Date.parse(value);
          if (Number.isNaN(fromTime) || Number.isNaN(toTime)) {
            return true;
          }
          return fromTime <= toTime;
        },
        defaultMessage(args: ValidationArguments) {
          const [relatedPropertyName] = args.constraints as [string];
          return `${relatedPropertyName} must not be later than ${args.property}`;
        },
      },
    });
  };
}
