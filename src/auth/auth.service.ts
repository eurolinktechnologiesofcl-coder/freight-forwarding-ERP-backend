import {
  BadRequestException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Prisma } from '@prisma/client';
import bcrypt from 'bcrypt';
import crypto from 'node:crypto';
import { PrismaService } from '../database/prisma.service.js';
import {
  EMAIL_PROVIDER,
  type EmailProvider,
} from '../notifications/email-provider.interface.js';
import { ChangePasswordDto } from './dto/change-password.dto.js';
import { ForgotPasswordDto } from './dto/forgot-password.dto.js';
import { LoginDto } from './dto/login.dto.js';
import { RefreshTokenDto } from './dto/refresh-token.dto.js';
import { ResetPasswordDto } from './dto/reset-password.dto.js';
import { UpdateMyProfileDto } from './dto/update-my-profile.dto.js';

export interface LoginResponse {
  accessToken: string;
  refreshToken: string;
  user: {
    id: string;
    name: string;
    email: string;
    roles: string[];
  };
}

export interface RefreshResponse {
  accessToken: string;
  refreshToken: string;
}

export interface LogoutResponse {
  message: string;
}

export interface PasswordResetResponse {
  message: string;
}

interface StoredPasswordResetOtp {
  otpHash: string;
  expiresAt: string;
  attempts: number;
  usedAt: string | null;
}

const PASSWORD_RESET_OTP_TTL_MS = 10 * 60 * 1000;
const PASSWORD_RESET_MAX_ATTEMPTS = 5;
const PASSWORD_RESET_KEY_PREFIX = 'AUTH_PASSWORD_RESET_OTP:';

type RefreshTxResult =
  | { status: 'NOT_FOUND' }
  | { status: 'REUSE_DETECTED'; familyId: string }
  | { status: 'EXPIRED'; tokenId: string }
  | { status: 'INACTIVE_USER' }
  | {
      status: 'ROTATED';
      userId: string;
      email: string;
      roles: string[];
      refreshToken: string;
    };

const DURATION_UNITS_MS: Record<string, number> = {
  s: 1000,
  m: 60 * 1000,
  h: 60 * 60 * 1000,
  d: 24 * 60 * 60 * 1000,
};

function parseDurationToMs(raw: string): number {
  const trimmed = raw.trim();
  const match = /^(\d+)([smhd])$/i.exec(trimmed);
  if (!match) {
    throw new Error(
      `Invalid duration format "${raw}". Expected values like 15m, 12h, or 7d.`,
    );
  }
  const amount = Number.parseInt(match[1], 10);
  const unit = match[2].toLowerCase();
  return amount * DURATION_UNITS_MS[unit];
}

@Injectable()
export class AuthService {
  private readonly refreshSecret: string;
  private readonly refreshExpiresInMs: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
    configService: ConfigService,
    @Optional()
    @Inject(EMAIL_PROVIDER)
    private readonly emailProvider?: EmailProvider,
  ) {
    const accessSecret = configService.get<string>('JWT_ACCESS_SECRET');
    if (!accessSecret) {
      throw new Error('JWT_ACCESS_SECRET environment variable is required.');
    }

    const refreshSecret = configService.get<string>('JWT_REFRESH_SECRET');
    if (!refreshSecret) {
      throw new Error('JWT_REFRESH_SECRET environment variable is required.');
    }

    const refreshExpiresIn =
      configService.get<string>('JWT_REFRESH_EXPIRES_IN') ?? '7d';

    this.refreshSecret = refreshSecret;
    this.refreshExpiresInMs = parseDurationToMs(refreshExpiresIn);
  }

  async login(loginDto: LoginDto): Promise<LoginResponse> {
    const user = await this.prisma.user.findUnique({
      where: { email: loginDto.email },
      include: {
        userRoles: {
          include: {
            role: {
              select: { name: true },
            },
          },
        },
      },
    });

    if (!user) {
      throw new UnauthorizedException('Invalid email or password');
    }

    const isPasswordValid = await bcrypt.compare(
      loginDto.password,
      user.passwordHash,
    );

    if (!isPasswordValid) {
      throw new UnauthorizedException('Invalid email or password');
    }

    if (!user.isActive) {
      throw new UnauthorizedException('Account is inactive');
    }

    const roles = user.userRoles.map((userRole) => userRole.role.name);

    const accessToken = await this.jwtService.signAsync({
      sub: user.id,
      email: user.email,
      roles,
    });

    const refreshToken = this.generateRawRefreshToken();
    const tokenHash = this.hashRefreshToken(refreshToken);
    const familyId = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + this.refreshExpiresInMs);

    await this.prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash,
        familyId,
        expiresAt,
      },
    });

    await this.prisma.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date() },
    });

    return {
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        roles,
      },
    };
  }

  async refresh(refreshTokenDto: RefreshTokenDto): Promise<RefreshResponse> {
    const tokenHash = this.hashRefreshToken(refreshTokenDto.refreshToken);
    const now = new Date();

    const txResult = await this.prisma.$transaction(
      async (tx): Promise<RefreshTxResult> => {
        const existingToken = await tx.refreshToken.findUnique({
          where: { tokenHash },
          include: {
            user: {
              select: {
                id: true,
                email: true,
                isActive: true,
                userRoles: {
                  select: {
                    role: {
                      select: { name: true },
                    },
                  },
                },
              },
            },
          },
        });

        if (!existingToken) {
          return { status: 'NOT_FOUND' };
        }

        // Reuse detection: a previously revoked/rotated token was presented again.
        if (existingToken.revokedAt !== null) {
          return {
            status: 'REUSE_DETECTED',
            familyId: existingToken.familyId,
          };
        }

        if (existingToken.expiresAt <= now) {
          return { status: 'EXPIRED', tokenId: existingToken.id };
        }

        if (!existingToken.user || !existingToken.user.isActive) {
          return { status: 'INACTIVE_USER' };
        }

        // Atomic conditional revocation prevents concurrent double-rotation.
        const revoked = await tx.refreshToken.updateMany({
          where: {
            id: existingToken.id,
            revokedAt: null,
          },
          data: {
            revokedAt: now,
            lastUsedAt: now,
          },
        });

        if (revoked.count !== 1) {
          return {
            status: 'REUSE_DETECTED',
            familyId: existingToken.familyId,
          };
        }

        const newRefreshToken = this.generateRawRefreshToken();
        const newTokenHash = this.hashRefreshToken(newRefreshToken);
        const newExpiresAt = new Date(now.getTime() + this.refreshExpiresInMs);

        await tx.refreshToken.create({
          data: {
            userId: existingToken.user.id,
            tokenHash: newTokenHash,
            familyId: existingToken.familyId,
            expiresAt: newExpiresAt,
          },
        });

        return {
          status: 'ROTATED',
          userId: existingToken.user.id,
          email: existingToken.user.email,
          roles: existingToken.user.userRoles.map((ur) => ur.role.name),
          refreshToken: newRefreshToken,
        };
      },
    );

    if (txResult.status === 'NOT_FOUND') {
      throw new UnauthorizedException('Invalid refresh token');
    }

    if (txResult.status === 'REUSE_DETECTED') {
      await this.prisma.refreshToken.updateMany({
        where: {
          familyId: txResult.familyId,
          revokedAt: null,
        },
        data: { revokedAt: now },
      });
      throw new UnauthorizedException('Invalid refresh token');
    }

    if (txResult.status === 'EXPIRED') {
      await this.prisma.refreshToken.updateMany({
        where: {
          id: txResult.tokenId,
          revokedAt: null,
        },
        data: {
          revokedAt: now,
          lastUsedAt: now,
        },
      });
      throw new UnauthorizedException('Invalid refresh token');
    }

    if (txResult.status === 'INACTIVE_USER') {
      throw new UnauthorizedException('Account is inactive');
    }

    const accessToken = await this.jwtService.signAsync({
      sub: txResult.userId,
      email: txResult.email,
      roles: txResult.roles,
    });

    return {
      accessToken,
      refreshToken: txResult.refreshToken,
    };
  }

  async logout(refreshTokenDto: RefreshTokenDto): Promise<LogoutResponse> {
    const tokenHash = this.hashRefreshToken(refreshTokenDto.refreshToken);

    await this.prisma.refreshToken.updateMany({
      where: {
        tokenHash,
        revokedAt: null,
      },
      data: {
        revokedAt: new Date(),
      },
    });

    return { message: 'Logged out successfully' };
  }

  async getProfile(user: {
    id: string;
    name: string;
    email: string;
    roles: string[];
  }): Promise<{
    id: string;
    name: string;
    email: string;
    phone: string | null;
    roles: string[];
    permissions: string[];
  }> {
    const userRecord = await this.prisma.user.findUnique({
      where: { id: user.id },
      select: {
        name: true,
        phone: true,
        userRoles: {
          select: {
            role: {
              select: {
                rolePermissions: {
                  select: {
                    permission: {
                      select: { name: true },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    const effectivePermissions = new Set<string>();
    for (const userRole of userRecord?.userRoles ?? []) {
      for (const rolePermission of userRole.role?.rolePermissions ?? []) {
        if (rolePermission.permission?.name) {
          effectivePermissions.add(rolePermission.permission.name);
        }
      }
    }

    return {
      id: user.id,
      name: userRecord?.name ?? user.name,
      email: user.email,
      phone: userRecord?.phone ?? null,
      roles: user.roles,
      permissions: Array.from(effectivePermissions).sort(),
    };
  }

  private generateRawRefreshToken(): string {
    return crypto.randomBytes(48).toString('base64url');
  }

  private hashRefreshToken(rawToken: string): string {
    return crypto
      .createHmac('sha256', this.refreshSecret)
      .update(rawToken)
      .digest('hex');
  }

  private hashPasswordResetOtp(userId: string, otp: string): string {
    return crypto
      .createHmac('sha256', this.refreshSecret)
      .update(`${userId}:${otp}`)
      .digest('hex');
  }

  async requestPasswordReset(
    dto: ForgotPasswordDto,
  ): Promise<PasswordResetResponse> {
    const normalizedEmail = dto.email.trim().toLowerCase();
    const genericMessage =
      'If an active account exists for this email, a 6-digit OTP has been sent.';

    const user = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: { id: true, name: true, email: true, isActive: true },
    });

    if (!user || !user.isActive) {
      return { message: genericMessage };
    }

    const otp = crypto.randomInt(100000, 1000000).toString();
    const otpHash = this.hashPasswordResetOtp(user.id, otp);
    const expiresAt = new Date(
      Date.now() + PASSWORD_RESET_OTP_TTL_MS,
    ).toISOString();
    const key = `${PASSWORD_RESET_KEY_PREFIX}${user.id}`;
    const payload: StoredPasswordResetOtp = {
      otpHash,
      expiresAt,
      attempts: 0,
      usedAt: null,
    };

    await this.prisma.systemSetting.upsert({
      where: { key },
      create: {
        key,
        valueJson: payload as unknown as Prisma.InputJsonValue,
        description: 'Temporary password reset OTP state',
        updatedById: user.id,
      },
      update: {
        valueJson: payload as unknown as Prisma.InputJsonValue,
        updatedById: user.id,
      },
    });

    if (!this.emailProvider) {
      throw new InternalServerErrorException(
        'Email provider is not configured for password reset OTP.',
      );
    }

    const sendResult = await this.emailProvider.sendEmail({
      to: user.email,
      recipientName: user.name,
      subject: 'APEX GLOBAL ERP — Password Reset OTP',
      body: [
        `Hello ${user.name || 'Admin'},`,
        '',
        'We received a request to reset your APEX GLOBAL Freight ERP password.',
        `Your 6-digit OTP code is: ${otp}`,
        '',
        'This OTP is valid for 10 minutes. Do not share this code with anyone.',
        'If you did not request a password reset, you can safely ignore this email.',
      ].join('\n'),
      idempotencyKey: `pwd-reset-${user.id}-${Date.now()}`,
    });

    if (sendResult.status === 'FAILED') {
      throw new InternalServerErrorException(
        sendResult.errorMessage ?? 'Failed to send password reset OTP email.',
      );
    }

    return { message: genericMessage };
  }

  async resetPasswordWithOtp(
    dto: ResetPasswordDto,
  ): Promise<PasswordResetResponse> {
    const normalizedEmail = dto.email.trim().toLowerCase();
    const user = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: { id: true, email: true, isActive: true },
    });

    if (!user || !user.isActive) {
      throw new BadRequestException('Invalid or expired OTP.');
    }

    const key = `${PASSWORD_RESET_KEY_PREFIX}${user.id}`;
    const setting = await this.prisma.systemSetting.findUnique({
      where: { key },
      select: { valueJson: true },
    });

    const record = setting?.valueJson as StoredPasswordResetOtp | undefined;
    if (
      !record ||
      record.usedAt ||
      !record.otpHash ||
      !record.expiresAt ||
      new Date(record.expiresAt).getTime() <= Date.now() ||
      (record.attempts ?? 0) >= PASSWORD_RESET_MAX_ATTEMPTS
    ) {
      throw new BadRequestException('Invalid or expired OTP.');
    }

    const expectedHash = this.hashPasswordResetOtp(user.id, dto.otp.trim());
    const matches =
      expectedHash.length === record.otpHash.length &&
      crypto.timingSafeEqual(
        Buffer.from(expectedHash, 'hex'),
        Buffer.from(record.otpHash, 'hex'),
      );

    if (!matches) {
      const nextState: StoredPasswordResetOtp = {
        ...record,
        attempts: (record.attempts ?? 0) + 1,
      };
      await this.prisma.systemSetting.update({
        where: { key },
        data: {
          valueJson: nextState as unknown as Prisma.InputJsonValue,
        },
      });
      throw new BadRequestException('Invalid or expired OTP.');
    }

    const newPasswordHash = await bcrypt.hash(dto.newPassword, 12);
    const now = new Date();
    const usedState: StoredPasswordResetOtp = {
      ...record,
      usedAt: now.toISOString(),
    };

    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: { passwordHash: newPasswordHash },
      });

      await tx.refreshToken.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: now },
      });

      await tx.systemSetting.update({
        where: { key },
        data: {
          valueJson: usedState as unknown as Prisma.InputJsonValue,
          updatedById: user.id,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: user.id,
          module: 'AUTH',
          action: 'PASSWORD_RESET_COMPLETED',
          description: `Password reset via email OTP for ${user.email}`,
        },
      });
    });

    return {
      message:
        'Password has been reset successfully. You can now log in with your new password.',
    };
  }

  async updateMyProfile(
    user: { id: string; email: string; roles: string[] },
    dto: UpdateMyProfileDto,
  ) {
    const updated = await this.prisma.user.update({
      where: { id: user.id },
      data: {
        name: dto.name,
        ...(dto.phone !== undefined ? { phone: dto.phone || null } : {}),
      },
      select: { id: true, name: true, email: true, phone: true },
    });

    await this.prisma.auditLog.create({
      data: {
        userId: user.id,
        module: 'AUTH',
        action: 'PROFILE_UPDATED',
        description: `User ${updated.email} updated their profile`,
      },
    });

    return {
      id: updated.id,
      name: updated.name,
      email: updated.email,
      phone: updated.phone,
      roles: user.roles,
    };
  }

  async changePassword(
    user: { id: string; email: string },
    dto: ChangePasswordDto,
  ): Promise<{ message: string }> {
    const record = await this.prisma.user.findUnique({
      where: { id: user.id },
      select: { id: true, email: true, passwordHash: true, isActive: true },
    });
    if (!record || !record.isActive) {
      throw new UnauthorizedException('User account is inactive');
    }

    const valid = await bcrypt.compare(dto.currentPassword, record.passwordHash);
    if (!valid) {
      throw new UnauthorizedException('Current password is incorrect');
    }
    if (dto.newPassword === dto.currentPassword) {
      throw new BadRequestException(
        'New password must be different from your current password',
      );
    }

    const newHash = await bcrypt.hash(dto.newPassword, 12);
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: record.id },
        data: { passwordHash: newHash },
      });
      await tx.auditLog.create({
        data: {
          userId: record.id,
          module: 'AUTH',
          action: 'PASSWORD_CHANGED',
          description: `User ${record.email} changed their password`,
        },
      });
    });

    return { message: 'Password updated successfully.' };
  }
}
