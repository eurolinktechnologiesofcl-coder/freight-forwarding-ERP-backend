import type { Readable } from 'node:stream';

export const STORAGE_SERVICE = Symbol('STORAGE_SERVICE');

export interface PutObjectInput {
  namespace: string;
  buffer: Buffer;
}

export interface StoredObjectResult {
  storageProvider: string;
  storageKey: string;
  checksumSha256: string;
  fileSizeBytes: bigint;
}

export interface StorageService {
  putObject(input: PutObjectInput): Promise<StoredObjectResult>;
  getObjectStream(storageKey: string): Promise<Readable>;
  deleteObject(storageKey: string): Promise<void>;
}
