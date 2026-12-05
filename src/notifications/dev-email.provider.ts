import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EmailProvider, EmailSendResult, SendEmailInput } from './email-provider.interface.js';

@Injectable()
export class DevEmailProvider implements EmailProvider, OnModuleInit {
  readonly isSimulated = true;
  private readonly logger = new Logger(DevEmailProvider.name);

  constructor(private readonly configService: ConfigService) {}

  onModuleInit(): void {
    const nodeEnv = this.configService.get<string>('NODE_ENV')?.trim().toLowerCase();
    if (nodeEnv === 'production') {
      throw new Error(
        'DevEmailProvider cannot be used when NODE_ENV=production. Configure a real email provider.',
      );
    }
  }

  async sendEmail(input: SendEmailInput): Promise<EmailSendResult> {
    const nodeEnv = this.configService.get<string>('NODE_ENV')?.trim().toLowerCase();
    if (nodeEnv === 'production') {
      throw new Error('DevEmailProvider is disabled in production');
    }

    this.logger.log(
      JSON.stringify({
        event: 'DEV_EMAIL_DELIVERY_DISABLED',
        idempotencyKey: input.idempotencyKey,
        subject: input.subject,
        note: 'Simulated development provider; no SMTP server contacted.',
      }),
    );

    return {
      status: 'DISABLED',
      errorMessage: 'Development email provider does not transmit via SMTP',
    };
  }
}
