export const EMAIL_PROVIDER = Symbol('EMAIL_PROVIDER');

export interface SendEmailInput {
  to: string;
  recipientName?: string | null;
  subject: string;
  body: string;
  idempotencyKey: string;
}

export interface EmailSendResult {
  status: 'ACCEPTED_BY_SMTP' | 'FAILED' | 'DISABLED';
  providerMessageId?: string;
  smtpResponse?: string;
  errorMessage?: string;
}

export interface EmailProvider {
  readonly isSimulated?: boolean;
  sendEmail(input: SendEmailInput): Promise<EmailSendResult>;
}
