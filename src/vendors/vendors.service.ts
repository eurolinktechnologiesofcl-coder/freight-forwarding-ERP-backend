import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ApBillStatus,
  ApPaymentBatchItemStatus,
  ApPaymentBatchStatus,
  ApPaymentStatus,
  CostingVersionStatus,
  JobClosureStatus,
  JournalEntryStatus,
  Prisma,
  RateRequestStatus,
  VendorType,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type { CreateVendorCoverageDto } from './dto/create-vendor-coverage.dto.js';
import type { CreateVendorEmailDto } from './dto/create-vendor-email.dto.js';
import type { CreateVendorDto } from './dto/create-vendor.dto.js';
import type { ListVendorsQueryDto } from './dto/list-vendors-query.dto.js';
import type { SetDefaultVendorCurrencyDto } from './dto/set-default-vendor-currency.dto.js';
import type { UpdateVendorCoverageDto } from './dto/update-vendor-coverage.dto.js';
import type { UpdateVendorEmailDto } from './dto/update-vendor-email.dto.js';
import type { UpdateVendorDto } from './dto/update-vendor.dto.js';
import type { UpsertVendorCurrencyDto } from './dto/upsert-vendor-currency.dto.js';

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface PaginatedResult<T> {
  data: T[];
  meta: PaginationMeta;
}

interface LockedActiveRow {
  id: string;
  is_active: boolean;
}

interface LockedStateRow {
  id: string;
  country_id: string;
  is_active: boolean;
}

interface LockedCityRow {
  id: string;
  state_id: string;
  country_id: string;
  is_active: boolean;
}

interface LockedVendorRow {
  id: string;
  code: string;
  name: string;
  company_name: string | null;
  vendor_type: VendorType;
  contact_person: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  notes: string | null;
  country_id: string | null;
  state_id: string | null;
  city_id: string | null;
  tax_registration_no: string | null;
  default_currency_id: string | null;
  payment_terms_days: number | null;
  is_active: boolean;
  updated_at: Date;
}

interface LockedVendorCurrencyRow {
  id: string;
  vendor_id: string;
  currency_id: string;
  is_default: boolean;
  is_active: boolean;
}

interface LockedVendorEmailRow {
  id: string;
  vendor_id: string;
  email: string;
  is_primary: boolean;
  is_active: boolean;
}

interface LockedVendorCoverageRow {
  id: string;
  vendor_id: string;
  all_countries: boolean;
  country_id: string | null;
  state_id: string | null;
  city_id: string | null;
  is_active: boolean;
}

const VENDOR_SUMMARY_SELECT = {
  id: true,
  code: true,
  name: true,
  companyName: true,
  vendorType: true,
  contactPerson: true,
  email: true,
  phone: true,
  address: true,
  notes: true,
  countryId: true,
  stateId: true,
  cityId: true,
  taxRegistrationNo: true,
  defaultCurrencyId: true,
  paymentTermsDays: true,
  isActive: true,
  createdById: true,
  createdAt: true,
  updatedAt: true,
  country: {
    select: { id: true, code: true, name: true, isActive: true },
  },
  state: {
    select: {
      id: true,
      countryId: true,
      code: true,
      name: true,
      isActive: true,
    },
  },
  city: {
    select: { id: true, stateId: true, name: true, isActive: true },
  },
  defaultCurrency: {
    select: {
      id: true,
      code: true,
      name: true,
      symbol: true,
      decimalPlaces: true,
      isActive: true,
    },
  },
  emails: {
    where: { isActive: true },
    orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
    select: {
      id: true,
      email: true,
      isPrimary: true,
      isActive: true,
      createdAt: true,
      updatedAt: true,
    },
  },
  coverages: {
    where: { isActive: true },
    orderBy: [{ createdAt: 'asc' }],
    select: {
      id: true,
      allCountries: true,
      countryId: true,
      stateId: true,
      cityId: true,
      isActive: true,
      createdAt: true,
      updatedAt: true,
      country: {
        select: { id: true, code: true, name: true, isActive: true },
      },
      state: {
        select: {
          id: true,
          countryId: true,
          code: true,
          name: true,
          isActive: true,
        },
      },
      city: {
        select: { id: true, stateId: true, name: true, isActive: true },
      },
    },
  },
} satisfies Prisma.VendorSelect;

const VENDOR_DETAIL_SELECT = {
  ...VENDOR_SUMMARY_SELECT,
  currencies: {
    where: { isActive: true },
    orderBy: [{ isDefault: 'desc' }, { currencyId: 'asc' }],
    select: {
      id: true,
      currencyId: true,
      isDefault: true,
      isActive: true,
      createdAt: true,
      currency: {
        select: {
          id: true,
          code: true,
          name: true,
          symbol: true,
          decimalPlaces: true,
          isActive: true,
        },
      },
    },
  },
} satisfies Prisma.VendorSelect;

@Injectable()
export class VendorsService {
  constructor(private readonly prisma: PrismaService) {}

  async createVendor(dto: CreateVendorDto, actorId: string) {
    const code = dto.code.trim().toUpperCase();
    const name = dto.name.trim();
    const companyName = dto.companyName ?? null;
    const vendorType = dto.vendorType ?? VendorType.OTHER;
    const contactPerson = dto.contactPerson ?? null;
    const email = dto.email ?? null;
    const phone = dto.phone ?? null;
    const address = dto.address ?? null;
    const notes = dto.notes ?? null;
    const countryId = dto.countryId ?? null;
    const stateId = dto.stateId ?? null;
    const cityId = dto.cityId ?? null;
    const taxRegistrationNo = dto.taxRegistrationNo ?? null;
    const defaultCurrencyId = dto.defaultCurrencyId ?? null;
    const paymentTermsDays = dto.paymentTermsDays ?? null;

    try {
      return await this.prisma.$transaction(async (tx) => {
        // Canonical lock order: Country -> State -> City -> Currency (all FOR SHARE)
        await this.lockAndValidateVendorReferences(tx, {
          countryId,
          stateId,
          cityId,
          defaultCurrencyId,
        });

        const existing = await tx.vendor.findUnique({
          where: { code },
          select: { id: true },
        });
        if (existing) {
          throw new ConflictException(`Vendor with code ${code} already exists`);
        }

        const normalizedEmail = await this.assertVendorEmailUnique(tx, email);

        const created = await tx.vendor.create({
          data: {
            code,
            name,
            companyName,
            vendorType,
            contactPerson,
            email: normalizedEmail,
            phone,
            address,
            notes,
            countryId,
            stateId,
            cityId,
            taxRegistrationNo,
            defaultCurrencyId,
            paymentTermsDays,
            isActive: true,
            createdById: actorId,
            ...(defaultCurrencyId
              ? {
                  currencies: {
                    create: {
                      currencyId: defaultCurrencyId,
                      isDefault: true,
                      isActive: true,
                    },
                  },
                }
              : {}),
          },
          select: VENDOR_DETAIL_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'VENDORS', 'VENDOR_CREATED', {
          entityType: 'Vendor',
          entityId: created.id,
          after: {
            code: created.code,
            name: created.name,
            vendorType: created.vendorType,
            contactPerson: created.contactPerson,
            email: created.email,
            phone: created.phone,
            address: created.address,
            countryId: created.countryId,
            stateId: created.stateId,
            cityId: created.cityId,
            taxRegistrationNo: created.taxRegistrationNo,
            defaultCurrencyId: created.defaultCurrencyId,
            paymentTermsDays: created.paymentTermsDays,
            isActive: created.isActive,
          },
        });

        return created;
      });
    } catch (error) {
      this.rethrowDatabaseError(error, `Vendor with code ${code} already exists`);
    }
  }

  async listVendors(
    query: ListVendorsQueryDto,
  ): Promise<PaginatedResult<unknown>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;

    const where: Prisma.VendorWhereInput = {};
    if (query.isActive !== undefined) {
      where.isActive = query.isActive;
    }
    if (query.vendorType !== undefined) {
      where.vendorType = query.vendorType;
    }
    if (query.countryId !== undefined) {
      where.countryId = query.countryId;
    }
    if (query.defaultCurrencyId !== undefined) {
      where.defaultCurrencyId = query.defaultCurrencyId;
    }
    if (query.search) {
      where.OR = [
        { code: { contains: query.search, mode: 'insensitive' } },
        { name: { contains: query.search, mode: 'insensitive' } },
        { email: { contains: query.search, mode: 'insensitive' } },
        { taxRegistrationNo: { contains: query.search, mode: 'insensitive' } },
      ];
    }

    const [data, total] = await Promise.all([
      this.prisma.vendor.findMany({
        where,
        select: VENDOR_SUMMARY_SELECT,
        orderBy: [{ name: 'asc' }, { code: 'asc' }, { id: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.vendor.count({ where }),
    ]);

    return {
      data,
      meta: {
        page,
        limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / limit),
      },
    };
  }

  async getVendorById(id: string) {
    const vendor = await this.prisma.vendor.findUnique({
      where: { id },
      select: VENDOR_DETAIL_SELECT,
    });
    if (!vendor) {
      throw new NotFoundException(`Vendor ${id} not found`);
    }
    return vendor;
  }

  async updateVendor(id: string, dto: UpdateVendorDto, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const preRead = await tx.vendor.findUnique({
          where: { id },
          select: {
            id: true,
            countryId: true,
            stateId: true,
            cityId: true,
            defaultCurrencyId: true,
            isActive: true,
            updatedAt: true,
          },
        });
        if (!preRead) {
          throw new NotFoundException(`Vendor ${id} not found`);
        }

        const nextCountryId =
          dto.countryId !== undefined ? dto.countryId : preRead.countryId;
        const nextStateId =
          dto.stateId !== undefined ? dto.stateId : preRead.stateId;
        const nextCityId =
          dto.cityId !== undefined ? dto.cityId : preRead.cityId;
        const nextCurrencyId =
          dto.defaultCurrencyId !== undefined
            ? dto.defaultCurrencyId
            : preRead.defaultCurrencyId;

        // Canonical lock order: Country -> State -> City -> Currency -> Vendor
        await this.lockAndValidateVendorReferences(tx, {
          countryId: nextCountryId,
          stateId: nextStateId,
          cityId: nextCityId,
          defaultCurrencyId: nextCurrencyId,
        });

        const locked = await this.lockVendorForUpdate(tx, id);

        if (
          locked.country_id !== preRead.countryId ||
          locked.state_id !== preRead.stateId ||
          locked.city_id !== preRead.cityId ||
          locked.default_currency_id !== preRead.defaultCurrencyId ||
          locked.is_active !== preRead.isActive ||
          locked.updated_at.getTime() !== preRead.updatedAt.getTime()
        ) {
          throw new ConflictException(
            `Vendor ${id} changed concurrently during update`,
          );
        }

        if (!locked.is_active) {
          throw new ConflictException(`Cannot update inactive vendor ${id}`);
        }

        const nextCode =
          dto.code !== undefined ? dto.code.trim().toUpperCase() : locked.code;
        if (nextCode !== locked.code) {
          const duplicate = await tx.vendor.findUnique({
            where: { code: nextCode },
            select: { id: true },
          });
          if (duplicate && duplicate.id !== id) {
            throw new ConflictException(
              `Vendor with code ${nextCode} already exists`,
            );
          }
        }

        const nextEmail =
          dto.email !== undefined
            ? await this.assertVendorEmailUnique(tx, dto.email, id)
            : locked.email;

        const nextValues = {
          code: nextCode,
          name: dto.name !== undefined ? dto.name.trim() : locked.name,
          companyName:
            dto.companyName !== undefined
              ? dto.companyName
              : locked.company_name,
          vendorType:
            dto.vendorType !== undefined ? dto.vendorType : locked.vendor_type,
          contactPerson:
            dto.contactPerson !== undefined
              ? dto.contactPerson
              : locked.contact_person,
          email: nextEmail,
          phone: dto.phone !== undefined ? dto.phone : locked.phone,
          address: dto.address !== undefined ? dto.address : locked.address,
          notes: dto.notes !== undefined ? dto.notes : locked.notes,
          countryId: nextCountryId,
          stateId: nextStateId,
          cityId: nextCityId,
          taxRegistrationNo:
            dto.taxRegistrationNo !== undefined
              ? dto.taxRegistrationNo
              : locked.tax_registration_no,
          defaultCurrencyId: nextCurrencyId,
          paymentTermsDays:
            dto.paymentTermsDays !== undefined
              ? dto.paymentTermsDays
              : locked.payment_terms_days,
        };

        const currentValues = {
          code: locked.code,
          name: locked.name,
          companyName: locked.company_name,
          vendorType: locked.vendor_type,
          contactPerson: locked.contact_person,
          email: locked.email,
          phone: locked.phone,
          address: locked.address,
          notes: locked.notes,
          countryId: locked.country_id,
          stateId: locked.state_id,
          cityId: locked.city_id,
          taxRegistrationNo: locked.tax_registration_no,
          defaultCurrencyId: locked.default_currency_id,
          paymentTermsDays: locked.payment_terms_days,
        };

        const beforeDiff: Record<string, unknown> = {};
        const afterDiff: Record<string, unknown> = {};
        for (const key of Object.keys(nextValues) as Array<
          keyof typeof nextValues
        >) {
          if (nextValues[key] !== currentValues[key]) {
            beforeDiff[key] = currentValues[key];
            afterDiff[key] = nextValues[key];
          }
        }

        if (Object.keys(afterDiff).length === 0) {
          return tx.vendor.findUniqueOrThrow({
            where: { id },
            select: VENDOR_DETAIL_SELECT,
          });
        }

        if (
          dto.defaultCurrencyId !== undefined &&
          nextCurrencyId !== locked.default_currency_id
        ) {
          const vcRows = await this.lockVendorCurrenciesForUpdate(tx, id);
          this.assertConsistentDefaultState(
            locked.default_currency_id,
            vcRows,
            id,
          );
          await this.syncVendorCurrencyDefault(tx, id, vcRows, nextCurrencyId);
        }

        const updated = await tx.vendor.update({
          where: { id },
          data: nextValues,
          select: VENDOR_DETAIL_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'VENDORS', 'VENDOR_UPDATED', {
          entityType: 'Vendor',
          entityId: updated.id,
          before: beforeDiff,
          after: afterDiff,
        });

        return updated;
      });
    } catch (error) {
      this.rethrowDatabaseError(error, 'Vendor update conflicts with existing data');
    }
  }

  async deactivateVendor(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const locked = await this.lockVendorForUpdate(tx, id);
      if (!locked.is_active) {
        throw new ConflictException(`Vendor ${id} is already inactive`);
      }

      const [
        activeRateCards,
        openRateRequests,
        openCostingLines,
        openJobTransports,
        openJobAddCosts,
        openApBills,
        openApPayments,
        openApBatchItems,
        inFlightJournals,
      ] = await Promise.all([
        tx.vendorRateCard.count({
          where: { vendorId: id, isActive: true },
        }),
        tx.vendorRateRequestRecipient.count({
          where: {
            vendorId: id,
            rateRequest: {
              status: {
                in: [RateRequestStatus.DRAFT, RateRequestStatus.SENT],
              },
            },
          },
        }),
        tx.costingLine.count({
          where: {
            vendorId: id,
            costingVersion: {
              status: {
                in: [
                  CostingVersionStatus.DRAFT,
                  CostingVersionStatus.PENDING_APPROVAL,
                ],
              },
            },
          },
        }),
        tx.jobTransport.count({
          where: {
            vendorId: id,
            job: {
              closureStatus: {
                in: [
                  JobClosureStatus.OPEN,
                  JobClosureStatus.READY_FOR_CLOSURE,
                  JobClosureStatus.REOPENED,
                ],
              },
            },
          },
        }),
        tx.jobAdditionalCost.count({
          where: {
            vendorId: id,
            job: {
              closureStatus: {
                in: [
                  JobClosureStatus.OPEN,
                  JobClosureStatus.READY_FOR_CLOSURE,
                  JobClosureStatus.REOPENED,
                ],
              },
            },
          },
        }),
        tx.apBill.count({
          where: {
            vendorId: id,
            status: {
              in: [
                ApBillStatus.DRAFT,
                ApBillStatus.PENDING_APPROVAL,
                ApBillStatus.APPROVED,
              ],
            },
          },
        }),
        tx.apPayment.count({
          where: {
            vendorId: id,
            status: {
              in: [
                ApPaymentStatus.DRAFT,
                ApPaymentStatus.PENDING_APPROVAL,
                ApPaymentStatus.APPROVED,
              ],
            },
          },
        }),
        tx.apPaymentBatchItem.count({
          where: {
            vendorId: id,
            itemStatus: {
              in: [
                ApPaymentBatchItemStatus.PENDING,
                ApPaymentBatchItemStatus.GENERATED,
                ApPaymentBatchItemStatus.PENDING_APPROVAL,
                ApPaymentBatchItemStatus.APPROVED,
              ],
            },
            batch: {
              status: {
                in: [
                  ApPaymentBatchStatus.DRAFT,
                  ApPaymentBatchStatus.PENDING_APPROVAL,
                  ApPaymentBatchStatus.APPROVED,
                  ApPaymentBatchStatus.PROCESSING,
                  ApPaymentBatchStatus.AWAITING_APPROVAL,
                ],
              },
            },
          },
        }),
        tx.journalEntryLine.count({
          where: {
            vendorId: id,
            journalEntry: {
              status: {
                in: [
                  JournalEntryStatus.DRAFT,
                  JournalEntryStatus.PENDING_APPROVAL,
                ],
              },
            },
          },
        }),
      ]);

      if (
        activeRateCards > 0 ||
        openRateRequests > 0 ||
        openCostingLines > 0 ||
        openJobTransports > 0 ||
        openJobAddCosts > 0 ||
        openApBills > 0 ||
        openApPayments > 0 ||
        openApBatchItems > 0 ||
        inFlightJournals > 0
      ) {
        throw new ConflictException(
          'Cannot deactivate vendor with active rate cards, open rate requests, unapproved costings, open jobs, unposted AP bills/payments, or unposted journal entries',
        );
      }

      const deactivated = await tx.vendor.update({
        where: { id },
        data: { isActive: false },
        select: VENDOR_DETAIL_SELECT,
      });

      await this.writeAuditLog(tx, actorId, 'VENDORS', 'VENDOR_DEACTIVATED', {
        entityType: 'Vendor',
        entityId: deactivated.id,
        before: { isActive: true },
        after: { isActive: false },
      });

      return deactivated;
    });
  }

  async reactivateVendor(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const locked = await this.lockVendorForUpdate(tx, id);
      if (locked.is_active) {
        throw new ConflictException(`Vendor ${id} is already active`);
      }

      const reactivated = await tx.vendor.update({
        where: { id },
        data: { isActive: true },
        select: VENDOR_DETAIL_SELECT,
      });

      await this.writeAuditLog(tx, actorId, 'VENDORS', 'VENDOR_REACTIVATED', {
        entityType: 'Vendor',
        entityId: reactivated.id,
        before: { isActive: false },
        after: { isActive: true },
      });

      return reactivated;
    });
  }

  async upsertVendorCurrency(
    vendorId: string,
    dto: UpsertVendorCurrencyDto,
    actorId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      // Canonical lock order: Currency -> Vendor -> VendorCurrency rows sorted by UUID
      await this.lockAndValidateActiveCurrency(tx, dto.currencyId);
      const vendor = await this.lockVendorForUpdate(tx, vendorId);
      if (!vendor.is_active) {
        throw new UnprocessableEntityException(
          `Vendor ${vendorId} is inactive`,
        );
      }

      const vcRows = await this.lockVendorCurrenciesForUpdate(tx, vendorId);
      if (dto.isDefault !== undefined) {
        this.assertConsistentDefaultState(
          vendor.default_currency_id,
          vcRows,
          vendorId,
        );
      }

      const existing = vcRows.find((r) => r.currency_id === dto.currencyId);
      const wantDefault = dto.isDefault === true;

      if (
        existing &&
        existing.is_active &&
        (dto.isDefault === undefined || existing.is_default === dto.isDefault)
      ) {
        if (!wantDefault || vendor.default_currency_id === dto.currencyId) {
          return tx.vendor.findUniqueOrThrow({
            where: { id: vendorId },
            select: VENDOR_DETAIL_SELECT,
          });
        }
      }

      if (dto.isDefault === false && existing?.is_default) {
        if (vendor.default_currency_id === dto.currencyId) {
          await tx.vendor.update({
            where: { id: vendorId },
            data: { defaultCurrencyId: null },
          });
        }
      }

      if (!existing) {
        if (wantDefault) {
          await this.syncVendorCurrencyDefault(
            tx,
            vendorId,
            vcRows,
            dto.currencyId,
          );
          await tx.vendor.update({
            where: { id: vendorId },
            data: { defaultCurrencyId: dto.currencyId },
          });
        } else {
          await tx.vendorCurrency.create({
            data: {
              vendorId,
              currencyId: dto.currencyId,
              isDefault: false,
              isActive: true,
            },
          });
        }

        await this.writeAuditLog(
          tx,
          actorId,
          'VENDORS',
          'VENDOR_CURRENCY_ADDED',
          {
            entityType: 'VendorCurrency',
            vendorId,
            currencyId: dto.currencyId,
            after: { isActive: true, isDefault: wantDefault },
          },
        );
      } else {
        const beforeState = {
          isActive: existing.is_active,
          isDefault: existing.is_default,
        };
        const nextIsDefault =
          dto.isDefault !== undefined ? dto.isDefault : existing.is_default;

        if (wantDefault) {
          await this.syncVendorCurrencyDefault(
            tx,
            vendorId,
            vcRows,
            dto.currencyId,
          );
          await tx.vendor.update({
            where: { id: vendorId },
            data: { defaultCurrencyId: dto.currencyId },
          });
        } else {
          await tx.vendorCurrency.update({
            where: { id: existing.id },
            data: { isActive: true, isDefault: nextIsDefault },
          });
        }

        await this.writeAuditLog(
          tx,
          actorId,
          'VENDORS',
          'VENDOR_CURRENCY_UPDATED',
          {
            entityType: 'VendorCurrency',
            vendorId,
            currencyId: dto.currencyId,
            before: beforeState,
            after: { isActive: true, isDefault: nextIsDefault },
          },
        );
      }

      return tx.vendor.findUniqueOrThrow({
        where: { id: vendorId },
        select: VENDOR_DETAIL_SELECT,
      });
    });
  }

  async deactivateVendorCurrency(
    vendorId: string,
    currencyId: string,
    actorId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      // Canonical lock order: Currency -> Vendor -> VendorCurrency rows sorted by UUID
      const currencyRows = await tx.$queryRaw<LockedActiveRow[]>`
        SELECT id, is_active FROM currencies WHERE id = ${currencyId}::uuid FOR SHARE
      `;
      if (currencyRows.length === 0) {
        throw new NotFoundException(`Currency ${currencyId} not found`);
      }

      const vendor = await this.lockVendorForUpdate(tx, vendorId);
      const vcRows = await this.lockVendorCurrenciesForUpdate(tx, vendorId);

      this.assertConsistentDefaultState(
        vendor.default_currency_id,
        vcRows,
        vendorId,
      );

      const target = vcRows.find((r) => r.currency_id === currencyId);
      if (!target) {
        throw new NotFoundException(
          `Vendor currency ${currencyId} not found for vendor ${vendorId}`,
        );
      }
      if (!target.is_active) {
        throw new ConflictException(
          `Vendor currency ${currencyId} is already inactive`,
        );
      }
      if (
        vendor.default_currency_id === currencyId ||
        target.is_default
      ) {
        throw new ConflictException(
          'Cannot deactivate the current default currency; select another default or clear default first',
        );
      }

      const activeRateCards = await tx.vendorRateCard.count({
        where: { vendorId, currencyId, isActive: true },
      });
      if (activeRateCards > 0) {
        throw new ConflictException(
          'Cannot deactivate vendor currency referenced by active vendor rate cards',
        );
      }

      await tx.vendorCurrency.update({
        where: { id: target.id },
        data: { isActive: false, isDefault: false },
      });

      await this.writeAuditLog(
        tx,
        actorId,
        'VENDORS',
        'VENDOR_CURRENCY_DEACTIVATED',
        {
          entityType: 'VendorCurrency',
          vendorId,
          currencyId,
          before: { isActive: true, isDefault: target.is_default },
          after: { isActive: false, isDefault: false },
        },
      );

      return tx.vendor.findUniqueOrThrow({
        where: { id: vendorId },
        select: VENDOR_DETAIL_SELECT,
      });
    });
  }

  async setDefaultCurrency(
    vendorId: string,
    dto: SetDefaultVendorCurrencyDto,
    actorId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      // Canonical lock order: Currency (if non-null) -> Vendor -> VendorCurrency rows sorted by UUID
      if (dto.currencyId !== null) {
        await this.lockAndValidateActiveCurrency(tx, dto.currencyId);
      }

      const vendor = await this.lockVendorForUpdate(tx, vendorId);
      if (!vendor.is_active) {
        throw new UnprocessableEntityException(
          `Vendor ${vendorId} is inactive`,
        );
      }

      const vcRows = await this.lockVendorCurrenciesForUpdate(tx, vendorId);
      this.assertConsistentDefaultState(
        vendor.default_currency_id,
        vcRows,
        vendorId,
      );

      if (vendor.default_currency_id === dto.currencyId) {
        const matchingDefault = dto.currencyId
          ? vcRows.find(
              (r) =>
                r.currency_id === dto.currencyId &&
                r.is_active &&
                r.is_default,
            )
          : undefined;
        if (dto.currencyId === null || matchingDefault) {
          return tx.vendor.findUniqueOrThrow({
            where: { id: vendorId },
            select: VENDOR_DETAIL_SELECT,
          });
        }
      }

      const beforeDefault = vendor.default_currency_id;
      await this.syncVendorCurrencyDefault(tx, vendorId, vcRows, dto.currencyId);
      const updated = await tx.vendor.update({
        where: { id: vendorId },
        data: { defaultCurrencyId: dto.currencyId },
        select: VENDOR_DETAIL_SELECT,
      });

      await this.writeAuditLog(
        tx,
        actorId,
        'VENDORS',
        'VENDOR_DEFAULT_CURRENCY_UPDATED',
        {
          entityType: 'Vendor',
          entityId: vendorId,
          before: { defaultCurrencyId: beforeDefault },
          after: { defaultCurrencyId: dto.currencyId },
        },
      );

      return updated;
    });
  }

  private assertConsistentDefaultState(
    vendorDefaultCurrencyId: string | null,
    vcRows: LockedVendorCurrencyRow[],
    vendorId: string,
  ) {
    const activeDefaults = vcRows.filter((r) => r.is_default);
    if (activeDefaults.length > 1) {
      throw new ConflictException(
        `Vendor ${vendorId} has conflicting default currency records`,
      );
    }
    const rowDefaultId = activeDefaults[0]?.currency_id ?? null;
    if (
      (vendorDefaultCurrencyId !== null &&
        rowDefaultId !== null &&
        vendorDefaultCurrencyId !== rowDefaultId) ||
      (vendorDefaultCurrencyId === null && rowDefaultId !== null)
    ) {
      throw new ConflictException(
        `Vendor ${vendorId} has inconsistent defaultCurrencyId vs vendor_currencies.isDefault`,
      );
    }
  }

  private async syncVendorCurrencyDefault(
    tx: Prisma.TransactionClient,
    vendorId: string,
    vcRows: LockedVendorCurrencyRow[],
    newDefaultCurrencyId: string | null,
  ) {
    const otherDefaults = vcRows
      .filter((r) => r.is_default && r.currency_id !== newDefaultCurrencyId)
      .map((r) => r.id);
    if (otherDefaults.length > 0) {
      await tx.vendorCurrency.updateMany({
        where: { id: { in: otherDefaults } },
        data: { isDefault: false },
      });
    }

    if (newDefaultCurrencyId !== null) {
      const target = vcRows.find((r) => r.currency_id === newDefaultCurrencyId);
      if (target) {
        if (!target.is_active || !target.is_default) {
          await tx.vendorCurrency.update({
            where: { id: target.id },
            data: { isActive: true, isDefault: true },
          });
        }
      } else {
        await tx.vendorCurrency.create({
          data: {
            vendorId,
            currencyId: newDefaultCurrencyId,
            isDefault: true,
            isActive: true,
          },
        });
      }
    }
  }

  private async lockVendorForUpdate(
    tx: Prisma.TransactionClient,
    id: string,
  ): Promise<LockedVendorRow> {
    const rows = await tx.$queryRaw<LockedVendorRow[]>`
      SELECT
        id,
        code,
        name,
        company_name,
        vendor_type,
        contact_person,
        email,
        phone,
        address,
        notes,
        country_id,
        state_id,
        city_id,
        tax_registration_no,
        default_currency_id,
        payment_terms_days,
        is_active,
        updated_at
      FROM vendors
      WHERE id = ${id}::uuid
      FOR UPDATE
    `;
    const locked = rows[0];
    if (!locked) {
      throw new NotFoundException(`Vendor ${id} not found`);
    }
    return locked;
  }

  private async lockVendorCurrenciesForUpdate(
    tx: Prisma.TransactionClient,
    vendorId: string,
  ): Promise<LockedVendorCurrencyRow[]> {
    return tx.$queryRaw<LockedVendorCurrencyRow[]>`
      SELECT id, vendor_id, currency_id, is_default, is_active
      FROM vendor_currencies
      WHERE vendor_id = ${vendorId}::uuid
      ORDER BY id ASC
      FOR UPDATE
    `;
  }

  private async lockAndValidateVendorReferences(
    tx: Prisma.TransactionClient,
    refs: {
      countryId: string | null;
      stateId: string | null;
      cityId: string | null;
      defaultCurrencyId: string | null;
    },
  ) {
    // Canonical order: Country -> State -> City -> Currency (all FOR SHARE)
    if (refs.countryId) {
      const countryRows = await tx.$queryRaw<LockedActiveRow[]>`
        SELECT id, is_active FROM countries WHERE id = ${refs.countryId}::uuid FOR SHARE
      `;
      const country = countryRows[0];
      if (!country) {
        throw new NotFoundException(`Country ${refs.countryId} not found`);
      }
      if (!country.is_active) {
        throw new UnprocessableEntityException(
          `Country ${refs.countryId} is inactive`,
        );
      }
    }

    if (refs.stateId) {
      const stateRows = await tx.$queryRaw<LockedStateRow[]>`
        SELECT id, country_id, is_active FROM states WHERE id = ${refs.stateId}::uuid FOR SHARE
      `;
      const state = stateRows[0];
      if (!state) {
        throw new NotFoundException(`State ${refs.stateId} not found`);
      }
      if (!state.is_active) {
        throw new UnprocessableEntityException(
          `State ${refs.stateId} is inactive`,
        );
      }
      if (refs.countryId && state.country_id !== refs.countryId) {
        throw new UnprocessableEntityException(
          `State ${refs.stateId} does not belong to country ${refs.countryId}`,
        );
      }
    }

    if (refs.cityId) {
      const cityRows = await tx.$queryRaw<LockedCityRow[]>`
        SELECT c.id, c.state_id, s.country_id, c.is_active
        FROM cities c
        JOIN states s ON s.id = c.state_id
        WHERE c.id = ${refs.cityId}::uuid
        FOR SHARE OF c
      `;
      const city = cityRows[0];
      if (!city) {
        throw new NotFoundException(`City ${refs.cityId} not found`);
      }
      if (!city.is_active) {
        throw new UnprocessableEntityException(
          `City ${refs.cityId} is inactive`,
        );
      }
      if (refs.stateId && city.state_id !== refs.stateId) {
        throw new UnprocessableEntityException(
          `City ${refs.cityId} does not belong to state ${refs.stateId}`,
        );
      }
      if (refs.countryId && city.country_id !== refs.countryId) {
        throw new UnprocessableEntityException(
          `City ${refs.cityId} does not belong to country ${refs.countryId}`,
        );
      }
    }

    if (refs.defaultCurrencyId) {
      await this.lockAndValidateActiveCurrency(tx, refs.defaultCurrencyId);
    }
  }

  private async lockAndValidateActiveCurrency(
    tx: Prisma.TransactionClient,
    currencyId: string,
  ) {
    const rows = await tx.$queryRaw<LockedActiveRow[]>`
      SELECT id, is_active FROM currencies WHERE id = ${currencyId}::uuid FOR SHARE
    `;
    const currency = rows[0];
    if (!currency) {
      throw new NotFoundException(`Currency ${currencyId} not found`);
    }
    if (!currency.is_active) {
      throw new UnprocessableEntityException(
        `Currency ${currencyId} is inactive`,
      );
    }
  }

  async addVendorEmail(
    vendorId: string,
    dto: CreateVendorEmailDto,
    actorId: string,
  ) {
    const normalizedEmail = dto.email.trim().toLowerCase();
    const wantPrimary = dto.isPrimary === true;

    return this.prisma.$transaction(async (tx) => {
      const vendor = await this.lockVendorForUpdate(tx, vendorId);
      if (!vendor.is_active) {
        throw new UnprocessableEntityException(`Vendor ${vendorId} is inactive`);
      }

      await this.assertVendorEmailUnique(tx, normalizedEmail, vendorId);

      const emailRows = await this.lockVendorEmailsForUpdate(tx, vendorId);
      const existing = emailRows.find(
        (r) => r.email.toLowerCase() === normalizedEmail,
      );
      if (existing && existing.is_active) {
        throw new ConflictException(
          `Email ${normalizedEmail} is already active for vendor ${vendorId}`,
        );
      }

      if (wantPrimary) {
        await this.clearOtherPrimaryEmails(tx, emailRows, existing?.id);
      }

      if (existing) {
        const reactivated = await tx.vendorEmail.update({
          where: { id: existing.id },
          data: {
            email: normalizedEmail,
            isActive: true,
            isPrimary: wantPrimary,
          },
        });
        await this.writeAuditLog(tx, actorId, 'VENDORS', 'VENDOR_EMAIL_REACTIVATED', {
          entityType: 'VendorEmail',
          entityId: reactivated.id,
          vendorId,
          after: { email: reactivated.email, isPrimary: reactivated.isPrimary, isActive: true },
        });
        return reactivated;
      }

      const created = await tx.vendorEmail.create({
        data: {
          vendorId,
          email: normalizedEmail,
          isPrimary: wantPrimary,
          isActive: true,
        },
      });
      await this.writeAuditLog(tx, actorId, 'VENDORS', 'VENDOR_EMAIL_ADDED', {
        entityType: 'VendorEmail',
        entityId: created.id,
        vendorId,
        after: { email: created.email, isPrimary: created.isPrimary, isActive: true },
      });
      return created;
    });
  }

  async updateVendorEmail(
    vendorId: string,
    emailId: string,
    dto: UpdateVendorEmailDto,
    actorId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const vendor = await this.lockVendorForUpdate(tx, vendorId);
      if (!vendor.is_active) {
        throw new UnprocessableEntityException(`Vendor ${vendorId} is inactive`);
      }

      const emailRows = await this.lockVendorEmailsForUpdate(tx, vendorId);
      const target = emailRows.find((r) => r.id === emailId);
      if (!target) {
        throw new NotFoundException(`VendorEmail ${emailId} not found`);
      }

      const nextEmail =
        dto.email !== undefined ? dto.email.trim().toLowerCase() : target.email;
      if (dto.email !== undefined) {
        await this.assertVendorEmailUnique(tx, nextEmail, vendorId);
      }
      if (
        nextEmail !== target.email.toLowerCase() &&
        emailRows.some(
          (r) => r.id !== emailId && r.email.toLowerCase() === nextEmail,
        )
      ) {
        throw new ConflictException(
          `Email ${nextEmail} already exists for vendor ${vendorId}`,
        );
      }

      const nextPrimary =
        dto.isPrimary !== undefined ? dto.isPrimary : target.is_primary;
      if (nextPrimary) {
        await this.clearOtherPrimaryEmails(tx, emailRows, emailId);
      }

      const updated = await tx.vendorEmail.update({
        where: { id: emailId },
        data: { email: nextEmail, isPrimary: nextPrimary },
      });
      await this.writeAuditLog(tx, actorId, 'VENDORS', 'VENDOR_EMAIL_UPDATED', {
        entityType: 'VendorEmail',
        entityId: emailId,
        vendorId,
        after: { email: updated.email, isPrimary: updated.isPrimary },
      });
      return updated;
    });
  }

  async deactivateVendorEmail(
    vendorId: string,
    emailId: string,
    actorId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockVendorForUpdate(tx, vendorId);
      const emailRows = await this.lockVendorEmailsForUpdate(tx, vendorId);
      const target = emailRows.find((r) => r.id === emailId);
      if (!target) {
        throw new NotFoundException(`VendorEmail ${emailId} not found`);
      }
      const updated = await tx.vendorEmail.update({
        where: { id: emailId },
        data: { isActive: false, isPrimary: false },
      });
      await this.writeAuditLog(tx, actorId, 'VENDORS', 'VENDOR_EMAIL_DEACTIVATED', {
        entityType: 'VendorEmail',
        entityId: emailId,
        vendorId,
      });
      return updated;
    });
  }

  async addVendorCoverage(
    vendorId: string,
    dto: CreateVendorCoverageDto,
    actorId: string,
  ) {
    const allCountries = dto.allCountries === true;
    const countryId = allCountries ? null : (dto.countryId ?? null);
    const stateId = allCountries ? null : (dto.stateId ?? null);
    const cityId = allCountries ? null : (dto.cityId ?? null);

    if (!allCountries && !countryId) {
      throw new UnprocessableEntityException(
        'countryId is required unless allCountries is true',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      if (!allCountries && countryId) {
        await this.lockAndValidateVendorReferences(tx, {
          countryId,
          stateId,
          cityId,
          defaultCurrencyId: null,
        });
      }
      const vendor = await this.lockVendorForUpdate(tx, vendorId);
      if (!vendor.is_active) {
        throw new UnprocessableEntityException(`Vendor ${vendorId} is inactive`);
      }

      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtext(${`vendor_coverage:${vendorId}`}))
      `;
      const coverages = await this.lockVendorCoveragesForUpdate(tx, vendorId);
      const matching = coverages.filter((c) =>
        allCountries
          ? c.all_countries
          : !c.all_countries &&
            c.country_id === countryId &&
            c.state_id === stateId &&
            c.city_id === cityId,
      );
      if (matching.some((c) => c.is_active)) {
        throw new ConflictException(
          'Active coverage already exists for this vendor and geographic scope',
        );
      }

      const inactiveMatch = matching.find((c) => !c.is_active);
      if (inactiveMatch) {
        const reactivated = await tx.vendorCoverage.update({
          where: { id: inactiveMatch.id },
          data: { isActive: true },
          include: {
            country: { select: { id: true, code: true, name: true, isActive: true } },
            state: { select: { id: true, countryId: true, code: true, name: true, isActive: true } },
            city: { select: { id: true, stateId: true, name: true, isActive: true } },
          },
        });
        await this.writeAuditLog(tx, actorId, 'VENDORS', 'VENDOR_COVERAGE_REACTIVATED', {
          entityType: 'VendorCoverage',
          entityId: reactivated.id,
          vendorId,
          after: { allCountries, countryId, stateId, cityId, isActive: true },
        });
        return reactivated;
      }

      const created = await tx.vendorCoverage.create({
        data: { vendorId, allCountries, countryId, stateId, cityId, isActive: true },
        include: {
          country: { select: { id: true, code: true, name: true, isActive: true } },
          state: { select: { id: true, countryId: true, code: true, name: true, isActive: true } },
          city: { select: { id: true, stateId: true, name: true, isActive: true } },
        },
      });
      await this.writeAuditLog(tx, actorId, 'VENDORS', 'VENDOR_COVERAGE_ADDED', {
        entityType: 'VendorCoverage',
        entityId: created.id,
        vendorId,
        after: { allCountries, countryId, stateId, cityId, isActive: true },
      });
      return created;
    });
  }

  async updateVendorCoverage(
    vendorId: string,
    coverageId: string,
    dto: UpdateVendorCoverageDto,
    actorId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.vendorCoverage.findFirst({
        where: { id: coverageId, vendorId },
      });
      if (!existing) {
        throw new NotFoundException(`VendorCoverage ${coverageId} not found`);
      }

      const allCountries =
        dto.allCountries !== undefined ? dto.allCountries : existing.allCountries;
      const countryId = allCountries
        ? null
        : dto.countryId !== undefined
          ? dto.countryId
          : existing.countryId;
      const stateId = allCountries
        ? null
        : dto.stateId !== undefined
          ? dto.stateId
          : existing.stateId;
      const cityId = allCountries
        ? null
        : dto.cityId !== undefined
          ? dto.cityId
          : existing.cityId;

      if (!allCountries && !countryId) {
        throw new UnprocessableEntityException(
          'countryId is required unless allCountries is true',
        );
      }

      if (!allCountries && countryId) {
        await this.lockAndValidateVendorReferences(tx, {
          countryId,
          stateId,
          cityId,
          defaultCurrencyId: null,
        });
      }
      const vendor = await this.lockVendorForUpdate(tx, vendorId);
      if (!vendor.is_active) {
        throw new UnprocessableEntityException(`Vendor ${vendorId} is inactive`);
      }

      const coverages = await this.lockVendorCoveragesForUpdate(tx, vendorId);
      const duplicate = coverages.find(
        (c) =>
          c.id !== coverageId &&
          c.is_active &&
          (allCountries
            ? c.all_countries
            : !c.all_countries &&
              c.country_id === countryId &&
              c.state_id === stateId &&
              c.city_id === cityId),
      );
      if (duplicate) {
        throw new ConflictException(
          'Active coverage already exists for this vendor and geographic scope',
        );
      }

      const updated = await tx.vendorCoverage.update({
        where: { id: coverageId },
        data: { allCountries, countryId, stateId, cityId },
        include: {
          country: { select: { id: true, code: true, name: true, isActive: true } },
          state: { select: { id: true, countryId: true, code: true, name: true, isActive: true } },
          city: { select: { id: true, stateId: true, name: true, isActive: true } },
        },
      });
      await this.writeAuditLog(tx, actorId, 'VENDORS', 'VENDOR_COVERAGE_UPDATED', {
        entityType: 'VendorCoverage',
        entityId: coverageId,
        vendorId,
        after: { allCountries, countryId, stateId, cityId },
      });
      return updated;
    });
  }

  async deactivateVendorCoverage(
    vendorId: string,
    coverageId: string,
    actorId: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockVendorForUpdate(tx, vendorId);
      const coverages = await this.lockVendorCoveragesForUpdate(tx, vendorId);
      const target = coverages.find((c) => c.id === coverageId);
      if (!target) {
        throw new NotFoundException(`VendorCoverage ${coverageId} not found`);
      }
      const updated = await tx.vendorCoverage.update({
        where: { id: coverageId },
        data: { isActive: false },
      });
      await this.writeAuditLog(tx, actorId, 'VENDORS', 'VENDOR_COVERAGE_DEACTIVATED', {
        entityType: 'VendorCoverage',
        entityId: coverageId,
        vendorId,
      });
      return updated;
    });
  }

  private async lockVendorEmailsForUpdate(
    tx: Prisma.TransactionClient,
    vendorId: string,
  ): Promise<LockedVendorEmailRow[]> {
    return tx.$queryRaw<LockedVendorEmailRow[]>`
      SELECT id, vendor_id, email, is_primary, is_active
      FROM vendor_emails
      WHERE vendor_id = ${vendorId}::uuid
      ORDER BY id ASC
      FOR UPDATE
    `;
  }

  private async clearOtherPrimaryEmails(
    tx: Prisma.TransactionClient,
    emailRows: LockedVendorEmailRow[],
    keepId?: string,
  ) {
    const otherPrimaryIds = emailRows
      .filter((r) => r.is_primary && r.id !== keepId)
      .map((r) => r.id);
    if (otherPrimaryIds.length > 0) {
      await tx.vendorEmail.updateMany({
        where: { id: { in: otherPrimaryIds } },
        data: { isPrimary: false },
      });
    }
  }

  private async assertVendorEmailUnique(
    tx: Prisma.TransactionClient,
    rawEmail: string | null | undefined,
    excludeVendorId?: string,
  ): Promise<string | null> {
    const trimmed = rawEmail?.trim();
    if (!trimmed) {
      return null;
    }
    const normalizedEmail = trimmed.toLowerCase();

    const existingVendor = await tx.vendor.findFirst({
      where: {
        ...(excludeVendorId ? { id: { not: excludeVendorId } } : {}),
        email: { equals: normalizedEmail, mode: 'insensitive' },
      },
      select: { id: true, name: true },
    });
    if (existingVendor) {
      throw new ConflictException(
        `This email ID already exists in ${existingVendor.name}`,
      );
    }

    const existingAdditional = await tx.vendorEmail.findFirst({
      where: {
        isActive: true,
        ...(excludeVendorId ? { vendorId: { not: excludeVendorId } } : {}),
        email: { equals: normalizedEmail, mode: 'insensitive' },
      },
      select: {
        vendor: { select: { name: true } },
      },
    });
    if (existingAdditional) {
      throw new ConflictException(
        `This email ID already exists in ${existingAdditional.vendor.name}`,
      );
    }

    return normalizedEmail;
  }

  private async lockVendorCoveragesForUpdate(
    tx: Prisma.TransactionClient,
    vendorId: string,
  ): Promise<LockedVendorCoverageRow[]> {
    return tx.$queryRaw<LockedVendorCoverageRow[]>`
      SELECT id, vendor_id, all_countries, country_id, state_id, city_id, is_active
      FROM vendor_coverages
      WHERE vendor_id = ${vendorId}::uuid
      ORDER BY id ASC
      FOR UPDATE
    `;
  }

  private async writeAuditLog(
    tx: Prisma.TransactionClient,
    userId: string,
    module: string,
    action: string,
    details: Record<string, unknown>,
  ) {
    await tx.auditLog.create({
      data: {
        userId,
        module,
        action,
        description: JSON.stringify(details),
      },
    });
  }

  private rethrowDatabaseError(error: unknown, conflictMessage: string): never {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      throw new ConflictException(conflictMessage);
    }
    throw error;
  }
}
