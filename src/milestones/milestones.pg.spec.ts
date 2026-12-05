import { ConflictException, NotFoundException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type { PrismaService } from '../database/prisma.service.js';
import { MilestonesService } from './milestones.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('MilestonesService PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let service: MilestonesService;

  let userId: string;
  let job1Id: string;
  let job2Id: string;

  beforeAll(async () => {
    prisma = new PrismaClient({
      datasources: { db: { url: testDbUrl } },
    });
    await prisma.$connect();

    const [dbRow] = await prisma.$queryRawUnsafe<Array<{ db: string }>>(
      'SELECT current_database() AS db',
    );
    if (dbRow?.db !== 'freight_forwarding_erp_test') {
      throw new Error(`Refusing to run PG tests against database "${dbRow?.db}"`);
    }

    service = new MilestonesService(prisma as unknown as PrismaService);

    const suffix = randomUUID().slice(0, 8);
    const user = await prisma.user.create({
      data: { name: 'MS User', email: `ms-${suffix}@example.com`, passwordHash: 'h' },
    });
    userId = user.id;

    let currencyCode: string | null = null;
    for (let attempt = 0; attempt < 15; attempt++) {
      const candidate = `MS${randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase()}`;
      const existing = await prisma.currency.findUnique({
        where: { code: candidate },
        select: { id: true },
      });
      if (!existing) {
        currencyCode = candidate;
        break;
      }
    }
    if (!currencyCode) {
      throw new Error('Failed to allocate an unused 10-character currency code after 15 attempts');
    }

    const currency = await prisma.currency.create({
      data: { code: currencyCode, name: `Curr ${suffix}`, symbol: '$' },
    });
    const customer = await prisma.customer.create({
      data: { code: `MCUST-${suffix}`, name: `MCust ${suffix}` },
    });
    const enquiry = await prisma.salesEnquiry.create({
      data: { enquiryNo: `MENQ-${suffix}`, customerId: customer.id, mode: 'SEA' },
    });
    const quotation = await prisma.quotation.create({
      data: { quotationNo: `MQT-${suffix}`, customerId: customer.id, enquiryId: enquiry.id },
    });
    const qv1 = await prisma.quotationVersion.create({
      data: {
        quotationId: quotation.id,
        versionNo: 1,
        currencyId: currency.id,
        exchangeRateSnapshot: 1,
        subtotal: 100,
        taxTotal: 0,
        totalAmount: 100,
        validUntil: new Date('2027-01-01'),
      },
    });
    const qv2 = await prisma.quotationVersion.create({
      data: {
        quotationId: quotation.id,
        versionNo: 2,
        currencyId: currency.id,
        exchangeRateSnapshot: 1,
        subtotal: 100,
        taxTotal: 0,
        totalAmount: 100,
        validUntil: new Date('2027-01-01'),
      },
    });
    const b1 = await prisma.booking.create({
      data: {
        bookingNo: `MB1-${suffix}`,
        quotationVersionId: qv1.id,
        customerId: customer.id,
        mode: 'SEA',
      },
    });
    const b2 = await prisma.booking.create({
      data: {
        bookingNo: `MB2-${suffix}`,
        quotationVersionId: qv2.id,
        customerId: customer.id,
        mode: 'SEA',
      },
    });
    const job1 = await prisma.job.create({
      data: {
        jobNo: `MJ1-${suffix}`,
        bookingId: b1.id,
        customerId: customer.id,
        mode: 'SEA',
        currencyId: currency.id,
        exchangeRateSnapshot: 1,
        budgetRevenueTotal: 100,
        budgetCostTotal: 50,
      },
    });
    const job2 = await prisma.job.create({
      data: {
        jobNo: `MJ2-${suffix}`,
        bookingId: b2.id,
        customerId: customer.id,
        mode: 'SEA',
        currencyId: currency.id,
        exchangeRateSnapshot: 1,
        budgetRevenueTotal: 100,
        budgetCostTotal: 50,
      },
    });
    job1Id = job1.id;
    job2Id = job2.id;
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.$disconnect();
    }
  });

  it('supports concurrent repeated occurrences, sequence reuse after cancellation, and full history', async () => {
    const suffix = randomUUID().slice(0, 6).toUpperCase();
    const transshipment = await service.createMilestoneType(
      {
        code: `TS_${suffix}`,
        name: 'Transshipment',
        mode: 'SEA',
        defaultSequence: 3,
        allowMultiple: true,
        isMandatoryForClosure: false,
      },
      userId,
    );

    const [m1, m2] = await Promise.all([
      service.createJobMilestone(
        job1Id,
        { milestoneTypeId: transshipment.id, location: 'Jebel Ali' },
        userId,
      ),
      service.createJobMilestone(
        job1Id,
        { milestoneTypeId: transshipment.id, location: 'Port Said' },
        userId,
      ),
    ]);

    expect([m1.occurrenceNo, m2.occurrenceNo].sort((a, b) => a - b)).toEqual([1, 2]);
    expect([m1.sequenceNo, m2.sequenceNo].sort((a, b) => a - b)).toEqual([3, 4]);

    // Cancel whichever occurrence received seq 3 -> history preserved, seq 3 becomes reusable
    const seq3Milestone = m1.sequenceNo === 3 ? m1 : m2;
    const cancelled = await service.cancelJobMilestone(
      job1Id,
      seq3Milestone.id,
      { reason: 'Port skipped' },
      userId,
    );
    expect(cancelled.sequenceNo).toBe(3);
    expect(cancelled.status).toBe('CANCELLED');

    const m3 = await service.createJobMilestone(
      job1Id,
      { milestoneTypeId: transshipment.id, sequenceNo: 3, location: 'Rotterdam' },
      userId,
    );
    expect(m3.sequenceNo).toBe(3);

    const history = await service.getJobMilestoneHistory(job1Id, seq3Milestone.id);
    expect(history.map((h) => h.changeType)).toEqual(['CREATED', 'CANCELLED']);

    // Closed job rejection
    await prisma.job.update({
      where: { id: job1Id },
      data: { closureStatus: 'CLOSED', isReadOnly: true },
    });
    await expect(
      service.createJobMilestone(job1Id, { milestoneTypeId: transshipment.id }, userId),
    ).rejects.toThrow(ConflictException);

    // Cross-Job protection
    await expect(service.getJobMilestoneHistory(job2Id, seq3Milestone.id)).rejects.toThrow(
      NotFoundException,
    );
  });
});
