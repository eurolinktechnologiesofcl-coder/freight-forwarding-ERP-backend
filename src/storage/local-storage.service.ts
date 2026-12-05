import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath, unlink, writeFile } from 'node:fs/promises';
import * as path from 'node:path';
import type { Readable } from 'node:stream';
import type { PutObjectInput, StorageService, StoredObjectResult } from './storage.interface.js';

@Injectable()
export class LocalStorageService implements StorageService {
  readonly providerName = 'LOCAL';
  private readonly rootDir: string;

  constructor(private readonly configService: ConfigService) {
    const configuredRoot = this.configService.get<string>('DOCUMENT_STORAGE_ROOT');
    this.rootDir = path.resolve(
      configuredRoot && configuredRoot.trim().length > 0
        ? configuredRoot.trim()
        : path.join(process.cwd(), 'storage', 'documents'),
    );
  }

  async putObject(input: PutObjectInput): Promise<StoredObjectResult> {
    const safeNamespace = this.sanitizeNamespace(input.namespace);
    const now = new Date();
    const year = String(now.getUTCFullYear());
    const month = String(now.getUTCMonth() + 1).padStart(2, '0');
    const storageKey = `${safeNamespace}/${year}/${month}/${randomUUID()}.bin`;

    const targetPath = this.resolveSafePath(storageKey);
    await mkdir(path.dirname(targetPath), { recursive: true });
    await this.assertCanonicalWithinRoot(path.dirname(targetPath));

    const checksumSha256 = createHash('sha256').update(input.buffer).digest('hex');
    await writeFile(targetPath, input.buffer, { flag: 'wx' });

    return {
      storageProvider: this.providerName,
      storageKey,
      checksumSha256,
      fileSizeBytes: BigInt(input.buffer.length),
    };
  }

  async getObjectStream(storageKey: string): Promise<Readable> {
    const targetPath = this.resolveSafePath(storageKey);
    await this.assertNotSymlinkAndWithinRoot(targetPath);

    const noFollowFlag = constants.O_NOFOLLOW ?? 0;
    let handle;
    try {
      handle = await open(targetPath, constants.O_RDONLY | noFollowFlag);
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code === 'ENOENT') {
        throw new NotFoundException('Stored document file not found');
      }
      if (err.code === 'ELOOP') {
        throw new BadRequestException('Symbolic links are not permitted in document storage');
      }
      throw error;
    }

    return handle.createReadStream();
  }

  async deleteObject(storageKey: string): Promise<void> {
    const targetPath = this.resolveSafePath(storageKey);
    try {
      await this.assertNotSymlinkAndWithinRoot(targetPath);
    } catch (error) {
      if (error instanceof NotFoundException) {
        return;
      }
      throw error;
    }

    try {
      await unlink(targetPath);
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code !== 'ENOENT') {
        throw error;
      }
    }
  }

  private sanitizeNamespace(namespace: string): string {
    const cleaned = namespace.replace(/[^a-zA-Z0-9_-]/g, '');
    if (!cleaned) {
      throw new BadRequestException('Invalid storage namespace');
    }
    return cleaned;
  }

  private resolveSafePath(storageKey: string): string {
    if (!storageKey || storageKey.includes('\0') || path.isAbsolute(storageKey)) {
      throw new BadRequestException('Invalid storage key');
    }
    const normalized = storageKey.replace(/\\/g, '/');
    if (normalized.split('/').some((segment) => segment === '..' || segment === '.')) {
      throw new BadRequestException('Path traversal detected in storage key');
    }
    const resolved = path.resolve(this.rootDir, normalized);
    const rootWithSep = this.rootDir.endsWith(path.sep) ? this.rootDir : `${this.rootDir}${path.sep}`;
    if (!resolved.startsWith(rootWithSep)) {
      throw new BadRequestException('Resolved storage path escapes storage root');
    }
    return resolved;
  }

  private async assertNotSymlinkAndWithinRoot(targetPath: string): Promise<void> {
    let stats;
    try {
      stats = await lstat(targetPath);
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code === 'ENOENT') {
        throw new NotFoundException('Stored document file not found');
      }
      throw error;
    }

    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw new BadRequestException('Symbolic links and non-regular files are not permitted');
    }

    await this.assertCanonicalWithinRoot(targetPath);
  }

  private async assertCanonicalWithinRoot(candidatePath: string): Promise<void> {
    await mkdir(this.rootDir, { recursive: true });
    const [realRoot, realCandidate] = await Promise.all([
      realpath(this.rootDir),
      realpath(candidatePath),
    ]);
    const realRootWithSep = realRoot.endsWith(path.sep) ? realRoot : `${realRoot}${path.sep}`;
    if (realCandidate !== realRoot && !realCandidate.startsWith(realRootWithSep)) {
      throw new BadRequestException('Canonical storage path escapes storage root');
    }
  }
}
