import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as net from 'net';
import * as tls from 'tls';
import type {
  EmailProvider,
  EmailSendResult,
  SendEmailInput,
} from './email-provider.interface.js';
import { buildBrandedHtmlEmail } from './branded-email.util.js';

@Injectable()
export class SmtpEmailProvider implements EmailProvider {
  readonly isSimulated = false;
  private readonly logger = new Logger(SmtpEmailProvider.name);
  private readonly host: string;
  private readonly port: number;
  private readonly user: string;
  private readonly pass: string;
  private readonly fromAddress: string;

  constructor(private readonly configService: ConfigService) {
    this.host = this.configService.get<string>('SMTP_HOST')?.trim() ?? '';
    this.port = Number(this.configService.get<string>('SMTP_PORT') ?? 587);
    this.user = this.configService.get<string>('SMTP_USER')?.trim() ?? '';
    this.pass = this.configService.get<string>('SMTP_PASS')?.trim() ?? '';
    this.fromAddress =
      this.configService.get<string>('SMTP_FROM')?.trim() || this.user;
  }

  private extractEmail(address: string): string {
    const match = address.match(/<([^>]+)>/);
    return (match ? match[1] : address).trim();
  }

  private encodeSubject(subject: string): string {
    const clean = subject.replace(/[\r\n]+/g, ' ').trim();
    if (/^[\x20-\x7E]*$/.test(clean)) {
      return clean;
    }
    return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
  }

  private readResponse(socket: net.Socket | tls.TLSSocket): Promise<string> {
    return new Promise((resolve, reject) => {
      let buffer = '';
      const onData = (chunk: Buffer) => {
        buffer += chunk.toString('utf8');
        const lines = buffer.split(/\r?\n/);
        // Complete SMTP response ends with a line matching /^\d{3} /
        for (let i = lines.length - 1; i >= 0; i--) {
          if (/^\d{3} /.test(lines[i])) {
            cleanup();
            resolve(buffer.trim());
            return;
          }
        }
      };
      const onError = (err: Error) => {
        cleanup();
        reject(err);
      };
      const onClose = () => {
        cleanup();
        reject(new Error('SMTP connection closed unexpectedly'));
      };
      const cleanup = () => {
        socket.off('data', onData);
        socket.off('error', onError);
        socket.off('close', onClose);
      };
      socket.on('data', onData);
      socket.on('error', onError);
      socket.on('close', onClose);
    });
  }

  private async sendCommand(
    socket: net.Socket | tls.TLSSocket,
    cmd: string,
    expectedPrefix: string,
  ): Promise<string> {
    const respPromise = this.readResponse(socket);
    socket.write(`${cmd}\r\n`);
    const resp = await respPromise;
    if (!resp.startsWith(expectedPrefix)) {
      throw new Error(`SMTP error after "${cmd.split(' ')[0]}": ${resp}`);
    }
    return resp;
  }

  private upgradeToTls(socket: net.Socket): Promise<tls.TLSSocket> {
    return new Promise((resolve, reject) => {
      const tlsSocket = tls.connect(
        { socket, servername: this.host },
        () => resolve(tlsSocket),
      );
      tlsSocket.once('error', reject);
    });
  }

  private connectPlain(): Promise<net.Socket> {
    return new Promise((resolve, reject) => {
      const sock = net.createConnection({ host: this.host, port: this.port });
      sock.setTimeout(15000, () => {
        sock.destroy(new Error('SMTP connection timed out'));
      });
      sock.once('error', reject);
      sock.once('connect', () => resolve(sock));
    });
  }

  private connectImplicitTls(): Promise<tls.TLSSocket> {
    return new Promise((resolve, reject) => {
      const sock = tls.connect({
        host: this.host,
        port: this.port,
        servername: this.host,
      });
      sock.setTimeout(15000, () => {
        sock.destroy(new Error('SMTP TLS connection timed out'));
      });
      sock.once('error', reject);
      sock.once('secureConnect', () => resolve(sock));
    });
  }

  async sendEmail(input: SendEmailInput): Promise<EmailSendResult> {
    let activeSocket: net.Socket | tls.TLSSocket | undefined;
    try {
      const envelopeFrom = this.extractEmail(this.fromAddress || this.user);
      const envelopeTo = this.extractEmail(input.to);
      const senderDomain = envelopeFrom.split('@')[1] || 'gmail.com';
      const ehloDomain = senderDomain;
      const messageId = `<${input.idempotencyKey.replace(/[^a-zA-Z0-9._-]/g, '')}.${Date.now()}@${senderDomain}>`;

      if (this.port === 465) {
        const tlsSock = await this.connectImplicitTls();
        activeSocket = tlsSock;
        const greeting = await this.readResponse(tlsSock);
        if (!greeting.startsWith('220')) {
          throw new Error(`Unexpected SMTP greeting: ${greeting}`);
        }
        await this.sendCommand(tlsSock, `EHLO ${ehloDomain}`, '250');
      } else {
        const plainSock = await this.connectPlain();
        activeSocket = plainSock;
        const greeting = await this.readResponse(plainSock);
        if (!greeting.startsWith('220')) {
          throw new Error(`Unexpected SMTP greeting: ${greeting}`);
        }
        await this.sendCommand(plainSock, `EHLO ${ehloDomain}`, '250');
        await this.sendCommand(plainSock, 'STARTTLS', '220');
        const tlsSock = await this.upgradeToTls(plainSock);
        activeSocket = tlsSock;
        await this.sendCommand(tlsSock, `EHLO ${ehloDomain}`, '250');
      }

      if (this.user && this.pass) {
        await this.sendCommand(activeSocket, 'AUTH LOGIN', '334');
        await this.sendCommand(
          activeSocket,
          Buffer.from(this.user, 'utf8').toString('base64'),
          '334',
        );
        await this.sendCommand(
          activeSocket,
          Buffer.from(this.pass, 'utf8').toString('base64'),
          '235',
        );
      }

      await this.sendCommand(
        activeSocket,
        `MAIL FROM:<${envelopeFrom}>`,
        '250',
      );
      await this.sendCommand(activeSocket, `RCPT TO:<${envelopeTo}>`, '250');
      await this.sendCommand(activeSocket, 'DATA', '354');

      const toHeader = input.recipientName
        ? `"${input.recipientName.replace(/"/g, '')}" <${envelopeTo}>`
        : envelopeTo;

      const rawLines: string[] = [
        `Date: ${new Date().toUTCString()}`,
        `From: ${this.fromAddress}`,
        `To: ${toHeader}`,
        `Subject: ${this.encodeSubject(input.subject)}`,
        `Message-ID: ${messageId}`,
        `X-Idempotency-Key: ${input.idempotencyKey}`,
        `MIME-Version: 1.0`,
      ];

      const htmlBody = input.html ?? buildBrandedHtmlEmail(input.subject, input.body);
      const altBoundary = `----=_ApexAlt_${Date.now().toString(16)}`;

      if (input.attachments && input.attachments.length > 0) {
        const boundary = `----=_ApexERP_${Date.now().toString(16)}`;
        rawLines.push(
          `Content-Type: multipart/mixed; boundary="${boundary}"`,
          '',
          `--${boundary}`,
          `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
          '',
          `--${altBoundary}`,
          `Content-Type: text/plain; charset=UTF-8`,
          `Content-Transfer-Encoding: 8bit`,
          '',
          ...input.body.split(/\r?\n/),
          `--${altBoundary}`,
          `Content-Type: text/html; charset=UTF-8`,
          `Content-Transfer-Encoding: 8bit`,
          '',
          htmlBody,
          `--${altBoundary}--`,
        );

        for (const att of input.attachments) {
          const safeFilename = att.filename.replace(/["\r\n]/g, '_');
          const b64 = att.content.toString('base64');
          const wrappedB64 = b64.match(/.{1,76}/g) ?? [];
          rawLines.push(
            `--${boundary}`,
            `Content-Type: ${att.contentType}; name="${safeFilename}"`,
            `Content-Disposition: attachment; filename="${safeFilename}"`,
            `Content-Transfer-Encoding: base64`,
            '',
            ...wrappedB64,
          );
        }
        rawLines.push(`--${boundary}--`);
      } else {
        rawLines.push(
          `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
          '',
          `--${altBoundary}`,
          `Content-Type: text/plain; charset=UTF-8`,
          `Content-Transfer-Encoding: 8bit`,
          '',
          ...input.body.split(/\r?\n/),
          `--${altBoundary}`,
          `Content-Type: text/html; charset=UTF-8`,
          `Content-Transfer-Encoding: 8bit`,
          '',
          htmlBody,
          `--${altBoundary}--`,
        );
      }

      // Dot-stuff lines beginning with '.' per RFC 5321
      const stuffed = rawLines
        .map((line) => (line.startsWith('.') ? `.${line}` : line))
        .join('\r\n');

      const dataRespPromise = this.readResponse(activeSocket);
      activeSocket.write(`${stuffed}\r\n.\r\n`);
      const dataResp = await dataRespPromise;
      if (!dataResp.startsWith('250')) {
        throw new Error(`SMTP DATA rejected: ${dataResp}`);
      }

      try {
        await this.sendCommand(activeSocket, 'QUIT', '221');
      } catch {
        // Ignore quit close errors after 250 OK
      }
      activeSocket.destroy();

      this.logger.log(
        `Email sent to ${envelopeTo} (messageId=${messageId}, key=${input.idempotencyKey})`,
      );

      return {
        status: 'ACCEPTED_BY_SMTP',
        providerMessageId: messageId,
        smtpResponse: dataResp,
      };
    } catch (err) {
      activeSocket?.destroy();
      const message =
        err instanceof Error ? err.message : 'Unknown SMTP transport error';
      this.logger.error(`SMTP send failed for ${input.to}: ${message}`);
      return {
        status: 'FAILED',
        errorMessage: message,
      };
    }
  }
}
