import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { vi } from 'vitest';
import type { PrismaService } from '../../database/prisma.service.js';
import { JwtStrategy } from './jwt.strategy.js';

describe('JwtStrategy', () => {
  let prismaService: {
    user: {
      findUnique: ReturnType<typeof vi.fn>;
    };
  };
  let configService: {
    get: ReturnType<typeof vi.fn>;
  };

  beforeEach(() => {
    prismaService = {
      user: {
        findUnique: vi.fn(),
      },
    };
    configService = {
      get: vi.fn().mockReturnValue('test-jwt-secret-key'),
    };
  });

  it('throws if JWT_ACCESS_SECRET is missing', () => {
    configService.get.mockReturnValue(undefined);

    expect(
      () =>
        new JwtStrategy(
          configService as unknown as ConfigService,
          prismaService as unknown as PrismaService,
        ),
    ).toThrow('JWT_ACCESS_SECRET environment variable is required.');
  });

  it('validates active user and returns fresh roles from database', async () => {
    prismaService.user.findUnique.mockResolvedValue({
      id: 'user-uuid-1',
      name: 'Alice Forwarder',
      email: 'alice@example.com',
      isActive: true,
      userRoles: [
        { role: { name: 'Operations Executive' } },
        { role: { name: 'Finance Controller' } },
      ],
    });

    const strategy = new JwtStrategy(
      configService as unknown as ConfigService,
      prismaService as unknown as PrismaService,
    );

    const result = await strategy.validate({
      sub: 'user-uuid-1',
      email: 'alice@example.com',
      roles: ['Old Role'],
    });

    expect(result).toEqual({
      id: 'user-uuid-1',
      name: 'Alice Forwarder',
      email: 'alice@example.com',
      roles: ['Operations Executive', 'Finance Controller'],
    });
  });

  it('throws UnauthorizedException when payload sub is missing', async () => {
    const strategy = new JwtStrategy(
      configService as unknown as ConfigService,
      prismaService as unknown as PrismaService,
    );

    await expect(
      strategy.validate({ sub: '', email: 'a@b.com', roles: [] }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('throws UnauthorizedException when user does not exist', async () => {
    prismaService.user.findUnique.mockResolvedValue(null);

    const strategy = new JwtStrategy(
      configService as unknown as ConfigService,
      prismaService as unknown as PrismaService,
    );

    await expect(
      strategy.validate({
        sub: 'missing-user',
        email: 'missing@example.com',
        roles: [],
      }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('throws UnauthorizedException when user is inactive', async () => {
    prismaService.user.findUnique.mockResolvedValue({
      id: 'user-uuid-2',
      name: 'Inactive User',
      email: 'inactive@example.com',
      isActive: false,
      userRoles: [],
    });

    const strategy = new JwtStrategy(
      configService as unknown as ConfigService,
      prismaService as unknown as PrismaService,
    );

    await expect(
      strategy.validate({
        sub: 'user-uuid-2',
        email: 'inactive@example.com',
        roles: [],
      }),
    ).rejects.toThrow(
      new UnauthorizedException('This account is deactivated by the admin'),
    );
  });
});
