import { ConflictException } from '@nestjs/common';
import { vi } from 'vitest';
import type { PrismaService } from '../database/prisma.service.js';
import { EmployeesService } from './employees.service.js';

describe('EmployeesService (HRP-01)', () => {
  const actorId = '11111111-1111-4111-8111-111111111111';
  const employeeId = '22222222-2222-4222-8222-222222222222';

  it('creates an employee with generated code and rejects duplicate workEmail', async () => {
    const txMock = {
      employee: {
        count: vi.fn().mockResolvedValue(2),
        create: vi.fn().mockResolvedValue({
          id: employeeId,
          employeeCode: 'EMP-0003',
          firstName: 'Aarav',
          lastName: 'Nair',
          fullName: 'Aarav Nair',
          workEmail: 'aarav@apex.com',
          isActive: true,
        }),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    const prismaMock = {
      employee: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce({ id: 'existing' })
          .mockResolvedValueOnce(null),
      },
      $transaction: vi.fn(async (cb: (tx: typeof txMock) => unknown) => cb(txMock)),
    };

    const service = new EmployeesService(prismaMock as unknown as PrismaService);

    await expect(
      service.createEmployee(
        {
          firstName: 'Aarav',
          lastName: 'Nair',
          workEmail: 'aarav@apex.com',
        },
        actorId,
      ),
    ).rejects.toThrow(ConflictException);

    const created = await service.createEmployee(
      {
        firstName: 'Aarav',
        lastName: 'Nair',
        workEmail: 'aarav@apex.com',
      },
      actorId,
    );

    expect(created.employeeCode).toBe('EMP-0003');
    expect(created.fullName).toBe('Aarav Nair');
  });

  it('deactivates an employee and adds compliance documents', async () => {
    const txMock = {
      employee: {
        update: vi.fn().mockResolvedValue({
          id: employeeId,
          employeeCode: 'EMP-0003',
          fullName: 'Aarav Nair',
          isActive: false,
        }),
      },
      employeeDocument: {
        create: vi.fn().mockResolvedValue({
          id: 'doc-1',
          employeeId,
          documentType: 'PASSPORT',
          documentNumber: 'P123456',
        }),
      },
      auditLog: { create: vi.fn().mockResolvedValue({}) },
    };

    const prismaMock = {
      employee: {
        findUnique: vi.fn().mockResolvedValue({
          id: employeeId,
          employeeCode: 'EMP-0003',
          fullName: 'Aarav Nair',
          isActive: true,
        }),
      },
      $transaction: vi.fn(async (cb: (tx: typeof txMock) => unknown) => cb(txMock)),
    };

    const service = new EmployeesService(prismaMock as unknown as PrismaService);

    const deactivated = await service.deactivateEmployee(employeeId, actorId);
    expect(deactivated.isActive).toBe(false);

    const doc = await service.addDocument(
      employeeId,
      { documentType: 'PASSPORT', documentNumber: 'P123456' },
      actorId,
    );
    expect(doc.documentType).toBe('PASSPORT');
  });
});
