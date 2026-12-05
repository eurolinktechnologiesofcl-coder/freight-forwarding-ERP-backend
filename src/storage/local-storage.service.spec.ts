import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { LocalStorageService } from './local-storage.service.js';

describe('LocalStorageService', () => {
  let tempRoot: string;
  let externalDir: string;
  let service: LocalStorageService;

  beforeEach(async () => {
    tempRoot = await mkdtemp(path.join(os.tmpdir(), 'ff-erp-storage-'));
    externalDir = await mkdtemp(path.join(os.tmpdir(), 'ff-erp-external-'));
    const configService = {
      get: (key: string) => (key === 'DOCUMENT_STORAGE_ROOT' ? tempRoot : undefined),
    } as unknown as ConfigService;
    service = new LocalStorageService(configService);
  });

  afterEach(async () => {
    await rm(tempRoot, { recursive: true, force: true });
    await rm(externalDir, { recursive: true, force: true });
  });

  it('stores object with generated key and SHA-256 checksum, streams it back, and deletes cleanly', async () => {
    const content = Buffer.from('%PDF-1.4 test content');
    const expectedHash = createHash('sha256').update(content).digest('hex');

    const stored = await service.putObject({
      namespace: 'jobs-123',
      buffer: content,
    });

    expect(stored.storageProvider).toBe('LOCAL');
    expect(stored.storageKey).toMatch(/^jobs-123\/\d{4}\/\d{2}\/[0-9a-f-]+\.bin$/);
    expect(stored.checksumSha256).toBe(expectedHash);
    expect(stored.fileSizeBytes).toBe(BigInt(content.length));

    const stream = await service.getObjectStream(stored.storageKey);
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    expect(Buffer.concat(chunks).equals(content)).toBe(true);

    await service.deleteObject(stored.storageKey);
    await expect(service.getObjectStream(stored.storageKey)).rejects.toThrow(NotFoundException);
  });

  it('blocks path traversal and invalid storage keys', async () => {
    await expect(service.getObjectStream('../secret.txt')).rejects.toThrow(BadRequestException);
    await expect(service.getObjectStream('a/../../secret.txt')).rejects.toThrow(BadRequestException);
    await expect(service.getObjectStream('/etc/passwd')).rejects.toThrow(BadRequestException);
    await expect(service.deleteObject('foo\0bar')).rejects.toThrow(BadRequestException);
  });

  it('rejects symbolic links inside the storage root', async () => {
    const outsideFile = path.join(externalDir, 'secret.txt');
    await writeFile(outsideFile, 'top-secret');
    const linkPath = path.join(tempRoot, 'link.bin');

    let symlinkCreated = false;
    try {
      await symlink(outsideFile, linkPath);
      symlinkCreated = true;
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code !== 'EPERM') {
        throw error;
      }
    }

    if (symlinkCreated) {
      await expect(service.getObjectStream('link.bin')).rejects.toThrow(BadRequestException);
      await expect(service.deleteObject('link.bin')).rejects.toThrow(BadRequestException);
    } else {
      // Windows without Developer Mode blocks file symlink creation with EPERM;
      // directory junction still exercises realpath canonical-root escape protection.
      await symlink(externalDir, path.join(tempRoot, 'dirlink'), 'junction');
      await expect(service.getObjectStream('dirlink/secret.txt')).rejects.toThrow(
        BadRequestException,
      );
      await expect(service.deleteObject('dirlink/secret.txt')).rejects.toThrow(
        BadRequestException,
      );
    }
  });
});
