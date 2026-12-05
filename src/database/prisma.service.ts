import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaClient } from '@prisma/client';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);

  async onModuleInit(): Promise<void> {
    try {
      await this.$connect();
      await this.$queryRaw`SELECT 1`;
      this.logger.log('Successfully connected to PostgreSQL database.');
    } catch (error) {
      const sanitizedMessage = this.sanitizeErrorMessage(error);
      this.logger.error(
        `Failed to connect to PostgreSQL database: ${sanitizedMessage}`,
      );
      throw new Error(`PostgreSQL connection failed: ${sanitizedMessage}`);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  private sanitizeErrorMessage(error: unknown): string {
    const raw =
      error instanceof Error ? error.message : 'Unknown database error';
    return raw.replace(/(postgres(?:ql)?:\/\/[^:]+:)([^@]+)(@)/gi, '$1***$3');
  }
}
