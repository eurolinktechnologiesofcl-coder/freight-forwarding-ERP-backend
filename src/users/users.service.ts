import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { randomBytes } from 'crypto';
import { PrismaService } from '../database/prisma.service.js';
import type {
  CreateUserDto,
  ResetPasswordDto,
  UpdateUserDto,
} from './dto/users.dto.js';
import type {
  AssignRolePermissionsDto,
  CreateRoleDto,
  UpdateRoleDto,
} from './dto/roles.dto.js';

const USER_PUBLIC_SELECT = {
  id: true,
  userCode: true,
  name: true,
  email: true,
  phone: true,
  branchId: true,
  departmentId: true,
  designationId: true,
  reportingManagerId: true,
  employeeReference: true,
  isActive: true,
  lastLoginAt: true,
  createdAt: true,
  updatedAt: true,
  branch: { select: { id: true, code: true, name: true } },
  department: { select: { id: true, code: true, name: true } },
  designation: { select: { id: true, code: true, name: true } },
  reportingManager: { select: { id: true, name: true, email: true } },
  userRoles: {
    select: {
      role: { select: { id: true, name: true, description: true } },
    },
  },
} as const;

@Injectable()
export class UsersService {
  constructor(private readonly prisma: PrismaService) {}

  async listUsers() {
    return this.prisma.user.findMany({
      select: USER_PUBLIC_SELECT,
      orderBy: [{ createdAt: 'asc' }],
    });
  }

  async getUser(id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: {
        ...USER_PUBLIC_SELECT,
        auditLogs: {
          orderBy: { createdAt: 'desc' },
          take: 25,
          select: {
            id: true,
            module: true,
            action: true,
            description: true,
            createdAt: true,
          },
        },
      },
    });
    if (!user) {
      throw new NotFoundException(`User ${id} not found`);
    }
    return user;
  }

  async listRoles() {
    return this.prisma.role.findMany({
      include: {
        _count: {
          select: {
            userRoles: true,
            rolePermissions: true,
          },
        },
      },
      orderBy: { name: 'asc' },
    });
  }

  async listPermissions() {
    return this.prisma.permission.findMany({
      orderBy: { name: 'asc' },
    });
  }

  async getRole(id: string) {
    const role = await this.prisma.role.findUnique({
      where: { id },
      include: {
        rolePermissions: {
          include: {
            permission: {
              select: { id: true, name: true, description: true },
            },
          },
          orderBy: { permission: { name: 'asc' } },
        },
        userRoles: {
          include: {
            user: {
              select: {
                id: true,
                userCode: true,
                name: true,
                email: true,
                isActive: true,
              },
            },
          },
        },
        _count: {
          select: { userRoles: true, rolePermissions: true },
        },
      },
    });
    if (!role) {
      throw new NotFoundException(`Role ${id} not found`);
    }
    return role;
  }

  async createRole(dto: CreateRoleDto, actorId: string) {
    const existing = await this.prisma.role.findUnique({
      where: { name: dto.name },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException(`Role "${dto.name}" already exists`);
    }

    const uniquePermissionIds = Array.from(new Set(dto.permissionIds ?? []));
    if (uniquePermissionIds.length > 0) {
      const count = await this.prisma.permission.count({
        where: { id: { in: uniquePermissionIds } },
      });
      if (count !== uniquePermissionIds.length) {
        throw new BadRequestException(
          'One or more selected permissions do not exist',
        );
      }
    }

    return this.prisma.$transaction(async (tx) => {
      const created = await tx.role.create({
        data: {
          name: dto.name,
          description: dto.description ?? null,
          ...(uniquePermissionIds.length > 0
            ? {
                rolePermissions: {
                  create: uniquePermissionIds.map((permissionId) => ({
                    permissionId,
                  })),
                },
              }
            : {}),
        },
        include: {
          _count: { select: { userRoles: true, rolePermissions: true } },
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'ROLES',
          action: 'ROLE_CREATED',
          description: `Created role "${created.name}" with ${uniquePermissionIds.length} permission(s)`,
        },
      });

      return created;
    });
  }

  async updateRole(id: string, dto: UpdateRoleDto, actorId: string) {
    const existing = await this.prisma.role.findUnique({
      where: { id },
      select: { id: true, name: true },
    });
    if (!existing) {
      throw new NotFoundException(`Role ${id} not found`);
    }

    if (dto.name && dto.name !== existing.name) {
      const conflict = await this.prisma.role.findUnique({
        where: { name: dto.name },
        select: { id: true },
      });
      if (conflict) {
        throw new ConflictException(`Role "${dto.name}" already exists`);
      }
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.role.update({
        where: { id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name } : {}),
          ...(dto.description !== undefined
            ? { description: dto.description }
            : {}),
        },
        include: {
          _count: { select: { userRoles: true, rolePermissions: true } },
        },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'ROLES',
          action: 'ROLE_UPDATED',
          description: `Updated role "${updated.name}"`,
        },
      });

      return updated;
    });
  }

  async deleteRole(id: string, actorId: string) {
    const existing = await this.prisma.role.findUnique({
      where: { id },
      include: { _count: { select: { userRoles: true } } },
    });
    if (!existing) {
      throw new NotFoundException(`Role ${id} not found`);
    }
    if (existing.name === 'System Administrator') {
      throw new ConflictException('System Administrator role cannot be deleted');
    }
    if (existing._count.userRoles > 0) {
      throw new ConflictException(
        `Cannot delete role "${existing.name}" because ${existing._count.userRoles} user(s) are assigned to it`,
      );
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.rolePermission.deleteMany({ where: { roleId: id } });
      await tx.role.delete({ where: { id } });
      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'ROLES',
          action: 'ROLE_DELETED',
          description: `Deleted role "${existing.name}"`,
        },
      });
    });

    return { id, deleted: true, name: existing.name };
  }

  async assignRolePermissions(
    id: string,
    dto: AssignRolePermissionsDto,
    actorId: string,
  ) {
    const existing = await this.prisma.role.findUnique({
      where: { id },
      select: { id: true, name: true },
    });
    if (!existing) {
      throw new NotFoundException(`Role ${id} not found`);
    }

    const uniquePermissionIds = Array.from(new Set(dto.permissionIds));
    if (uniquePermissionIds.length > 0) {
      const count = await this.prisma.permission.count({
        where: { id: { in: uniquePermissionIds } },
      });
      if (count !== uniquePermissionIds.length) {
        throw new BadRequestException(
          'One or more selected permissions do not exist',
        );
      }
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.rolePermission.deleteMany({ where: { roleId: id } });
      if (uniquePermissionIds.length > 0) {
        await tx.rolePermission.createMany({
          data: uniquePermissionIds.map((permissionId) => ({
            roleId: id,
            permissionId,
          })),
        });
      }

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'ROLES',
          action: 'ROLE_PERMISSIONS_ASSIGNED',
          description: `Assigned ${uniquePermissionIds.length} permission(s) to role "${existing.name}"`,
        },
      });
    });

    return this.getRole(id);
  }

  async createUser(dto: CreateUserDto, actorId: string) {
    const existing = await this.prisma.user.findUnique({
      where: { email: dto.email },
      select: { id: true },
    });
    if (existing) {
      throw new ConflictException(`A user with email ${dto.email} already exists`);
    }

    const rolesCount = await this.prisma.role.count({
      where: { id: { in: dto.roleIds } },
    });
    if (rolesCount !== new Set(dto.roleIds).size) {
      throw new BadRequestException('One or more selected roles do not exist');
    }

    const rawPassword =
      dto.password && dto.password.length >= 8
        ? dto.password
        : randomBytes(16).toString('hex');
    const passwordHash = await bcrypt.hash(rawPassword, 12);

    return this.prisma.$transaction(async (tx) => {
      const totalUsers = await tx.user.count();
      const userCode = `USR-${String(totalUsers + 1).padStart(4, '0')}`;

      const created = await tx.user.create({
        data: {
          userCode,
          name: dto.name,
          email: dto.email,
          phone: dto.phone ?? null,
          passwordHash,
          branchId: dto.branchId ?? null,
          departmentId: dto.departmentId ?? null,
          designationId: dto.designationId ?? null,
          reportingManagerId: dto.reportingManagerId ?? null,
          employeeReference: dto.employeeReference ?? null,
          isActive: dto.isActive ?? true,
          userRoles: {
            create: Array.from(new Set(dto.roleIds)).map((roleId) => ({
              roleId,
            })),
          },
        },
        select: USER_PUBLIC_SELECT,
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'USERS',
          action: 'USER_CREATED',
          description: `Created internal user ${created.email} (${created.userCode})`,
        },
      });

      return created;
    });
  }

  async updateUser(id: string, dto: UpdateUserDto, actorId: string) {
    const existing = await this.prisma.user.findUnique({
      where: { id },
      select: { id: true, email: true },
    });
    if (!existing) {
      throw new NotFoundException(`User ${id} not found`);
    }

    if (dto.email && dto.email !== existing.email) {
      const conflict = await this.prisma.user.findUnique({
        where: { email: dto.email },
        select: { id: true },
      });
      if (conflict) {
        throw new ConflictException(`Email ${dto.email} is already in use`);
      }
    }

    if (dto.roleIds) {
      const rolesCount = await this.prisma.role.count({
        where: { id: { in: dto.roleIds } },
      });
      if (rolesCount !== new Set(dto.roleIds).size) {
        throw new BadRequestException('One or more selected roles do not exist');
      }
    }

    return this.prisma.$transaction(async (tx) => {
      if (dto.roleIds) {
        await tx.userRole.deleteMany({ where: { userId: id } });
        await tx.userRole.createMany({
          data: Array.from(new Set(dto.roleIds)).map((roleId) => ({
            userId: id,
            roleId,
          })),
        });
      }

      const updated = await tx.user.update({
        where: { id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name } : {}),
          ...(dto.email !== undefined ? { email: dto.email } : {}),
          ...(dto.phone !== undefined ? { phone: dto.phone } : {}),
          ...(dto.branchId !== undefined ? { branchId: dto.branchId } : {}),
          ...(dto.departmentId !== undefined
            ? { departmentId: dto.departmentId }
            : {}),
          ...(dto.designationId !== undefined
            ? { designationId: dto.designationId }
            : {}),
          ...(dto.reportingManagerId !== undefined
            ? { reportingManagerId: dto.reportingManagerId }
            : {}),
          ...(dto.employeeReference !== undefined
            ? { employeeReference: dto.employeeReference }
            : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
        select: USER_PUBLIC_SELECT,
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'USERS',
          action: 'USER_UPDATED',
          description: `Updated internal user ${updated.email}`,
        },
      });

      return updated;
    });
  }

  async deactivateUser(id: string, actorId: string) {
    if (id === actorId) {
      throw new ConflictException('You cannot deactivate your own account');
    }

    const existing = await this.prisma.user.findUnique({
      where: { id },
      select: { id: true, email: true, isActive: true },
    });
    if (!existing) {
      throw new NotFoundException(`User ${id} not found`);
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id },
        data: { isActive: false },
        select: USER_PUBLIC_SELECT,
      });

      await tx.refreshToken.updateMany({
        where: { userId: id, revokedAt: null },
        data: { revokedAt: new Date() },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'USERS',
          action: 'USER_DEACTIVATED',
          description: `Deactivated user ${existing.email}`,
        },
      });

      return updated;
    });
  }

  async reactivateUser(id: string, actorId: string) {
    const existing = await this.prisma.user.findUnique({
      where: { id },
      select: { id: true, email: true },
    });
    if (!existing) {
      throw new NotFoundException(`User ${id} not found`);
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id },
        data: { isActive: true },
        select: USER_PUBLIC_SELECT,
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'USERS',
          action: 'USER_REACTIVATED',
          description: `Reactivated user ${existing.email}`,
        },
      });

      return updated;
    });
  }

  async resetPassword(id: string, dto: ResetPasswordDto, actorId: string) {
    const existing = await this.prisma.user.findUnique({
      where: { id },
      select: { id: true, email: true },
    });
    if (!existing) {
      throw new NotFoundException(`User ${id} not found`);
    }

    const passwordHash = await bcrypt.hash(dto.newPassword, 12);

    return this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id },
        data: { passwordHash },
      });

      await tx.refreshToken.updateMany({
        where: { userId: id, revokedAt: null },
        data: { revokedAt: new Date() },
      });

      await tx.auditLog.create({
        data: {
          userId: actorId,
          module: 'USERS',
          action: 'USER_PASSWORD_RESET',
          description: `Reset password for ${existing.email}`,
        },
      });

      return { id, email: existing.email, reset: true };
    });
  }
}
