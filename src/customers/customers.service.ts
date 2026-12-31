import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  BookingStatus,
  EnquiryStatus,
  JobClosureStatus,
  JournalEntryStatus,
  Prisma,
  QuotationStatus,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service.js';
import type { CreateCustomerDto } from './dto/create-customer.dto.js';
import type { HoldCustomerCreditDto } from './dto/hold-customer-credit.dto.js';
import type { ListCustomersQueryDto } from './dto/list-customers-query.dto.js';
import type { UpdateCustomerDto } from './dto/update-customer.dto.js';
import type { UpsertCustomerCreditProfileDto } from './dto/upsert-customer-credit-profile.dto.js';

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

interface LockedCustomerRow {
  id: string;
  code: string;
  name: string;
  contact_person: string | null;
  email: string | null;
  phone: string | null;
  billing_address: string | null;
  country_id: string | null;
  state_id: string | null;
  city_id: string | null;
  tax_registration_no: string | null;
  default_currency_id: string | null;
  payment_terms_days: number | null;
  contact_group: string | null;
  classification: string | null;
  company_type: string | null;
  business_type: string | null;
  area: string | null;
  potential: string | null;
  handled_by: string | null;
  sales_coordinator: string | null;
  sales_person_id: string | null;
  sales_person_name: string | null;
  import_help_desk: string | null;
  export_help_desk: string | null;
  po_box: string | null;
  zip_code: string | null;
  notes: string | null;
  is_active: boolean;
  updated_at: Date;
}

interface LockedCreditProfileRow {
  id: string;
  customer_id: string;
  currency_id: string;
  credit_limit: Prisma.Decimal | string;
  payment_terms_days: number | null;
  is_on_hold: boolean;
  hold_reason: string | null;
  hold_at: Date | null;
  hold_by_id: string | null;
  released_at: Date | null;
  released_by_id: string | null;
  updated_at: Date;
}

const CUSTOMER_SELECT = {
  id: true,
  code: true,
  name: true,
  contactPerson: true,
  email: true,
  phone: true,
  billingAddress: true,
  countryId: true,
  stateId: true,
  cityId: true,
  taxRegistrationNo: true,
  defaultCurrencyId: true,
  paymentTermsDays: true,
  contactGroup: true,
  classification: true,
  companyType: true,
  businessType: true,
  area: true,
  potential: true,
  handledBy: true,
  salesCoordinator: true,
  salesPersonId: true,
  salesPersonName: true,
  salesPerson: {
    select: { id: true, userCode: true, name: true, email: true },
  },
  importHelpDesk: true,
  exportHelpDesk: true,
  poBox: true,
  zipCode: true,
  notes: true,
  isActive: true,
  createdById: true,
  createdAt: true,
  updatedAt: true,
  contacts: {
    select: {
      id: true,
      contactName: true,
      designation: true,
      email: true,
      phone: true,
      status: true,
      sex: true,
      marriageStatus: true,
      nationality: true,
      isPrimary: true,
    },
    orderBy: { createdAt: 'asc' },
  },
  activities: {
    select: {
      id: true,
      activityCode: true,
      executive: true,
      status: true,
      notes: true,
      activityDate: true,
    },
    orderBy: { createdAt: 'asc' },
  },
  country: {
    select: {
      id: true,
      code: true,
      name: true,
      isActive: true,
    },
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
    select: {
      id: true,
      stateId: true,
      name: true,
      isActive: true,
    },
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
} as const;

const CREDIT_PROFILE_SELECT = {
  id: true,
  customerId: true,
  currencyId: true,
  creditLimit: true,
  paymentTermsDays: true,
  isOnHold: true,
  holdReason: true,
  holdAt: true,
  holdById: true,
  releasedAt: true,
  releasedById: true,
  updatedById: true,
  createdAt: true,
  updatedAt: true,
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
} as const;

@Injectable()
export class CustomersService {
  constructor(private readonly prisma: PrismaService) {}

  async listSalesPersons() {
    return this.prisma.user.findMany({
      where: {
        isActive: true,
        userRoles: {
          some: {
            role: {
              name: { contains: 'sales', mode: 'insensitive' },
            },
          },
        },
      },
      orderBy: [{ name: 'asc' }, { email: 'asc' }],
      select: {
        id: true,
        userCode: true,
        name: true,
        email: true,
      },
    });
  }

  async createCustomer(dto: CreateCustomerDto, actorId: string) {
    const code = dto.code.trim().toUpperCase();
    const name = dto.name.trim();
    const contacts = dto.contacts ?? [];
    const activities = dto.activities ?? [];
    const contactPerson =
      dto.contactPerson ?? (contacts[0]?.contactName?.trim() || null);
    const email = dto.email ?? null;
    const phone = dto.phone ?? null;
    const billingAddress = dto.billingAddress ?? null;
    const countryId = dto.countryId ?? null;
    const stateId = dto.stateId ?? null;
    const cityId = dto.cityId ?? null;
    const taxRegistrationNo = dto.taxRegistrationNo ?? null;
    const defaultCurrencyId = dto.defaultCurrencyId ?? null;
    const paymentTermsDays = dto.paymentTermsDays ?? null;
    const contactGroup = dto.contactGroup ?? null;
    const classification = dto.classification ?? null;
    const companyType = dto.companyType ?? null;
    const businessType = dto.businessType ?? null;
    const area = dto.area ?? null;
    const potential = dto.potential ?? null;
    const handledBy = dto.handledBy ?? null;
    const salesCoordinator = dto.salesCoordinator ?? null;
    const salesPersonId = dto.salesPersonId || null;
    let salesPersonName = dto.salesPersonName.trim();
    const importHelpDesk = dto.importHelpDesk ?? null;
    const exportHelpDesk = dto.exportHelpDesk ?? null;
    const poBox = dto.poBox ?? null;
    const zipCode = dto.zipCode ?? null;
    const notes = dto.notes ?? null;

    try {
      return await this.prisma.$transaction(async (tx) => {
        // Canonical lock order: Country -> State -> City -> Currency (all FOR SHARE)
        await this.lockAndValidateCustomerReferences(tx, {
          countryId,
          stateId,
          cityId,
          defaultCurrencyId,
        });

        if (salesPersonId) {
          const sp = await tx.user.findFirst({
            where: { id: salesPersonId, isActive: true },
            select: { id: true, name: true },
          });
          if (!sp) {
            throw new UnprocessableEntityException(
              `Active salesperson user ${salesPersonId} not found`,
            );
          }
          if (!salesPersonName) {
            salesPersonName = sp.name;
          }
        }

        const existing = await tx.customer.findUnique({
          where: { code },
          select: { id: true },
        });
        if (existing) {
          throw new ConflictException(
            `Customer with code ${code} already exists`,
          );
        }

        const created = await tx.customer.create({
          data: {
            code,
            name,
            contactPerson,
            email,
            phone,
            billingAddress,
            countryId,
            stateId,
            cityId,
            taxRegistrationNo,
            defaultCurrencyId,
            paymentTermsDays,
            contactGroup,
            classification,
            companyType,
            businessType,
            area,
            potential,
            handledBy,
            salesCoordinator,
            salesPersonId,
            salesPersonName,
            importHelpDesk,
            exportHelpDesk,
            poBox,
            zipCode,
            notes,
            isActive: true,
            createdById: actorId,
            ...(contacts.length > 0
              ? {
                  contacts: {
                    create: contacts.map((c, idx) => ({
                      contactName: c.contactName.trim(),
                      designation: c.designation ?? null,
                      email: c.email ?? null,
                      phone: c.phone ?? null,
                      status: c.status || 'Active',
                      sex: c.sex ?? null,
                      marriageStatus: c.marriageStatus ?? null,
                      nationality: c.nationality ?? null,
                      isPrimary: c.isPrimary ?? idx === 0,
                    })),
                  },
                }
              : {}),
            ...(activities.length > 0
              ? {
                  activities: {
                    create: activities.map((a) => ({
                      activityCode: a.activityCode.trim().toUpperCase(),
                      executive: a.executive ?? null,
                      status: a.status || 'Open',
                      notes: a.notes ?? null,
                      activityDate: a.activityDate
                        ? new Date(a.activityDate)
                        : null,
                    })),
                  },
                }
              : {}),
          },
          select: CUSTOMER_SELECT,
        });

        await this.writeAuditLog(tx, actorId, 'CUSTOMERS', 'CUSTOMER_CREATED', {
          entityType: 'Customer',
          entityId: created.id,
          after: {
            code: created.code,
            name: created.name,
            contactPerson: created.contactPerson,
            email: created.email,
            phone: created.phone,
            billingAddress: created.billingAddress,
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
      this.rethrowDatabaseError(error, `Customer with code ${code} already exists`);
    }
  }

  async listCustomers(
    query: ListCustomersQueryDto,
  ): Promise<PaginatedResult<unknown>> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 50;
    const skip = (page - 1) * limit;

    const where: Prisma.CustomerWhereInput = {};
    if (query.isActive !== undefined) {
      where.isActive = query.isActive;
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
      this.prisma.customer.findMany({
        where,
        select: CUSTOMER_SELECT,
        orderBy: [{ name: 'asc' }, { code: 'asc' }, { id: 'asc' }],
        skip,
        take: limit,
      }),
      this.prisma.customer.count({ where }),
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

  async getCustomerById(id: string) {
    const customer = await this.prisma.customer.findUnique({
      where: { id },
      select: CUSTOMER_SELECT,
    });
    if (!customer) {
      throw new NotFoundException(`Customer ${id} not found`);
    }
    return customer;
  }

  async updateCustomer(id: string, dto: UpdateCustomerDto, actorId: string) {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const preRead = await tx.customer.findUnique({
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
          throw new NotFoundException(`Customer ${id} not found`);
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

        // Canonical lock order: Country -> State -> City -> Currency (FOR SHARE) -> Customer (FOR UPDATE)
        await this.lockAndValidateCustomerReferences(tx, {
          countryId: nextCountryId,
          stateId: nextStateId,
          cityId: nextCityId,
          defaultCurrencyId: nextCurrencyId,
        });

        const lockedRows = await tx.$queryRaw<LockedCustomerRow[]>`
          SELECT
            id,
            code,
            name,
            contact_person,
            email,
            phone,
            billing_address,
            country_id,
            state_id,
            city_id,
            tax_registration_no,
            default_currency_id,
            payment_terms_days,
            contact_group,
            classification,
            company_type,
            business_type,
            area,
            potential,
            handled_by,
            sales_coordinator,
            sales_person_id,
            sales_person_name,
            import_help_desk,
            export_help_desk,
            po_box,
            zip_code,
            notes,
            is_active,
            updated_at
          FROM customers
          WHERE id = ${id}::uuid
          FOR UPDATE
        `;
        const locked = lockedRows[0];
        if (!locked) {
          throw new NotFoundException(`Customer ${id} not found`);
        }

        // Revalidate pre-read state after acquiring locks
        if (
          locked.country_id !== preRead.countryId ||
          locked.state_id !== preRead.stateId ||
          locked.city_id !== preRead.cityId ||
          locked.default_currency_id !== preRead.defaultCurrencyId ||
          locked.is_active !== preRead.isActive ||
          locked.updated_at.getTime() !== preRead.updatedAt.getTime()
        ) {
          throw new ConflictException(
            `Customer ${id} changed concurrently during update`,
          );
        }

        if (!locked.is_active) {
          throw new ConflictException(`Cannot update inactive customer ${id}`);
        }

        const nextCode =
          dto.code !== undefined ? dto.code.trim().toUpperCase() : locked.code;
        if (nextCode !== locked.code) {
          const duplicate = await tx.customer.findUnique({
            where: { code: nextCode },
            select: { id: true },
          });
          if (duplicate && duplicate.id !== id) {
            throw new ConflictException(
              `Customer with code ${nextCode} already exists`,
            );
          }
        }

        if (dto.salesPersonId) {
          const sp = await tx.user.findFirst({
            where: { id: dto.salesPersonId, isActive: true },
            select: { id: true, name: true },
          });
          if (!sp) {
            throw new UnprocessableEntityException(
              `Active salesperson user ${dto.salesPersonId} not found`,
            );
          }
        }

        const nextValues = {
          code: nextCode,
          name: dto.name !== undefined ? dto.name.trim() : locked.name,
          contactPerson:
            dto.contactPerson !== undefined
              ? dto.contactPerson
              : locked.contact_person,
          email: dto.email !== undefined ? dto.email : locked.email,
          phone: dto.phone !== undefined ? dto.phone : locked.phone,
          billingAddress:
            dto.billingAddress !== undefined
              ? dto.billingAddress
              : locked.billing_address,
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
          contactGroup:
            dto.contactGroup !== undefined
              ? dto.contactGroup
              : locked.contact_group,
          classification:
            dto.classification !== undefined
              ? dto.classification
              : locked.classification,
          companyType:
            dto.companyType !== undefined
              ? dto.companyType
              : locked.company_type,
          businessType:
            dto.businessType !== undefined
              ? dto.businessType
              : locked.business_type,
          area: dto.area !== undefined ? dto.area : locked.area,
          potential:
            dto.potential !== undefined ? dto.potential : locked.potential,
          handledBy:
            dto.handledBy !== undefined ? dto.handledBy : locked.handled_by,
          salesCoordinator:
            dto.salesCoordinator !== undefined
              ? dto.salesCoordinator
              : locked.sales_coordinator,
          salesPersonId:
            dto.salesPersonId !== undefined
              ? dto.salesPersonId || null
              : locked.sales_person_id,
          salesPersonName:
            dto.salesPersonName !== undefined
              ? dto.salesPersonName.trim()
              : locked.sales_person_name,
          importHelpDesk:
            dto.importHelpDesk !== undefined
              ? dto.importHelpDesk
              : locked.import_help_desk,
          exportHelpDesk:
            dto.exportHelpDesk !== undefined
              ? dto.exportHelpDesk
              : locked.export_help_desk,
          poBox: dto.poBox !== undefined ? dto.poBox : locked.po_box,
          zipCode: dto.zipCode !== undefined ? dto.zipCode : locked.zip_code,
          notes: dto.notes !== undefined ? dto.notes : locked.notes,
        };

        const currentValues = {
          code: locked.code,
          name: locked.name,
          contactPerson: locked.contact_person,
          email: locked.email,
          phone: locked.phone,
          billingAddress: locked.billing_address,
          countryId: locked.country_id,
          stateId: locked.state_id,
          cityId: locked.city_id,
          taxRegistrationNo: locked.tax_registration_no,
          defaultCurrencyId: locked.default_currency_id,
          paymentTermsDays: locked.payment_terms_days,
          contactGroup: locked.contact_group,
          classification: locked.classification,
          companyType: locked.company_type,
          businessType: locked.business_type,
          area: locked.area,
          potential: locked.potential,
          handledBy: locked.handled_by,
          salesCoordinator: locked.sales_coordinator,
          salesPersonId: locked.sales_person_id,
          salesPersonName: locked.sales_person_name,
          importHelpDesk: locked.import_help_desk,
          exportHelpDesk: locked.export_help_desk,
          poBox: locked.po_box,
          zipCode: locked.zip_code,
          notes: locked.notes,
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

        const hasSubtableChanges =
          dto.contacts !== undefined || dto.activities !== undefined;

        if (Object.keys(afterDiff).length === 0 && !hasSubtableChanges) {
          return tx.customer.findUniqueOrThrow({
            where: { id },
            select: CUSTOMER_SELECT,
          });
        }

        if (dto.contacts !== undefined) {
          await tx.customerContact.deleteMany({ where: { customerId: id } });
          if (dto.contacts.length > 0) {
            await tx.customerContact.createMany({
              data: dto.contacts.map((c, idx) => ({
                customerId: id,
                contactName: c.contactName.trim(),
                designation: c.designation ?? null,
                email: c.email ?? null,
                phone: c.phone ?? null,
                status: c.status || 'Active',
                sex: c.sex ?? null,
                marriageStatus: c.marriageStatus ?? null,
                nationality: c.nationality ?? null,
                isPrimary: c.isPrimary ?? idx === 0,
              })),
            });
          }
          afterDiff.contactsCount = dto.contacts.length;
        }

        if (dto.activities !== undefined) {
          await tx.customerActivity.deleteMany({ where: { customerId: id } });
          if (dto.activities.length > 0) {
            await tx.customerActivity.createMany({
              data: dto.activities.map((a) => ({
                customerId: id,
                activityCode: a.activityCode.trim().toUpperCase(),
                executive: a.executive ?? null,
                status: a.status || 'Open',
                notes: a.notes ?? null,
                activityDate: a.activityDate ? new Date(a.activityDate) : null,
              })),
            });
          }
          afterDiff.activitiesCount = dto.activities.length;
        }

        const scalarKeysChanged = Object.keys(nextValues).some(
          (key) =>
            nextValues[key as keyof typeof nextValues] !==
            currentValues[key as keyof typeof currentValues],
        );

        const updated = scalarKeysChanged
          ? await tx.customer.update({
              where: { id },
              data: nextValues,
              select: CUSTOMER_SELECT,
            })
          : await tx.customer.findUniqueOrThrow({
              where: { id },
              select: CUSTOMER_SELECT,
            });

        await this.writeAuditLog(tx, actorId, 'CUSTOMERS', 'CUSTOMER_UPDATED', {
          entityType: 'Customer',
          entityId: updated.id,
          before: beforeDiff,
          after: afterDiff,
        });

        return updated;
      });
    } catch (error) {
      this.rethrowDatabaseError(error, 'Customer update conflicts with existing data');
    }
  }

  async deactivateCustomer(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const lockedRows = await tx.$queryRaw<Array<{ id: string; is_active: boolean }>>`
        SELECT id, is_active
        FROM customers
        WHERE id = ${id}::uuid
        FOR UPDATE
      `;
      const locked = lockedRows[0];
      if (!locked) {
        throw new NotFoundException(`Customer ${id} not found`);
      }
      if (!locked.is_active) {
        throw new ConflictException(`Customer ${id} is already inactive`);
      }

      const [
        openEnquiries,
        openQuotations,
        openConfirmedBookings,
        openJobs,
        inFlightJournals,
      ] = await Promise.all([
        tx.salesEnquiry.count({
          where: {
            customerId: id,
            status: { in: [EnquiryStatus.OPEN, EnquiryStatus.QUOTED] },
          },
        }),
        tx.quotation.count({
          where: {
            customerId: id,
            status: {
              in: [
                QuotationStatus.DRAFT,
                QuotationStatus.PENDING_APPROVAL,
                QuotationStatus.APPROVED,
                QuotationStatus.SENT,
              ],
            },
          },
        }),
        tx.booking.count({
          where: {
            customerId: id,
            status: BookingStatus.CONFIRMED,
            OR: [
              { job: { is: null } },
              { job: { closureStatus: { not: JobClosureStatus.CLOSED } } },
            ],
          },
        }),
        tx.job.count({
          where: {
            customerId: id,
            closureStatus: {
              in: [
                JobClosureStatus.OPEN,
                JobClosureStatus.READY_FOR_CLOSURE,
                JobClosureStatus.REOPENED,
              ],
            },
          },
        }),
        tx.journalEntryLine.count({
          where: {
            customerId: id,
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
        openEnquiries > 0 ||
        openQuotations > 0 ||
        openConfirmedBookings > 0 ||
        openJobs > 0 ||
        inFlightJournals > 0
      ) {
        throw new ConflictException(
          'Cannot deactivate customer with active enquiries, quotations, bookings, jobs, or unposted journal entries',
        );
      }

      const deactivated = await tx.customer.update({
        where: { id },
        data: { isActive: false },
        select: CUSTOMER_SELECT,
      });

      await this.writeAuditLog(
        tx,
        actorId,
        'CUSTOMERS',
        'CUSTOMER_DEACTIVATED',
        {
          entityType: 'Customer',
          entityId: deactivated.id,
          before: { isActive: true },
          after: { isActive: false },
        },
      );

      return deactivated;
    });
  }

  async reactivateCustomer(id: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      const lockedRows = await tx.$queryRaw<Array<{ id: string; is_active: boolean }>>`
        SELECT id, is_active
        FROM customers
        WHERE id = ${id}::uuid
        FOR UPDATE
      `;
      const locked = lockedRows[0];
      if (!locked) {
        throw new NotFoundException(`Customer ${id} not found`);
      }
      if (locked.is_active) {
        throw new ConflictException(`Customer ${id} is already active`);
      }

      const reactivated = await tx.customer.update({
        where: { id },
        data: { isActive: true },
        select: CUSTOMER_SELECT,
      });

      await this.writeAuditLog(
        tx,
        actorId,
        'CUSTOMERS',
        'CUSTOMER_REACTIVATED',
        {
          entityType: 'Customer',
          entityId: reactivated.id,
          before: { isActive: false },
          after: { isActive: true },
        },
      );

      return reactivated;
    });
  }

  async getCustomerCreditProfile(customerId: string) {
    const customer = await this.prisma.customer.findUnique({
      where: { id: customerId },
      select: { id: true },
    });
    if (!customer) {
      throw new NotFoundException(`Customer ${customerId} not found`);
    }

    return this.prisma.customerCreditProfile.findUnique({
      where: { customerId },
      select: CREDIT_PROFILE_SELECT,
    });
  }

  async upsertCustomerCreditProfile(
    customerId: string,
    dto: UpsertCustomerCreditProfileDto,
    actorId: string,
  ) {
    const nextCreditLimit = new Prisma.Decimal(dto.creditLimit);

    return this.prisma.$transaction(async (tx) => {
      const preReadProfile = await tx.customerCreditProfile.findUnique({
        where: { customerId },
        select: {
          id: true,
          currencyId: true,
          creditLimit: true,
          paymentTermsDays: true,
          updatedAt: true,
        },
      });

      // Canonical lock order: Currency (FOR SHARE) -> Customer (FOR SHARE) -> advisory lock -> customer_credit_profiles (FOR UPDATE)
      await this.lockAndValidateActiveCurrency(tx, dto.currencyId);
      await this.lockAndValidateCustomer(tx, customerId, {
        requireActive: true,
      });

      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtext(${`customer_credit_profile:${customerId}`}))
      `;

      const lockedRows = await tx.$queryRaw<LockedCreditProfileRow[]>`
        SELECT
          id,
          customer_id,
          currency_id,
          credit_limit,
          payment_terms_days,
          is_on_hold,
          hold_reason,
          hold_at,
          hold_by_id,
          released_at,
          released_by_id,
          updated_at
        FROM customer_credit_profiles
        WHERE customer_id = ${customerId}::uuid
        FOR UPDATE
      `;
      const existing = lockedRows[0] ?? null;

      if (
        (preReadProfile === null && existing !== null) ||
        (preReadProfile !== null &&
          (existing === null ||
            existing.id !== preReadProfile.id ||
            existing.updated_at.getTime() !==
              preReadProfile.updatedAt.getTime()))
      ) {
        throw new ConflictException(
          `Customer credit profile for ${customerId} changed concurrently`,
        );
      }

      if (!existing) {
        const created = await tx.customerCreditProfile.create({
          data: {
            customerId,
            currencyId: dto.currencyId,
            creditLimit: nextCreditLimit,
            paymentTermsDays: dto.paymentTermsDays ?? null,
            updatedById: actorId,
          },
          select: CREDIT_PROFILE_SELECT,
        });

        await this.writeAuditLog(
          tx,
          actorId,
          'CUSTOMER_CREDIT',
          'CUSTOMER_CREDIT_PROFILE_CREATED',
          {
            entityType: 'CustomerCreditProfile',
            entityId: created.id,
            customerId,
            after: {
              currencyId: created.currencyId,
              creditLimit: created.creditLimit.toString(),
              paymentTermsDays: created.paymentTermsDays,
              isOnHold: created.isOnHold,
            },
          },
        );

        return created;
      }

      const nextPaymentTermsDays =
        dto.paymentTermsDays !== undefined
          ? dto.paymentTermsDays
          : existing.payment_terms_days;
      const existingLimit = new Prisma.Decimal(existing.credit_limit);

      const beforeDiff: Record<string, unknown> = {};
      const afterDiff: Record<string, unknown> = {};

      if (existing.currency_id !== dto.currencyId) {
        beforeDiff.currencyId = existing.currency_id;
        afterDiff.currencyId = dto.currencyId;
      }
      if (!existingLimit.equals(nextCreditLimit)) {
        beforeDiff.creditLimit = existingLimit.toString();
        afterDiff.creditLimit = nextCreditLimit.toString();
      }
      if (existing.payment_terms_days !== nextPaymentTermsDays) {
        beforeDiff.paymentTermsDays = existing.payment_terms_days;
        afterDiff.paymentTermsDays = nextPaymentTermsDays;
      }

      if (Object.keys(afterDiff).length === 0) {
        return tx.customerCreditProfile.findUniqueOrThrow({
          where: { id: existing.id },
          select: CREDIT_PROFILE_SELECT,
        });
      }

      const updated = await tx.customerCreditProfile.update({
        where: { id: existing.id },
        data: {
          currencyId: dto.currencyId,
          creditLimit: nextCreditLimit,
          paymentTermsDays: nextPaymentTermsDays,
          updatedById: actorId,
        },
        select: CREDIT_PROFILE_SELECT,
      });

      await this.writeAuditLog(
        tx,
        actorId,
        'CUSTOMER_CREDIT',
        'CUSTOMER_CREDIT_PROFILE_UPDATED',
        {
          entityType: 'CustomerCreditProfile',
          entityId: updated.id,
          customerId,
          before: beforeDiff,
          after: afterDiff,
        },
      );

      return updated;
    });
  }

  async holdCustomerCredit(
    customerId: string,
    dto: HoldCustomerCreditDto,
    actorId: string,
  ) {
    const holdReason = dto.holdReason.trim();
    if (!holdReason) {
      throw new UnprocessableEntityException('holdReason must not be empty');
    }

    return this.prisma.$transaction(async (tx) => {
      await this.lockAndValidateCustomer(tx, customerId, {
        requireActive: true,
      });

      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtext(${`customer_credit_profile:${customerId}`}))
      `;

      const lockedRows = await tx.$queryRaw<LockedCreditProfileRow[]>`
        SELECT
          id,
          customer_id,
          currency_id,
          credit_limit,
          payment_terms_days,
          is_on_hold,
          hold_reason,
          hold_at,
          hold_by_id,
          released_at,
          released_by_id,
          updated_at
        FROM customer_credit_profiles
        WHERE customer_id = ${customerId}::uuid
        FOR UPDATE
      `;
      const profile = lockedRows[0];
      if (!profile) {
        throw new NotFoundException(
          `Customer credit profile for customer ${customerId} not found`,
        );
      }
      if (profile.is_on_hold) {
        throw new ConflictException(
          `Customer credit profile for customer ${customerId} is already on hold`,
        );
      }

      const holdAt = new Date();
      const updated = await tx.customerCreditProfile.update({
        where: { id: profile.id },
        data: {
          isOnHold: true,
          holdReason,
          holdAt,
          holdById: actorId,
        },
        select: CREDIT_PROFILE_SELECT,
      });

      await this.writeAuditLog(
        tx,
        actorId,
        'CUSTOMER_CREDIT',
        'CUSTOMER_CREDIT_HOLD_PLACED',
        {
          entityType: 'CustomerCreditProfile',
          entityId: updated.id,
          customerId,
          before: {
            isOnHold: false,
            holdReason: profile.hold_reason,
            holdAt: profile.hold_at,
            holdById: profile.hold_by_id,
          },
          after: {
            isOnHold: true,
            holdReason: updated.holdReason,
            holdAt: updated.holdAt,
            holdById: updated.holdById,
          },
        },
      );

      return updated;
    });
  }

  async releaseCustomerCredit(customerId: string, actorId: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockAndValidateCustomer(tx, customerId, {
        requireActive: false,
      });

      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtext(${`customer_credit_profile:${customerId}`}))
      `;

      const lockedRows = await tx.$queryRaw<LockedCreditProfileRow[]>`
        SELECT
          id,
          customer_id,
          currency_id,
          credit_limit,
          payment_terms_days,
          is_on_hold,
          hold_reason,
          hold_at,
          hold_by_id,
          released_at,
          released_by_id,
          updated_at
        FROM customer_credit_profiles
        WHERE customer_id = ${customerId}::uuid
        FOR UPDATE
      `;
      const profile = lockedRows[0];
      if (!profile) {
        throw new NotFoundException(
          `Customer credit profile for customer ${customerId} not found`,
        );
      }
      if (!profile.is_on_hold) {
        throw new ConflictException(
          `Customer credit profile for customer ${customerId} is not on hold`,
        );
      }

      const releasedAt = new Date();
      const updated = await tx.customerCreditProfile.update({
        where: { id: profile.id },
        data: {
          isOnHold: false,
          releasedAt,
          releasedById: actorId,
          updatedById: actorId,
        },
        select: CREDIT_PROFILE_SELECT,
      });

      await this.writeAuditLog(
        tx,
        actorId,
        'CUSTOMER_CREDIT',
        'CUSTOMER_CREDIT_HOLD_RELEASED',
        {
          entityType: 'CustomerCreditProfile',
          entityId: updated.id,
          customerId,
          before: {
            isOnHold: true,
            releasedAt: profile.released_at,
            releasedById: profile.released_by_id,
          },
          after: {
            isOnHold: false,
            releasedAt: updated.releasedAt,
            releasedById: updated.releasedById,
          },
        },
      );

      return updated;
    });
  }

  private async lockAndValidateCustomerReferences(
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
        SELECT id, is_active
        FROM countries
        WHERE id = ${refs.countryId}::uuid
        FOR SHARE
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
        SELECT id, country_id, is_active
        FROM states
        WHERE id = ${refs.stateId}::uuid
        FOR SHARE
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
    const currencyRows = await tx.$queryRaw<LockedActiveRow[]>`
      SELECT id, is_active
      FROM currencies
      WHERE id = ${currencyId}::uuid
      FOR SHARE
    `;
    const currency = currencyRows[0];
    if (!currency) {
      throw new NotFoundException(`Currency ${currencyId} not found`);
    }
    if (!currency.is_active) {
      throw new UnprocessableEntityException(
        `Currency ${currencyId} is inactive`,
      );
    }
  }

  private async lockAndValidateCustomer(
    tx: Prisma.TransactionClient,
    customerId: string,
    opts: { requireActive: boolean },
  ) {
    const rows = await tx.$queryRaw<LockedActiveRow[]>`
      SELECT id, is_active
      FROM customers
      WHERE id = ${customerId}::uuid
      FOR SHARE
    `;
    const customer = rows[0];
    if (!customer) {
      throw new NotFoundException(`Customer ${customerId} not found`);
    }
    if (opts.requireActive && !customer.is_active) {
      throw new UnprocessableEntityException(
        `Customer ${customerId} is inactive`,
      );
    }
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
