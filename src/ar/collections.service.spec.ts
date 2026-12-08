import { Prisma } from '@prisma/client';
import { vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import type { EmailProvider } from '../notifications/email-provider.interface.js';
import { CollectionsService } from './collections.service.js';

describe('CollectionsService (ARC-03)', () => {
  const customerId = '11111111-1111-4111-8111-111111111111';
  const invoiceId = '22222222-2222-4222-8222-222222222222';
  const followUpId = '33333333-3333-4333-8333-333333333333';
  const actorId = '44444444-4444-4444-8444-444444444444';

  it('dispatches dunning email via EmailProvider when channel is EMAIL', async () => {
    const prismaMock = {
      customer: {
        findUnique: vi.fn().mockResolvedValue({
          id: customerId,
          name: 'Apex Test Customer',
          email: 'billing@apextest.com',
        }),
      },
      collectionFollowUp: {
        create: vi.fn().mockResolvedValue({
          id: followUpId,
          customerId,
          invoiceId,
          dunningLevel: 2,
          channel: 'EMAIL',
          notes: 'Second reminder for overdue invoice',
          nextFollowUpDate: null,
          customer: { id: customerId, name: 'Apex Test Customer' },
          invoice: { id: invoiceId, invoiceNumber: 'INV-202612-000001' },
        }),
      },
      auditLog: {
        create: vi.fn().mockResolvedValue({}),
      },
    };

    const emailProviderMock: EmailProvider = {
      sendEmail: vi.fn().mockResolvedValue({ status: 'ACCEPTED_BY_SMTP' }),
    };

    const service = new CollectionsService(
      prismaMock as unknown as PrismaService,
      emailProviderMock,
    );

    const created = await service.createFollowUp(
      {
        customerId,
        invoiceId,
        followUpDate: '2026-12-07',
        dunningLevel: 2,
        channel: 'EMAIL',
        notes: 'Second reminder for overdue invoice',
      },
      actorId,
    );

    expect(created.id).toBe(followUpId);
    expect(emailProviderMock.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'billing@apextest.com',
        subject: expect.stringContaining('Dunning Level 2'),
        idempotencyKey: `dunning:${followUpId}:L2`,
      }),
    );
  });

  it('updates promisedAmount and promisedDate in updateFollowUp', async () => {
    const prismaMock = {
      collectionFollowUp: {
        findUnique: vi.fn().mockResolvedValue({ id: followUpId }),
        update: vi.fn().mockResolvedValue({
          id: followUpId,
          status: 'OPEN',
          dunningLevel: 1,
          promisedAmount: new Prisma.Decimal('5000.00'),
          promisedDate: new Date('2026-12-15T00:00:00.000Z'),
        }),
      },
      auditLog: {
        create: vi.fn().mockResolvedValue({}),
      },
    };

    const service = new CollectionsService(
      prismaMock as unknown as PrismaService,
    );

    await service.updateFollowUp(
      followUpId,
      {
        promisedAmount: '5000.00',
        promisedDate: '2026-12-15',
      },
      actorId,
    );

    expect(prismaMock.collectionFollowUp.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: followUpId },
        data: expect.objectContaining({
          promisedAmount: new Prisma.Decimal('5000.00'),
          promisedDate: new Date('2026-12-15'),
        }),
      }),
    );
  });
});
