export const EMAIL_PROVIDER = Symbol('EMAIL_PROVIDER');

export interface EmailAttachment {
  filename: string;
  contentType: string;
  content: Buffer;
}

export interface SendEmailInput {
  to: string;
  recipientName?: string | null;
  subject: string;
  body: string;
  html?: string;
  idempotencyKey: string;
  attachments?: EmailAttachment[];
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
