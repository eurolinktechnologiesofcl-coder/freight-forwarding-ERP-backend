import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import bcrypt from 'bcrypt';
import crypto from 'node:crypto';
import { vi } from 'vitest';
import { PrismaService } from '../database/prisma.service.js';
import { EMAIL_PROVIDER } from '../notifications/email-provider.interface.js';
import { AuthService } from './auth.service.js';

const TEST_ACCESS_SECRET = 'unit-test-access-secret';
const TEST_REFRESH_SECRET = 'unit-test-refresh-secret';

function expectedHash(rawToken: string): string {
  return crypto
    .createHmac('sha256', TEST_REFRESH_SECRET)
    .update(rawToken)
    .digest('hex');
}

describe('AuthService', () => {
  let authService: AuthService;
  let txMock: {
    user: {
      update: ReturnType<typeof vi.fn>;
    };
    refreshToken: {
      findUnique: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
      create: ReturnType<typeof vi.fn>;
    };
    systemSetting: {
      update: ReturnType<typeof vi.fn>;
    };
    auditLog: {
      create: ReturnType<typeof vi.fn>;
    };
  };
  let prismaService: {
    user: {
      findUnique: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    refreshToken: {
      create: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
    };
    systemSetting: {
      findUnique: ReturnType<typeof vi.fn>;
      upsert: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
    };
    $transaction: ReturnType<typeof vi.fn>;
  };
  let emailProvider: {
    sendEmail: ReturnType<typeof vi.fn>;
  };
  let jwtService: {
    signAsync: ReturnType<typeof vi.fn>;
  };
  let configService: {
    get: ReturnType<typeof vi.fn>;
  };

  beforeEach(async () => {
    txMock = {
      user: {
        update: vi.fn(),
      },
      refreshToken: {
        findUnique: vi.fn(),
        updateMany: vi.fn(),
        create: vi.fn(),
      },
      systemSetting: {
        update: vi.fn(),
      },
      auditLog: {
        create: vi.fn(),
      },
    };

    prismaService = {
      user: {
        findUnique: vi.fn(),
        update: vi.fn(),
      },
      refreshToken: {
        create: vi.fn(),
        updateMany: vi.fn(),
      },
      systemSetting: {
        findUnique: vi.fn(),
        upsert: vi.fn(),
        update: vi.fn(),
      },
      $transaction: vi.fn(
        async (callback: (tx: typeof txMock) => Promise<unknown>) =>
          callback(txMock),
      ),
    };

    emailProvider = {
      sendEmail: vi.fn().mockResolvedValue({ status: 'ACCEPTED_BY_SMTP' }),
    };

    jwtService = {
      signAsync: vi.fn().mockResolvedValue('signed.jwt.token'),
    };

    configService = {
      get: vi.fn((key: string) => {
        if (key === 'JWT_ACCESS_SECRET') return TEST_ACCESS_SECRET;
        if (key === 'JWT_REFRESH_SECRET') return TEST_REFRESH_SECRET;
        if (key === 'JWT_REFRESH_EXPIRES_IN') return '7d';
        return undefined;
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: PrismaService, useValue: prismaService },
        { provide: JwtService, useValue: jwtService },
        { provide: ConfigService, useValue: configService },
        { provide: EMAIL_PROVIDER, useValue: emailProvider },
      ],
    }).compile();

    authService = module.get<AuthService>(AuthService);
  });

  it('throws if JWT_REFRESH_SECRET is missing', () => {
    const incompleteConfig = {
      get: vi.fn((key: string) =>
        key === 'JWT_ACCESS_SECRET' ? TEST_ACCESS_SECRET : undefined,
      ),
    };

    expect(
      () =>
        new AuthService(
          prismaService as unknown as PrismaService,
          jwtService as unknown as JwtService,
          incompleteConfig as unknown as ConfigService,
        ),
    ).toThrow('JWT_REFRESH_SECRET environment variable is required.');
  });

  it('logs in an active user, stores hashed refresh token with familyId, and returns both tokens', async () => {
    const passwordHash = await bcrypt.hash('TestPass123!', 4);

    prismaService.user.findUnique.mockResolvedValue({
      id: 'user-uuid-1',
      name: 'Alice Forwarder',
      email: 'alice@example.com',
      passwordHash,
      isActive: true,
      userRoles: [
        { role: { name: 'Operations Executive' } },
        { role: { name: 'Approver / Manager' } },
      ],
    });
    prismaService.refreshToken.create.mockResolvedValue({ id: 'rt-1' });

    const result = await authService.login({
      email: 'alice@example.com',
      password: 'TestPass123!',
    });

    expect(jwtService.signAsync).toHaveBeenCalledWith({
      sub: 'user-uuid-1',
      email: 'alice@example.com',
      roles: ['Operations Executive', 'Approver / Manager'],
    });

    expect(typeof result.refreshToken).toBe('string');
    expect(result.refreshToken.length).toBeGreaterThan(32);

    const createCall = prismaService.refreshToken.create.mock.calls[0][0];
    expect(createCall.data.userId).toBe('user-uuid-1');
    expect(createCall.data.tokenHash).toBe(expectedHash(result.refreshToken));
    expect(createCall.data.tokenHash).not.toBe(result.refreshToken);
    expect(createCall.data.familyId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(createCall.data.expiresAt).toBeInstanceOf(Date);

    expect(result).toEqual({
      accessToken: 'signed.jwt.token',
      refreshToken: result.refreshToken,
      user: {
        id: 'user-uuid-1',
        name: 'Alice Forwarder',
        email: 'alice@example.com',
        roles: ['Operations Executive', 'Approver / Manager'],
      },
    });
    expect(
      (result.user as Record<string, unknown>).passwordHash,
    ).toBeUndefined();
  });

  it('throws UnauthorizedException when user does not exist', async () => {
    prismaService.user.findUnique.mockResolvedValue(null);

    await expect(
      authService.login({
        email: 'missing@example.com',
        password: 'TestPass123!',
      }),
    ).rejects.toThrow(new UnauthorizedException('Invalid email or password'));
  });

  it('throws UnauthorizedException when password is incorrect', async () => {
    const passwordHash = await bcrypt.hash('TestPass123!', 4);

    prismaService.user.findUnique.mockResolvedValue({
      id: 'user-uuid-1',
      name: 'Alice Forwarder',
      email: 'alice@example.com',
      passwordHash,
      isActive: true,
      userRoles: [],
    });

    await expect(
      authService.login({
        email: 'alice@example.com',
        password: 'WrongPassword!',
      }),
    ).rejects.toThrow(new UnauthorizedException('Invalid email or password'));
  });

  it('throws UnauthorizedException when user account is inactive on login', async () => {
    const passwordHash = await bcrypt.hash('TestPass123!', 4);

    prismaService.user.findUnique.mockResolvedValue({
      id: 'user-uuid-2',
      name: 'Inactive User',
      email: 'inactive@example.com',
      passwordHash,
      isActive: false,
      userRoles: [{ role: { name: 'Sales / Customer Service' } }],
    });

    await expect(
      authService.login({
        email: 'inactive@example.com',
        password: 'TestPass123!',
      }),
    ).rejects.toThrow(new UnauthorizedException('Account is inactive'));
    expect(jwtService.signAsync).not.toHaveBeenCalled();
  });

  describe('refresh', () => {
    it('rotates a valid refresh token, preserves familyId, and returns new tokens', async () => {
      const oldRawToken = 'valid-raw-refresh-token';
      const familyId = '11111111-1111-4111-8111-111111111111';

      txMock.refreshToken.findUnique.mockResolvedValue({
        id: 'rt-old',
        userId: 'user-uuid-1',
        tokenHash: expectedHash(oldRawToken),
        familyId,
        expiresAt: new Date(Date.now() + 60_000),
        revokedAt: null,
        user: {
          id: 'user-uuid-1',
          email: 'alice@example.com',
          isActive: true,
          userRoles: [{ role: { name: 'Finance Controller' } }],
        },
      });
      txMock.refreshToken.updateMany.mockResolvedValue({ count: 1 });
      txMock.refreshToken.create.mockResolvedValue({ id: 'rt-new' });

      const result = await authService.refresh({ refreshToken: oldRawToken });

      expect(txMock.refreshToken.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { tokenHash: expectedHash(oldRawToken) },
        }),
      );
      expect(txMock.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { id: 'rt-old', revokedAt: null },
        data: {
          revokedAt: expect.any(Date),
          lastUsedAt: expect.any(Date),
        },
      });
      expect(txMock.refreshToken.create).toHaveBeenCalledWith({
        data: {
          userId: 'user-uuid-1',
          tokenHash: expectedHash(result.refreshToken),
          familyId,
          expiresAt: expect.any(Date),
        },
      });
      expect(result.refreshToken).not.toBe(oldRawToken);
      expect(result.accessToken).toBe('signed.jwt.token');
      expect(jwtService.signAsync).toHaveBeenCalledWith({
        sub: 'user-uuid-1',
        email: 'alice@example.com',
        roles: ['Finance Controller'],
      });
    });

    it('rejects an invalid/nonexistent refresh token', async () => {
      txMock.refreshToken.findUnique.mockResolvedValue(null);

      await expect(
        authService.refresh({ refreshToken: 'nonexistent-token' }),
      ).rejects.toThrow(new UnauthorizedException('Invalid refresh token'));
    });

    it('rejects an expired refresh token and marks it revoked', async () => {
      const expiredRaw = 'expired-raw-token';
      txMock.refreshToken.findUnique.mockResolvedValue({
        id: 'rt-expired',
        userId: 'user-uuid-1',
        tokenHash: expectedHash(expiredRaw),
        familyId: '22222222-2222-4222-8222-222222222222',
        expiresAt: new Date(Date.now() - 10_000),
        revokedAt: null,
        user: {
          id: 'user-uuid-1',
          email: 'alice@example.com',
          isActive: true,
          userRoles: [],
        },
      });
      prismaService.refreshToken.updateMany.mockResolvedValue({ count: 1 });

      await expect(
        authService.refresh({ refreshToken: expiredRaw }),
      ).rejects.toThrow(new UnauthorizedException('Invalid refresh token'));

      expect(prismaService.refreshToken.updateMany).toHaveBeenCalledWith({
        where: {
          id: 'rt-expired',
          revokedAt: null,
        },
        data: {
          revokedAt: expect.any(Date),
          lastUsedAt: expect.any(Date),
        },
      });
      expect(txMock.refreshToken.create).not.toHaveBeenCalled();
    });

    it('detects reuse of a previously revoked token and revokes the entire token family', async () => {
      const reusedRaw = 'already-rotated-token';
      const familyId = '33333333-3333-4333-8333-333333333333';

      txMock.refreshToken.findUnique.mockResolvedValue({
        id: 'rt-revoked',
        userId: 'user-uuid-1',
        tokenHash: expectedHash(reusedRaw),
        familyId,
        expiresAt: new Date(Date.now() + 60_000),
        revokedAt: new Date(Date.now() - 5_000),
        user: {
          id: 'user-uuid-1',
          email: 'alice@example.com',
          isActive: true,
          userRoles: [],
        },
      });
      prismaService.refreshToken.updateMany.mockResolvedValue({ count: 1 });

      await expect(
        authService.refresh({ refreshToken: reusedRaw }),
      ).rejects.toThrow(new UnauthorizedException('Invalid refresh token'));

      expect(prismaService.refreshToken.updateMany).toHaveBeenCalledWith({
        where: {
          familyId,
          revokedAt: null,
        },
        data: { revokedAt: expect.any(Date) },
      });
      expect(txMock.refreshToken.create).not.toHaveBeenCalled();
    });

    it('rejects refresh when user account is inactive', async () => {
      const rawToken = 'valid-token-inactive-user';
      txMock.refreshToken.findUnique.mockResolvedValue({
        id: 'rt-inactive',
        userId: 'user-uuid-2',
        tokenHash: expectedHash(rawToken),
        familyId: '44444444-4444-4444-8444-444444444444',
        expiresAt: new Date(Date.now() + 60_000),
        revokedAt: null,
        user: {
          id: 'user-uuid-2',
          email: 'inactive@example.com',
          isActive: false,
          userRoles: [],
        },
      });

      await expect(
        authService.refresh({ refreshToken: rawToken }),
      ).rejects.toThrow(new UnauthorizedException('Account is inactive'));
      expect(txMock.refreshToken.create).not.toHaveBeenCalled();
    });

    it('prevents concurrent double-rotation and revokes the family if conditional update loses the race', async () => {
      const rawToken = 'concurrent-race-token';
      const familyId = '55555555-5555-4555-8555-555555555555';

      txMock.refreshToken.findUnique.mockResolvedValue({
        id: 'rt-race',
        userId: 'user-uuid-1',
        tokenHash: expectedHash(rawToken),
        familyId,
        expiresAt: new Date(Date.now() + 60_000),
        revokedAt: null,
        user: {
          id: 'user-uuid-1',
          email: 'alice@example.com',
          isActive: true,
          userRoles: [],
        },
      });
      // Conditional revoke inside tx returns count 0 because another tx won.
      txMock.refreshToken.updateMany.mockResolvedValueOnce({ count: 0 });
      prismaService.refreshToken.updateMany.mockResolvedValueOnce({ count: 1 });

      await expect(
        authService.refresh({ refreshToken: rawToken }),
      ).rejects.toThrow(new UnauthorizedException('Invalid refresh token'));

      expect(prismaService.refreshToken.updateMany).toHaveBeenCalledWith({
        where: { familyId, revokedAt: null },
        data: { revokedAt: expect.any(Date) },
      });
      expect(txMock.refreshToken.create).not.toHaveBeenCalled();
    });
  });

  describe('logout', () => {
    it('revokes the hashed refresh token and returns a safe confirmation', async () => {
      const rawToken = 'active-refresh-token';
      prismaService.refreshToken.updateMany.mockResolvedValue({ count: 1 });

      const result = await authService.logout({ refreshToken: rawToken });

      expect(prismaService.refreshToken.updateMany).toHaveBeenCalledWith({
        where: {
          tokenHash: expectedHash(rawToken),
          revokedAt: null,
        },
        data: {
          revokedAt: expect.any(Date),
        },
      });
      expect(result).toEqual({ message: 'Logged out successfully' });
    });

    it('returns the same safe confirmation even if the token does not exist', async () => {
      prismaService.refreshToken.updateMany.mockResolvedValue({ count: 0 });

      const result = await authService.logout({
        refreshToken: 'unknown-token',
      });

      expect(result).toEqual({ message: 'Logged out successfully' });
    });
  });

  describe('forgotPassword & resetPasswordWithOtp', () => {
    it('sends a 6-digit OTP email and stores hashed OTP for an active user', async () => {
      prismaService.user.findUnique.mockResolvedValue({
        id: 'user-1',
        name: 'Admin User',
        email: 'admin@apex.com',
        isActive: true,
      });
      prismaService.systemSetting.upsert.mockResolvedValue({});

      const result = await authService.requestPasswordReset({
        email: 'admin@apex.com',
      });

      expect(result.message).toContain('6-digit OTP');
      expect(prismaService.systemSetting.upsert).toHaveBeenCalledTimes(1);
      expect(emailProvider.sendEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'admin@apex.com',
          subject: expect.stringContaining('OTP'),
          body: expect.stringMatching(/\b\d{6}\b/),
        }),
      );
    });

    it('returns generic message without sending email when user does not exist', async () => {
      prismaService.user.findUnique.mockResolvedValue(null);

      const result = await authService.requestPasswordReset({
        email: 'missing@apex.com',
      });

      expect(result.message).toContain('6-digit OTP');
      expect(emailProvider.sendEmail).not.toHaveBeenCalled();
    });

    it('resets password when OTP matches, revokes refresh tokens, and marks OTP used', async () => {
      const otp = '123456';
      const otpHash = crypto
        .createHmac('sha256', TEST_REFRESH_SECRET)
        .update(`user-1:${otp}`)
        .digest('hex');

      prismaService.user.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'admin@apex.com',
        isActive: true,
      });
      prismaService.systemSetting.findUnique.mockResolvedValue({
        valueJson: {
          otpHash,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          attempts: 0,
          usedAt: null,
        },
      });

      const result = await authService.resetPasswordWithOtp({
        email: 'admin@apex.com',
        otp,
        newPassword: 'NewStrongPassword123',
      });

      expect(result.message).toContain('reset successfully');
      expect(txMock.user.update).toHaveBeenCalledWith({
        where: { id: 'user-1' },
        data: { passwordHash: expect.any(String) },
      });
      expect(txMock.refreshToken.updateMany).toHaveBeenCalledTimes(1);
      expect(txMock.systemSetting.update).toHaveBeenCalledTimes(1);
      expect(txMock.auditLog.create).toHaveBeenCalledTimes(1);
    });

    it('rejects invalid OTP and increments attempt counter', async () => {
      const otpHash = crypto
        .createHmac('sha256', TEST_REFRESH_SECRET)
        .update('user-1:654321')
        .digest('hex');

      prismaService.user.findUnique.mockResolvedValue({
        id: 'user-1',
        email: 'admin@apex.com',
        isActive: true,
      });
      prismaService.systemSetting.findUnique.mockResolvedValue({
        valueJson: {
          otpHash,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          attempts: 0,
          usedAt: null,
        },
      });

      await expect(
        authService.resetPasswordWithOtp({
          email: 'admin@apex.com',
          otp: '000000',
          newPassword: 'NewStrongPassword123',
        }),
      ).rejects.toThrow(BadRequestException);

      expect(prismaService.systemSetting.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            valueJson: expect.objectContaining({ attempts: 1 }),
          },
        }),
      );
    });
  });
});
