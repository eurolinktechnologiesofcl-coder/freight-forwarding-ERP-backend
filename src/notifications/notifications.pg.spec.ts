import { ConflictException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type { PrismaService } from '../database/prisma.service.js';
import { MilestonesService } from '../milestones/milestones.service.js';
import type { EmailProvider, SendEmailInput } from './email-provider.interface.js';
import { NotificationsService } from './notifications.service.js';

const testDbUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!testDbUrl)('NotificationsService PostgreSQL Integration', () => {
  let prisma: PrismaClient;
  let service: NotificationsService;
  let sentEmails: SendEmailInput[];
  let shouldFailSend = false;

  let userId: string;
  let customerWithEmailAddress: string;
  let jobWithEmailId: string;
  let jobNoEmailId: string;
  let unrelatedJobId: string;
  let unrelatedEmailAddress: string;
  let isolatedCurrencyId: string;
  const createdJobIds: string[] = [];
  const createdCustomerIds: string[] = [];
  const createdCurrencyIds: string[] = [];
  const createdMilestoneTypeIds: string[] = [];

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

    sentEmails = [];
    const mockProvider: EmailProvider = {
      sendEmail: async (input) => {
        if (shouldFailSend) {
          return { status: 'FAILED', errorMessage: 'Simulated SMTP failure' };
        }
        sentEmails.push(input);
        return {
          status: 'ACCEPTED_BY_SMTP',
          providerMessageId: `<pg-${sentEmails.length}@local>`,
          smtpResponse: '250 OK',
        };
      },
    };

    const configService = {
      get: (key: string) => {
        if (key === 'NOTIFICATION_MAX_RETRIES') return '2';
        if (key === 'NOTIFICATION_RETRY_BASE_SECONDS') return '1';
        if (key === 'NOTIFICATION_LEASE_SECONDS') return '60';
        return undefined;
      },
    } as unknown as ConfigService;

    service = new NotificationsService(
      prisma as unknown as PrismaService,
      configService,
      mockProvider,
    );

    const suffix = randomUUID().slice(0, 8);
    const user = await prisma.user.create({
      data: { name: 'Notif User', email: `ntf-${suffix}@example.com`, passwordHash: 'h' },
    });
    userId = user.id;

    const currency = await prisma.currency.create({
      data: { code: `N${suffix.toUpperCase()}`, name: `Curr ${suffix}`, symbol: '$' },
    });
    isolatedCurrencyId = currency.id;
    createdCurrencyIds.push(currency.id);
    customerWithEmailAddress = `sara-${suffix}@example.com`;
    unrelatedEmailAddress = `unrelated-${suffix}@example.com`;

    const custWithEmail = await prisma.customer.create({
      data: {
        code: `NC1-${suffix}`,
        name: `Cust Email ${suffix}`,
        contactPerson: 'Sara',
        email: customerWithEmailAddress,
      },
    });
    const custNoEmail = await prisma.customer.create({
      data: {
        code: `NC2-${suffix}`,
        name: `Cust NoEmail ${suffix}`,
        email: null,
      },
    });
    const custUnrelated = await prisma.customer.create({
      data: {
        code: `NC3-${suffix}`,
        name: `Cust Unrelated ${suffix}`,
        email: unrelatedEmailAddress,
      },
    });
    createdCustomerIds.push(custWithEmail.id, custNoEmail.id, custUnrelated.id);

    const enq = await prisma.salesEnquiry.create({
      data: { enquiryNo: `NENQ-${suffix}`, customerId: custWithEmail.id, mode: 'SEA' },
    });
    const qt = await prisma.quotation.create({
      data: { quotationNo: `NQT-${suffix}`, customerId: custWithEmail.id, enquiryId: enq.id },
    });
    const qv1 = await prisma.quotationVersion.create({
      data: {
        quotationId: qt.id,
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
        quotationId: qt.id,
        versionNo: 2,
        currencyId: currency.id,
        exchangeRateSnapshot: 1,
        subtotal: 100,
        taxTotal: 0,
        totalAmount: 100,
        validUntil: new Date('2027-01-01'),
      },
    });
    const qv3 = await prisma.quotationVersion.create({
      data: {
        quotationId: qt.id,
        versionNo: 3,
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
        bookingNo: `NB1-${suffix}`,
        quotationVersionId: qv1.id,
        customerId: custWithEmail.id,
        mode: 'SEA',
      },
    });
    const b2 = await prisma.booking.create({
      data: {
        bookingNo: `NB2-${suffix}`,
        quotationVersionId: qv2.id,
        customerId: custNoEmail.id,
        mode: 'SEA',
      },
    });
    const b3 = await prisma.booking.create({
      data: {
        bookingNo: `NB3-${suffix}`,
        quotationVersionId: qv3.id,
        customerId: custUnrelated.id,
        mode: 'SEA',
      },
    });
    const job1 = await prisma.job.create({
      data: {
        jobNo: `NJ1-${suffix}`,
        bookingId: b1.id,
        customerId: custWithEmail.id,
        mode: 'SEA',
        currencyId: currency.id,
        exchangeRateSnapshot: 1,
        budgetRevenueTotal: 100,
        budgetCostTotal: 50,
      },
    });
    const job2 = await prisma.job.create({
      data: {
        jobNo: `NJ2-${suffix}`,
        bookingId: b2.id,
        customerId: custNoEmail.id,
        mode: 'SEA',
        currencyId: currency.id,
        exchangeRateSnapshot: 1,
        budgetRevenueTotal: 100,
        budgetCostTotal: 50,
      },
    });
    const job3 = await prisma.job.create({
      data: {
        jobNo: `NJ3-${suffix}`,
        bookingId: b3.id,
        customerId: custUnrelated.id,
        mode: 'SEA',
        currencyId: currency.id,
        exchangeRateSnapshot: 1,
        budgetRevenueTotal: 100,
        budgetCostTotal: 50,
      },
    });
    jobWithEmailId = job1.id;
    jobNoEmailId = job2.id;
    unrelatedJobId = job3.id;
    createdJobIds.push(job1.id, job2.id, job3.id);
  });

  afterAll(async () => {
    if (prisma) {
      const ownedJobs = createdJobIds.filter(Boolean);
      if (ownedJobs.length > 0) {
        const notifs = await prisma.customerNotification.findMany({
          where: { jobId: { in: ownedJobs } },
          select: { id: true },
        });
        const notifIds = notifs.map((n) => n.id);
        if (notifIds.length > 0) {
          await prisma.notificationDeliveryAttempt.deleteMany({
            where: { customerNotificationId: { in: notifIds } },
          });
          await prisma.customerNotification.deleteMany({
            where: { id: { in: notifIds } },
          });
        }
        await prisma.jobMilestoneHistory.deleteMany({
          where: { jobMilestone: { jobId: { in: ownedJobs } } },
        });
        await prisma.jobMilestone.deleteMany({
          where: { jobId: { in: ownedJobs } },
        });
        await prisma.job.deleteMany({ where: { id: { in: ownedJobs } } });
      }
      if (createdMilestoneTypeIds.length > 0) {
        await prisma.milestoneType.deleteMany({
          where: { id: { in: createdMilestoneTypeIds } },
        });
      }
      if (createdCustomerIds.length > 0) {
        await prisma.booking.deleteMany({
          where: { customerId: { in: createdCustomerIds } },
        });
        await prisma.quotationVersion.deleteMany({
          where: { quotation: { customerId: { in: createdCustomerIds } } },
        });
        await prisma.quotation.deleteMany({
          where: { customerId: { in: createdCustomerIds } },
        });
        await prisma.salesEnquiry.deleteMany({
          where: { customerId: { in: createdCustomerIds } },
        });
        await prisma.customer.deleteMany({
          where: { id: { in: createdCustomerIds } },
        });
      }
      if (createdCurrencyIds.length > 0) {
        await prisma.currency.deleteMany({ where: { id: { in: createdCurrencyIds } } });
      }
      if (userId) {
        await prisma.auditLog.deleteMany({ where: { userId } });
        await prisma.user.deleteMany({ where: { id: userId } });
      }
      await prisma.$disconnect();
    }
  });

  it('processes outbox concurrently with SKIP LOCKED, recovers expired leases, tracks attempts, and handles missing email', async () => {
    const suffix = randomUUID().slice(0, 6);

    // Missing email -> SKIPPED_NO_RECIPIENT (satisfies chk_customer_notifications_recipient_or_skip)
    const skipped = await service.enqueueForJobEvent({
      jobId: jobNoEmailId,
      eventType: 'MILESTONE_UPDATED',
      idempotencyKey: `skip-${suffix}`,
      actorId: userId,
    });
    expect(skipped.deliveryStatus).toBe('SKIPPED_NO_RECIPIENT');

    // Concurrent idempotent enqueue -> single DB row
    const [nA, nB] = await Promise.all([
      service.enqueueForJobEvent({
        jobId: jobWithEmailId,
        eventType: 'MILESTONE_UPDATED',
        idempotencyKey: `idem-${suffix}`,
        actorId: userId,
      }),
      service.enqueueForJobEvent({
        jobId: jobWithEmailId,
        eventType: 'MILESTONE_UPDATED',
        idempotencyKey: `idem-${suffix}`,
        actorId: userId,
      }),
    ]);
    expect(nA.id).toBe(nB.id);

    // Enqueue second notification, then run two concurrent workers -> each of our 2 owned notifications claimed once
    const n2 = await service.enqueueForJobEvent({
      jobId: jobWithEmailId,
      eventType: 'POD_UPLOADED',
      idempotencyKey: `pod-${suffix}`,
      actorId: userId,
    });

    const preExistingQueued = await prisma.customerNotification.count({
      where: {
        deliveryStatus: 'QUEUED',
        jobId: { notIn: [jobWithEmailId, jobNoEmailId, unrelatedJobId] },
      },
    });
    const batchSize = preExistingQueued + 10;

    await Promise.all([
      service.processOutboxBatch('worker-1', batchSize),
      service.processOutboxBatch('worker-2', batchSize),
    ]);
    const ownedSentEmails = sentEmails.filter((e) => e.to === customerWithEmailAddress);
    expect(ownedSentEmails).toHaveLength(2);

    const deliveredOwned = await prisma.customerNotification.findMany({
      where: { id: { in: [nA.id, n2.id] } },
    });
    expect(deliveredOwned.every((n) => n.deliveryStatus === 'ACCEPTED_BY_SMTP')).toBe(true);
    for (const notifId of [nA.id, n2.id]) {
      const notifAttempts = await service.getNotificationAttempts(notifId);
      expect(notifAttempts).toHaveLength(1);
      expect(notifAttempts[0].status).toBe('ACCEPTED_BY_SMTP');
    }

    // Expired lease recovery test
    const expiredNotif = await service.enqueueForJobEvent({
      jobId: jobWithEmailId,
      eventType: 'POD_VERIFIED',
      idempotencyKey: `lease-${suffix}`,
      actorId: userId,
    });
    await prisma.customerNotification.update({
      where: { id: expiredNotif.id },
      data: {
        claimedAt: new Date(Date.now() - 120_000),
        claimedBy: 'crashed-worker',
        leaseExpiresAt: new Date(Date.now() - 10_000),
      },
    });

    // Fail once -> RETRIED (attempt 1), then succeed -> ACCEPTED_BY_SMTP (attempt 2)
    shouldFailSend = true;
    await service.processOutboxBatch('worker-recovery', batchSize);
    const afterFail = await prisma.customerNotification.findUniqueOrThrow({
      where: { id: expiredNotif.id },
    });
    expect(afterFail.deliveryStatus).toBe('QUEUED');
    expect(afterFail.retryCount).toBe(1);

    shouldFailSend = false;
    await prisma.customerNotification.update({
      where: { id: expiredNotif.id },
      data: { nextRetryAt: new Date(Date.now() - 1000) },
    });
    await service.processOutboxBatch('worker-recovery', batchSize);
    const afterRecover = await prisma.customerNotification.findUniqueOrThrow({
      where: { id: expiredNotif.id },
    });
    expect(afterRecover.deliveryStatus).toBe('ACCEPTED_BY_SMTP');

    const attempts = await service.getNotificationAttempts(expiredNotif.id);
    expect(attempts.map((a) => [a.attemptNo, a.status])).toEqual([
      [1, 'FAILED'],
      [2, 'ACCEPTED_BY_SMTP'],
    ]);

    // Concurrent manual retry requests on a FAILED notification -> exactly 1 succeeds, 1 gets ConflictException
    const failedNotif = await service.enqueueForJobEvent({
      jobId: jobWithEmailId,
      eventType: 'MILESTONE_UPDATED',
      idempotencyKey: `conc-retry-${suffix}`,
      actorId: userId,
    });
    await prisma.customerNotification.update({
      where: { id: failedNotif.id },
      data: { deliveryStatus: 'FAILED', retryCount: 2 },
    });

    const retryResults = await Promise.allSettled([
      service.retryNotification(failedNotif.id, userId),
      service.retryNotification(failedNotif.id, userId),
    ]);
    expect(retryResults.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejectedRetry = retryResults.filter((r) => r.status === 'rejected');
    expect(rejectedRetry).toHaveLength(1);
    expect((rejectedRetry[0] as PromiseRejectedResult).reason).toBeInstanceOf(ConflictException);

    // Stale worker cannot overwrite newer worker's state when lease is reclaimed
    const staleClaimNotif = await service.enqueueForJobEvent({
      jobId: jobWithEmailId,
      eventType: 'MILESTONE_UPDATED',
      idempotencyKey: `stale-claim-${suffix}`,
      actorId: userId,
    });
    await prisma.customerNotification.update({
      where: { id: staleClaimNotif.id },
      data: {
        claimedAt: new Date(Date.now() - 10_000),
        claimedBy: 'newer-worker',
        leaseExpiresAt: new Date(Date.now() + 60_000),
      },
    });
    const staleOutcome = await (
      service as unknown as {
        deliverClaimedNotification: (
          item: Record<string, unknown>,
          workerId: string,
        ) => Promise<string>;
      }
    ).deliverClaimedNotification(
      {
        id: staleClaimNotif.id,
        job_id: jobWithEmailId,
        customer_id: staleClaimNotif.customerId,
        event_type: 'MILESTONE_UPDATED',
        recipient_name: staleClaimNotif.recipientName,
        recipient_email: staleClaimNotif.recipientEmail,
        subject_snapshot: staleClaimNotif.subjectSnapshot,
        payload_snapshot: staleClaimNotif.payloadSnapshot,
        idempotency_key: staleClaimNotif.idempotencyKey,
        retry_count: 0,
        max_retries: 2,
      },
      'stale-worker',
    );
    expect(staleOutcome).toBe('STALE_CLAIM_LOST');
    const afterStale = await prisma.customerNotification.findUniqueOrThrow({
      where: { id: staleClaimNotif.id },
    });
    expect(afterStale.claimedBy).toBe('newer-worker');
    expect(afterStale.deliveryStatus).toBe('QUEUED');
    expect(afterStale.acceptedAt).toBeNull();

    // Stale worker actually contacted the provider, so its attempt MUST be preserved
    const staleAttempts = await service.getNotificationAttempts(staleClaimNotif.id);
    expect(staleAttempts).toHaveLength(1);
    expect(staleAttempts[0].attemptNo).toBe(1);
    expect(staleAttempts[0].status).toBe('ACCEPTED_BY_SMTP');
    expect(staleAttempts[0].providerMessageId).toBeTruthy();

    // End-to-end automatic milestone notification on create + cancel
    const milestonesService = new MilestonesService(
      prisma as unknown as PrismaService,
      service,
    );
    const msType = await milestonesService.createMilestoneType(
      {
        code: `AUTO_NTF_${suffix.toUpperCase()}`,
        name: 'Auto Notify Departure',
        mode: 'SEA',
        defaultSequence: 10,
        notifyCustomerByDefault: true,
      },
      userId,
    );
    createdMilestoneTypeIds.push(msType.id);
    const createdMs = await milestonesService.createJobMilestone(
      jobWithEmailId,
      { milestoneTypeId: msType.id, location: 'Kuwait Port' },
      userId,
    );
    await milestonesService.cancelJobMilestone(
      jobWithEmailId,
      createdMs.id,
      { reason: 'Schedule shifted' },
      userId,
    );
    const msNotifs = await prisma.customerNotification.findMany({
      where: { jobMilestoneId: createdMs.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(msNotifs).toHaveLength(2);
    expect(msNotifs.every((n) => n.eventType === 'MILESTONE_UPDATED')).toBe(true);
  });

  it('delivers test-owned notification accurately even when unrelated pending notifications exist', async () => {
    const suffix = randomUUID().slice(0, 6);
    const isolatedEmail = `isolated-${suffix}@example.com`;
    const isolatedCustomer = await prisma.customer.create({
      data: {
        code: `ISO-${suffix}`,
        name: `Isolated Cust ${suffix}`,
        email: isolatedEmail,
      },
    });
    createdCustomerIds.push(isolatedCustomer.id);

    const enq = await prisma.salesEnquiry.create({
      data: { enquiryNo: `IENQ-${suffix}`, customerId: isolatedCustomer.id, mode: 'SEA' },
    });
    const qt = await prisma.quotation.create({
      data: { quotationNo: `IQT-${suffix}`, customerId: isolatedCustomer.id, enquiryId: enq.id },
    });
    const qv = await prisma.quotationVersion.create({
      data: {
        quotationId: qt.id,
        versionNo: 1,
        currencyId: isolatedCurrencyId,
        exchangeRateSnapshot: 1,
        subtotal: 100,
        taxTotal: 0,
        totalAmount: 100,
        validUntil: new Date('2027-01-01'),
      },
    });
    const bkg = await prisma.booking.create({
      data: {
        bookingNo: `IBKG-${suffix}`,
        quotationVersionId: qv.id,
        customerId: isolatedCustomer.id,
        mode: 'SEA',
      },
    });
    const isolatedJob = await prisma.job.create({
      data: {
        jobNo: `IJOB-${suffix}`,
        bookingId: bkg.id,
        customerId: isolatedCustomer.id,
        mode: 'SEA',
        currencyId: isolatedCurrencyId,
        exchangeRateSnapshot: 1,
        budgetRevenueTotal: 100,
        budgetCostTotal: 50,
      },
    });
    createdJobIds.push(isolatedJob.id);

    // Seed an unrelated PENDING notification in the shared test database
    const unrelatedNotif = await service.enqueueForJobEvent({
      jobId: unrelatedJobId,
      eventType: 'POD_UPLOADED',
      idempotencyKey: `unrelated-pending-${suffix}`,
      actorId: userId,
    });
    const ownedNotif = await service.enqueueForJobEvent({
      jobId: isolatedJob.id,
      eventType: 'POD_VERIFIED',
      idempotencyKey: `owned-isolated-${suffix}`,
      actorId: userId,
    });

    const totalQueued = await prisma.customerNotification.count({
      where: { deliveryStatus: 'QUEUED' },
    });
    await service.processOutboxBatch('worker-isolated', Math.max(totalQueued + 5, 20));

    const persistedOwned = await prisma.customerNotification.findUniqueOrThrow({
      where: { id: ownedNotif.id },
    });
    expect(persistedOwned.deliveryStatus).toBe('ACCEPTED_BY_SMTP');
    expect(await service.getNotificationAttempts(ownedNotif.id)).toHaveLength(1);
    expect(sentEmails.filter((e) => e.to === isolatedEmail)).toHaveLength(1);
    expect(unrelatedNotif.id).not.toBe(ownedNotif.id);
  });
});
