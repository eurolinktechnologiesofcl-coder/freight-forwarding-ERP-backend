import { UnauthorizedException } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import bcrypt from 'bcrypt';
import crypto from 'node:crypto';
import { AuthModule } from '../src/auth/auth.module.js';
import { AuthService } from '../src/auth/auth.service.js';
import { DatabaseModule } from '../src/database/database.module.js';
import { PrismaService } from '../src/database/prisma.service.js';

describe('AuthService Refresh Token PostgreSQL Integration', () => {
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  let authService: AuthService;
  let testUserId: string;
  const testEmail = `auth-refresh-e2e-${crypto.randomUUID()}@example.com`;
  const testPassword = 'E2eTestPassword123!';

  beforeAll(async () => {
    moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [
            () => ({
              JWT_ACCESS_SECRET: 'e2e-test-access-secret',
              JWT_ACCESS_EXPIRES_IN: '15m',
              JWT_REFRESH_SECRET: 'e2e-test-refresh-secret',
              JWT_REFRESH_EXPIRES_IN: '7d',
            }),
          ],
        }),
        DatabaseModule,
        AuthModule,
      ],
    }).compile();

    await moduleRef.init();
    prisma = moduleRef.get(PrismaService);
    authService = moduleRef.get(AuthService);

    const passwordHash = await bcrypt.hash(testPassword, 4);
    const user = await prisma.user.create({
      data: {
        name: 'E2E Refresh Tester',
        email: testEmail,
        passwordHash,
        isActive: true,
      },
    });
    testUserId = user.id;
  });

  afterAll(async () => {
    if (prisma && testUserId) {
      await prisma.user.deleteMany({ where: { id: testUserId } });
    }
    if (moduleRef) {
      await moduleRef.close();
    }
  });

  it('persists family-wide revocation in PostgreSQL when a previously rotated token is reused', async () => {
    const loginRes = await authService.login({
      email: testEmail,
      password: testPassword,
    });

    const rotatedRes = await authService.refresh({
      refreshToken: loginRes.refreshToken,
    });

    const tokensAfterRotation = await prisma.refreshToken.findMany({
      where: { userId: testUserId },
      orderBy: { createdAt: 'asc' },
    });
    const oldRow = tokensAfterRotation.find((t) => t.revokedAt !== null);
    const newRow = tokensAfterRotation.find((t) => t.revokedAt === null);
    expect(oldRow).toBeDefined();
    expect(newRow).toBeDefined();
    expect(newRow!.familyId).toBe(oldRow!.familyId);

    // Replay the old (already rotated) token.
    await expect(
      authService.refresh({ refreshToken: loginRes.refreshToken }),
    ).rejects.toThrow(UnauthorizedException);

    // Verify both old and replacement tokens in that family are now revoked in PostgreSQL.
    const familyTokens = await prisma.refreshToken.findMany({
      where: { familyId: oldRow!.familyId },
    });
    expect(familyTokens.length).toBeGreaterThanOrEqual(2);
    expect(familyTokens.every((t) => t.revokedAt !== null)).toBe(true);

    // Confirm the replacement token can no longer be used.
    await expect(
      authService.refresh({ refreshToken: rotatedRes.refreshToken }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('persists revocation in PostgreSQL when an expired refresh token is presented', async () => {
    const rawExpired = crypto.randomBytes(32).toString('base64url');
    const tokenHash = crypto
      .createHmac('sha256', 'e2e-test-refresh-secret')
      .update(rawExpired)
      .digest('hex');

    const created = await prisma.refreshToken.create({
      data: {
        userId: testUserId,
        tokenHash,
        familyId: crypto.randomUUID(),
        expiresAt: new Date(Date.now() - 60_000),
      },
    });

    await expect(
      authService.refresh({ refreshToken: rawExpired }),
    ).rejects.toThrow(UnauthorizedException);

    const updated = await prisma.refreshToken.findUnique({
      where: { id: created.id },
    });
    expect(updated?.revokedAt).not.toBeNull();
  });

  it('prevents concurrent double-rotation in PostgreSQL and revokes the token family', async () => {
    const loginRes = await authService.login({
      email: testEmail,
      password: testPassword,
    });

    const results = await Promise.allSettled([
      authService.refresh({ refreshToken: loginRes.refreshToken }),
      authService.refresh({ refreshToken: loginRes.refreshToken }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const winnerToken = (
      fulfilled[0] as PromiseFulfilledResult<{
        accessToken: string;
        refreshToken: string;
      }>
    ).value.refreshToken;

    const winnerHash = crypto
      .createHmac('sha256', 'e2e-test-refresh-secret')
      .update(winnerToken)
      .digest('hex');

    const winnerRecord = await prisma.refreshToken.findUnique({
      where: { tokenHash: winnerHash },
    });
    expect(winnerRecord).not.toBeNull();
    // Because the concurrent loser detected a failed atomic consumption,
    // strict replay protection revoked the family including the replacement token.
    expect(winnerRecord?.revokedAt).not.toBeNull();
  });

  it('logout revokes only the supplied session token and leaves other sessions active', async () => {
    const sessionA = await authService.login({
      email: testEmail,
      password: testPassword,
    });
    const sessionB = await authService.login({
      email: testEmail,
      password: testPassword,
    });

    const logoutRes = await authService.logout({
      refreshToken: sessionA.refreshToken,
    });
    expect(logoutRes).toEqual({ message: 'Logged out successfully' });

    await expect(
      authService.refresh({ refreshToken: sessionA.refreshToken }),
    ).rejects.toThrow(UnauthorizedException);

    // Session B remains active and can still refresh.
    const refreshedB = await authService.refresh({
      refreshToken: sessionB.refreshToken,
    });
    expect(refreshedB.accessToken).toBeTruthy();
    expect(refreshedB.refreshToken).toBeTruthy();
  });
});
