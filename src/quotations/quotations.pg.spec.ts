import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ChargeCategory,
  CostingVersionStatus,
  EnquiryStatus,
  PrismaClient,
  QuotationStatus,
  QuotationVersionStatus,
  TaxScope,
  TransportMode,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { CostingsService } from '../costings/costings.service.js';
import { PrismaService } from '../database/prisma.service.js';
import { QuotationsService } from './quotations.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('Quotations PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let prisma2: PrismaClient;
  let prisma3: PrismaClient;
  let service: QuotationsService;
  let service2: QuotationsService;
  let costingsService: CostingsService;

  const runSuffix = randomUUID().slice(0, 6).toUpperCase();
  const testStartTime = new Date();

  let actorId: string;
  let customerId: string;
  let otherCustomerId: string;
  let enquiryId: string;
  let otherEnquiryId: string;
  let baseCurrencyId: string;
  let foreignCurrencyId: string;
  let inactiveCurrencyId: string;
  let chargeCode1Id: string;
  let chargeCode2Id: string;
  let inactiveChargeCodeId: string;
  let taxPerLineId: string;
  let taxPerDocId: string;
  let inactiveTaxId: string;
  let activeQuoteTplId: string;
  let inactiveQuoteTplId: string;
  let nonQuoteTplId: string;

  const createdQuotationIds: string[] = [];
  const createdCostingIds: string[] = [];
  const createdExchangeRateIds: string[] = [];
  const createdTemplateIds: string[] = [];
  const createdTaxTypeIds: string[] = [];
  const createdChargeCodeIds: string[] = [];
  const createdCurrencyIds: string[] = [];

  beforeAll(async () => {
    prisma = new PrismaClient();
    prisma2 = new PrismaClient();
    prisma3 = new PrismaClient();
    await prisma.$connect();
    await prisma2.$connect();
    await prisma3.$connect();

    service = new QuotationsService(prisma as unknown as PrismaService);
    service2 = new QuotationsService(prisma2 as unknown as PrismaService);
    costingsService = new CostingsService(prisma as unknown as PrismaService);

    const admin = await prisma.user.findFirstOrThrow({
      where: { isActive: true },
      orderBy: { createdAt: 'asc' },
    });
    actorId = admin.id;

    const c1 = await prisma.customer.create({
      data: {
        code: `QUOCU1-${runSuffix}`,
        name: `Quotation Customer 1 ${runSuffix}`,
        isActive: true,
      },
    });
    customerId = c1.id;

    const c2 = await prisma.customer.create({
      data: {
        code: `QUOCU2-${runSuffix}`,
        name: `Quotation Customer 2 ${runSuffix}`,
        isActive: true,
      },
    });
    otherCustomerId = c2.id;

    const enq1 = await prisma.salesEnquiry.create({
      data: {
        enquiryNo: `QUOENQ1-${runSuffix}`,
        customerId,
        mode: TransportMode.SEA,
        status: EnquiryStatus.OPEN,
      },
    });
    enquiryId = enq1.id;

    const enq2 = await prisma.salesEnquiry.create({
      data: {
        enquiryNo: `QUOENQ2-${runSuffix}`,
        customerId: otherCustomerId,
        mode: TransportMode.AIR,
        status: EnquiryStatus.OPEN,
      },
    });
    otherEnquiryId = enq2.id;

    const activeCfg = await prisma.accountingConfig.findFirst({
      where: { isActive: true },
      select: { baseCurrencyId: true },
    });
    if (activeCfg) {
      baseCurrencyId = activeCfg.baseCurrencyId;
    } else {
      const existingBase = await prisma.currency.findFirst({
        where: { isBase: true, isActive: true },
      });
      if (existingBase) {
        baseCurrencyId = existingBase.id;
      } else {
        const bc = await prisma.currency.create({
          data: {
            code: `QB${runSuffix.slice(0, 1)}`,
            name: `Quote Base ${runSuffix}`,
            decimalPlaces: 3,
            isBase: true,
            isActive: true,
          },
        });
        baseCurrencyId = bc.id;
        createdCurrencyIds.push(bc.id);
      }
    }

    const fc = await prisma.currency.create({
      data: {
        code: `QF${runSuffix.slice(0, 1)}`,
        name: `Quote Foreign ${runSuffix}`,
        decimalPlaces: 2,
        isBase: false,
        isActive: true,
      },
    });
    foreignCurrencyId = fc.id;
    createdCurrencyIds.push(fc.id);

    const ic = await prisma.currency.create({
      data: {
        code: `QI${runSuffix.slice(0, 1)}`,
        name: `Quote Inactive ${runSuffix}`,
        decimalPlaces: 2,
        isBase: false,
        isActive: false,
      },
    });
    inactiveCurrencyId = ic.id;
    createdCurrencyIds.push(ic.id);

    const cc1 = await prisma.chargeCode.create({
      data: {
        code: `QCC1-${runSuffix}`,
        name: `Ocean Freight ${runSuffix}`,
        category: ChargeCategory.FREIGHT,
        isActive: true,
      },
    });
    chargeCode1Id = cc1.id;
    createdChargeCodeIds.push(cc1.id);

    const cc2 = await prisma.chargeCode.create({
      data: {
        code: `QCC2-${runSuffix}`,
        name: `Documentation Fee ${runSuffix}`,
        category: ChargeCategory.DOCUMENTATION,
        isActive: true,
      },
    });
    chargeCode2Id = cc2.id;
    createdChargeCodeIds.push(cc2.id);

    const icc = await prisma.chargeCode.create({
      data: {
        code: `QCCI-${runSuffix}`,
        name: `Inactive Charge ${runSuffix}`,
        category: ChargeCategory.OTHER,
        isActive: false,
      },
    });
    inactiveChargeCodeId = icc.id;
    createdChargeCodeIds.push(icc.id);

    const t1 = await prisma.taxType.create({
      data: {
        code: `QVAT5-${runSuffix}`,
        name: `Line VAT 5% ${runSuffix}`,
        percentage: 5,
        scope: TaxScope.PER_CHARGE_CODE,
        isActive: true,
      },
    });
    taxPerLineId = t1.id;
    createdTaxTypeIds.push(t1.id);

    const tDoc = await prisma.taxType.create({
      data: {
        code: `QDOC5-${runSuffix}`,
        name: `Doc VAT ${runSuffix}`,
        percentage: 5,
        scope: TaxScope.PER_DOCUMENT,
        isActive: true,
      },
    });
    taxPerDocId = tDoc.id;
    createdTaxTypeIds.push(tDoc.id);

    const tInac = await prisma.taxType.create({
      data: {
        code: `QINAC-${runSuffix}`,
        name: `Inactive Tax ${runSuffix}`,
        percentage: 10,
        scope: TaxScope.PER_CHARGE_CODE,
        isActive: false,
      },
    });
    inactiveTaxId = tInac.id;
    createdTaxTypeIds.push(tInac.id);

    const tpl1 = await prisma.documentTemplate.create({
      data: {
        code: `QTPL-${runSuffix}`,
        name: `Standard Quotation Template ${runSuffix}`,
        documentType: 'QUOTATION',
        templateContent: '<p>Quotation</p>',
        isActive: true,
      },
    });
    activeQuoteTplId = tpl1.id;
    createdTemplateIds.push(tpl1.id);

    const tplInac = await prisma.documentTemplate.create({
      data: {
        code: `QTPLI-${runSuffix}`,
        name: `Inactive Quotation Template ${runSuffix}`,
        documentType: 'QUOTATION',
        templateContent: '<p>Old</p>',
        isActive: false,
      },
    });
    inactiveQuoteTplId = tplInac.id;
    createdTemplateIds.push(tplInac.id);

    const tplBol = await prisma.documentTemplate.create({
      data: {
        code: `QBOL-${runSuffix}`,
        name: `BOL Template ${runSuffix}`,
        documentType: 'BILL_OF_LADING',
        templateContent: '<p>BOL</p>',
        isActive: true,
      },
    });
    nonQuoteTplId = tplBol.id;
    createdTemplateIds.push(tplBol.id);
  });

  afterAll(async () => {
    if (createdQuotationIds.length > 0) {
      await prisma.quotationLine.deleteMany({
        where: { quotationVersion: { quotationId: { in: createdQuotationIds } } },
      });
      await prisma.quotation.updateMany({
        where: { id: { in: createdQuotationIds } },
        data: { currentVersionId: null, approvedVersionId: null },
      });
      await prisma.quotationVersion.deleteMany({
        where: { quotationId: { in: createdQuotationIds } },
      });
      await prisma.quotation.deleteMany({
        where: { id: { in: createdQuotationIds } },
      });
    }
    if (createdCostingIds.length > 0) {
      await prisma.costingLine.deleteMany({
        where: { costingVersion: { costingId: { in: createdCostingIds } } },
      });
      await prisma.costing.updateMany({
        where: { id: { in: createdCostingIds } },
        data: { currentVersionId: null },
      });
      await prisma.costingVersion.deleteMany({
        where: { costingId: { in: createdCostingIds } },
      });
      await prisma.costing.deleteMany({
        where: { id: { in: createdCostingIds } },
      });
    }
    await prisma.salesEnquiry.deleteMany({
      where: { id: { in: [enquiryId, otherEnquiryId] } },
    });
    await prisma.customer.deleteMany({
      where: { id: { in: [customerId, otherCustomerId] } },
    });
    if (createdTemplateIds.length > 0) {
      await prisma.documentTemplate.deleteMany({
        where: { id: { in: createdTemplateIds } },
      });
    }
    if (createdTaxTypeIds.length > 0) {
      await prisma.taxType.deleteMany({
        where: { id: { in: createdTaxTypeIds } },
      });
    }
    if (createdChargeCodeIds.length > 0) {
      await prisma.chargeCode.deleteMany({
        where: { id: { in: createdChargeCodeIds } },
      });
    }
    if (createdExchangeRateIds.length > 0) {
      await prisma.exchangeRate.deleteMany({
        where: { id: { in: createdExchangeRateIds } },
      });
    }
    if (createdCurrencyIds.length > 0) {
      await prisma.currency.deleteMany({
        where: { id: { in: createdCurrencyIds } },
      });
    }
    await prisma.auditLog.deleteMany({
      where: {
        module: { in: ['QUOTATIONS', 'COSTINGS'] },
        createdAt: { gte: testStartTime },
      },
    });
    await prisma.$disconnect();
    await prisma2.$disconnect();
    await prisma3.$disconnect();
  });

  it('creates quotation + DRAFT v1, validates masters/templates/tax scope, preserves tax & FX snapshots, updates draft, and enforces locks/rollback', async () => {
    // Reject inactive currency, inactive chargeCode, inactive taxType, PER_DOCUMENT tax, inactive/non-quotation template
    await expect(
      service.createQuotation(
        {
          quotationNo: `QUO-IC-${runSuffix}`,
          enquiryId,
          currencyId: inactiveCurrencyId,
          exchangeRateSnapshot: 1,
          validUntil: '2026-12-31',
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      service.createQuotation(
        {
          quotationNo: `QUO-ICC-${runSuffix}`,
          enquiryId,
          currencyId: baseCurrencyId,
          validUntil: '2026-12-31',
          lines: [
            {
              lineNo: 1,
              chargeCodeId: inactiveChargeCodeId,
              quantity: 1,
              unitPrice: 100,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      service.createQuotation(
        {
          quotationNo: `QUO-ITAX-${runSuffix}`,
          enquiryId,
          currencyId: baseCurrencyId,
          validUntil: '2026-12-31',
          lines: [
            {
              lineNo: 1,
              chargeCodeId: chargeCode1Id,
              quantity: 1,
              unitPrice: 100,
              taxTypeId: inactiveTaxId,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      service.createQuotation(
        {
          quotationNo: `QUO-DOCTAX-${runSuffix}`,
          enquiryId,
          currencyId: baseCurrencyId,
          validUntil: '2026-12-31',
          lines: [
            {
              lineNo: 1,
              chargeCodeId: chargeCode1Id,
              quantity: 1,
              unitPrice: 100,
              taxTypeId: taxPerDocId,
            },
          ],
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      service.createQuotation(
        {
          quotationNo: `QUO-ITPL-${runSuffix}`,
          enquiryId,
          currencyId: baseCurrencyId,
          documentTemplateId: inactiveQuoteTplId,
          validUntil: '2026-12-31',
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    await expect(
      service.createQuotation(
        {
          quotationNo: `QUO-BOLTPL-${runSuffix}`,
          enquiryId,
          currencyId: baseCurrencyId,
          documentTemplateId: nonQuoteTplId,
          validUntil: '2026-12-31',
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // Mismatched customerId vs enquiry.customerId -> 422
    await expect(
      service.createQuotation(
        {
          quotationNo: `QUO-BADCU-${runSuffix}`,
          enquiryId,
          customerId: otherCustomerId,
          currencyId: baseCurrencyId,
          validUntil: '2026-12-31',
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // Valid Quotation creation inheriting customerId from SalesEnquiry
    const created = await service.createQuotation(
      {
        quotationNo: `quo-main-${runSuffix}`,
        enquiryId,
        documentTemplateId: activeQuoteTplId,
        currencyId: baseCurrencyId,
        validUntil: '2026-12-31',
        lines: [
          {
            lineNo: 1,
            chargeCodeId: chargeCode1Id,
            description: 'Main Freight',
            quantity: 2,
            unitPrice: 100,
            taxTypeId: taxPerLineId,
          },
          {
            lineNo: 2,
            chargeCodeId: chargeCode2Id,
            description: 'Docs',
            quantity: 1,
            unitPrice: 50,
          },
        ],
      },
      actorId,
    );
    createdQuotationIds.push(created.id);

    expect(created.quotationNo).toBe(`QUO-MAIN-${runSuffix}`);
    expect(created.customerId).toBe(customerId);
    expect(created.status).toBe(QuotationStatus.DRAFT);
    expect(created.versions).toHaveLength(1);
    const v1 = created.versions[0];
    expect(v1.versionNo).toBe(1);
    expect(v1.status).toBe(QuotationVersionStatus.DRAFT);
    expect(v1.isLocked).toBe(false);
    expect(v1.subtotal.toString()).toBe('250');
    expect(v1.taxTotal.toString()).toBe('10');
    expect(v1.totalAmount.toString()).toBe('260');
    expect(v1.lines[0].taxPercentageSnapshot?.toString()).toBe('5');
    expect(v1.lines[0].taxAmount.toString()).toBe('10');
    expect(v1.lines[0].lineTotal.toString()).toBe('210');

    // List & Detail
    const listed = await service.listQuotations({
      enquiryId,
      customerId,
      status: QuotationStatus.DRAFT,
      search: `QUO-MAIN-${runSuffix}`,
    });
    expect(listed.data.map((q) => q.id)).toContain(created.id);

    const detail = await service.getQuotationById(created.id);
    expect(detail.id).toBe(created.id);

    // Mutate TaxType master percentage from 5% -> 15%: v1 snapshot must remain 5%, while new version uses 15% (TAX-04 / TAX-05)
    await prisma.taxType.update({
      where: { id: taxPerLineId },
      data: { percentage: 15 },
    });

    const v1DetailAfterTaxChange = await service.getQuotationById(created.id);
    expect(
      v1DetailAfterTaxChange.versions[0].lines[0].taxPercentageSnapshot?.toString(),
    ).toBe('5');
    expect(v1DetailAfterTaxChange.versions[0].taxTotal.toString()).toBe('10');

    // Lock v1 & mark APPROVED to verify locked/non-DRAFT edit rejection (409) and preservation
    await prisma.quotationVersion.update({
      where: { id: v1.id },
      data: { isLocked: true, status: QuotationVersionStatus.APPROVED },
    });

    await expect(
      service.updateDraftVersion(
        created.id,
        v1.id,
        { validUntil: '2027-01-15' },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    // Cross-quotation ownership check -> 404
    await expect(
      service.updateDraftVersion(
        randomUUID(),
        v1.id,
        { validUntil: '2027-01-15' },
        actorId,
      ),
    ).rejects.toThrow(NotFoundException);

    // Create v2 with ExchangeRate lookup (expired rejected, active succeeds) + new 15% TaxType rate
    const expiredFx = await prisma.exchangeRate.create({
      data: {
        fromCurrencyId: foreignCurrencyId,
        toCurrencyId: baseCurrencyId,
        rate: 0.3,
        effectiveFrom: new Date('2020-01-01T00:00:00.000Z'),
        effectiveTo: new Date('2020-12-31T00:00:00.000Z'),
      },
    });
    createdExchangeRateIds.push(expiredFx.id);

    await expect(
      service.createVersion(
        created.id,
        {
          currencyId: foreignCurrencyId,
          validUntil: '2027-02-01',
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    const activeFx = await prisma.exchangeRate.create({
      data: {
        fromCurrencyId: foreignCurrencyId,
        toCurrencyId: baseCurrencyId,
        rate: 0.308,
        effectiveFrom: new Date('2024-01-01T00:00:00.000Z'),
        effectiveTo: null,
      },
    });
    createdExchangeRateIds.push(activeFx.id);

    const withV2 = await service.createVersion(
      created.id,
      {
        currencyId: foreignCurrencyId,
        validUntil: '2027-02-01',
        lines: [
          {
            lineNo: 1,
            chargeCodeId: chargeCode1Id,
            quantity: 1,
            unitPrice: 200,
            taxTypeId: taxPerLineId,
          },
        ],
      },
      actorId,
    );
    expect(withV2.versions.map((v) => v.versionNo)).toEqual([2, 1]);
    expect(withV2.currentVersionId).toBe(withV2.versions[0].id);
    expect(withV2.versions[0].exchangeRateSnapshot.toString()).toBe('0.308');
    expect(withV2.versions[0].lines[0].taxPercentageSnapshot?.toString()).toBe(
      '15',
    );
    expect(withV2.versions[0].taxTotal.toString()).toBe('30');
    expect(withV2.versions[0].totalAmount.toString()).toBe('230');
    // Historical v1 still preserved
    expect(withV2.versions[1].taxTotal.toString()).toBe('10');
    expect(withV2.versions[1].lines[0].taxPercentageSnapshot?.toString()).toBe(
      '5',
    );

    // Update DRAFT v2
    const updatedV2 = await service.updateDraftVersion(
      created.id,
      withV2.versions[0].id,
      {
        validUntil: '2027-03-01',
        lines: [
          {
            lineNo: 1,
            chargeCodeId: chargeCode1Id,
            quantity: 2,
            unitPrice: 150,
            taxTypeId: taxPerLineId,
          },
        ],
      },
      actorId,
    );
    expect(updatedV2.versions[0].subtotal.toString()).toBe('300');
    expect(updatedV2.versions[0].taxTotal.toString()).toBe('45');
    expect(updatedV2.versions[0].totalAmount.toString()).toBe('345');

    // AuditLog rollback on invalid actorId
    const rbNo = `QUO-RB-${runSuffix}`;
    await expect(
      service.createQuotation(
        {
          quotationNo: rbNo,
          enquiryId,
          currencyId: baseCurrencyId,
          validUntil: '2026-12-31',
        },
        randomUUID(),
      ),
    ).rejects.toThrow();
    expect(
      await prisma.quotation.findUnique({ where: { quotationNo: rbNo } }),
    ).toBeNull();
  });

  it('enforces CostingVersion same-enquiry validation and safe approval-state gating', async () => {
    const costing1 = await costingsService.createCosting(
      {
        costingNo: `QCOST1-${runSuffix}`,
        enquiryId,
        currencyId: baseCurrencyId,
        marginPercent: 20,
        validUntil: '2026-12-31',
        lines: [
          {
            lineNo: 1,
            chargeCodeId: chargeCode1Id,
            buyingRate: 100,
            sellingRate: 120,
            currencyId: baseCurrencyId,
          },
        ],
      },
      actorId,
    );
    createdCostingIds.push(costing1.id);

    const costingOther = await costingsService.createCosting(
      {
        costingNo: `QCOST2-${runSuffix}`,
        enquiryId: otherEnquiryId,
        currencyId: baseCurrencyId,
        marginPercent: 0,
        validUntil: '2026-12-31',
      },
      actorId,
    );
    createdCostingIds.push(costingOther.id);

    // Reject DRAFT CostingVersion -> 422 (approval gate)
    await expect(
      service.createQuotation(
        {
          quotationNo: `QUO-CVDRAFT-${runSuffix}`,
          enquiryId,
          costingVersionId: costing1.versions[0].id,
          currencyId: baseCurrencyId,
          validUntil: '2026-12-31',
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // Mark costingOther v1 APPROVED+locked -> still rejected on enquiryId due to cross-enquiry mismatch (422)
    await prisma.costingVersion.update({
      where: { id: costingOther.versions[0].id },
      data: { status: CostingVersionStatus.APPROVED, isLocked: true },
    });
    await expect(
      service.createQuotation(
        {
          quotationNo: `QUO-CVXENQ-${runSuffix}`,
          enquiryId,
          costingVersionId: costingOther.versions[0].id,
          currencyId: baseCurrencyId,
          validUntil: '2026-12-31',
        },
        actorId,
      ),
    ).rejects.toThrow(UnprocessableEntityException);

    // Mark costing1 v1 APPROVED+locked -> accepted cleanly and survives later Costing v2 revisions
    await prisma.costingVersion.update({
      where: { id: costing1.versions[0].id },
      data: { status: CostingVersionStatus.APPROVED, isLocked: true },
    });
    const linked = await service.createQuotation(
      {
        quotationNo: `QUO-CVOK-${runSuffix}`,
        enquiryId,
        costingVersionId: costing1.versions[0].id,
        currencyId: baseCurrencyId,
        validUntil: '2026-12-31',
        lines: [
          {
            lineNo: 1,
            chargeCodeId: chargeCode1Id,
            quantity: 1,
            unitPrice: 120,
          },
        ],
      },
      actorId,
    );
    createdQuotationIds.push(linked.id);
    expect(linked.versions[0].costingVersionId).toBe(costing1.versions[0].id);

    // Creating Costing v2 does not mutate linked Quotation v1 snapshot
    await costingsService.createVersion(
      costing1.id,
      {
        currencyId: baseCurrencyId,
        marginPercent: 25,
        validUntil: '2027-01-31',
        lines: [
          {
            lineNo: 1,
            chargeCodeId: chargeCode1Id,
            buyingRate: 150,
            sellingRate: 200,
            currencyId: baseCurrencyId,
          },
        ],
      },
      actorId,
    );
    const reloaded = await service.getQuotationById(linked.id);
    expect(reloaded.versions[0].totalAmount.toString()).toBe('120');
  });

  it('serializes concurrent QuotationVersion creation across independent connections via Quotation FOR UPDATE', async () => {
    const base = await service.createQuotation(
      {
        quotationNo: `QUO-CONC-${runSuffix}`,
        enquiryId,
        currencyId: baseCurrencyId,
        validUntil: '2026-12-31',
      },
      actorId,
    );
    createdQuotationIds.push(base.id);

    let releaseLock!: () => void;
    const paused = new Promise<void>((r) => {
      releaseLock = r;
    });
    let locked!: () => void;
    const lockedPromise = new Promise<void>((r) => {
      locked = r;
    });

    const tx1 = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM quotations WHERE id = ${base.id}::uuid FOR UPDATE`;
      locked();
      await paused;
      const v2 = await tx.quotationVersion.create({
        data: {
          quotationId: base.id,
          versionNo: 2,
          currencyId: baseCurrencyId,
          exchangeRateSnapshot: 1,
          subtotal: 0,
          taxTotal: 0,
          totalAmount: 0,
          validUntil: new Date('2026-12-31T00:00:00.000Z'),
          status: QuotationVersionStatus.DRAFT,
          isLocked: false,
          createdById: actorId,
        },
      });
      await tx.quotation.update({
        where: { id: base.id },
        data: { currentVersionId: v2.id },
      });
      return v2;
    });

    await lockedPromise;
    const v3Promise = service2.createVersion(
      base.id,
      {
        currencyId: baseCurrencyId,
        validUntil: '2027-01-31',
      },
      actorId,
    );

    let blockedObserved = false;
    try {
      for (let i = 0; i < 40; i++) {
        const blocked = await prisma3.$queryRaw<
          Array<{ pid: number; blocking_pids: number[] }>
        >`
          SELECT a.pid, pg_blocking_pids(a.pid) AS blocking_pids
          FROM pg_stat_activity a
          WHERE a.datname = current_database()
            AND a.pid <> pg_backend_pid()
            AND a.wait_event_type = 'Lock'
            AND a.query LIKE '%quotations%'
            AND COALESCE(array_length(pg_blocking_pids(a.pid), 1), 0) > 0
        `;
        if (blocked.length > 0 && blocked[0].blocking_pids.length > 0) {
          blockedObserved = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
    } finally {
      releaseLock();
    }

    expect(blockedObserved).toBe(true);
    await tx1;
    const afterV3 = await v3Promise;
    expect(afterV3.versions.map((v) => v.versionNo)).toEqual([3, 2, 1]);
  });
});
