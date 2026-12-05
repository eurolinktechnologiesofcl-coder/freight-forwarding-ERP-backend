import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('Journal Permissions Seed Definitions (Phase 3A.5-A)', () => {
  const seedPath = resolve(__dirname, '../../prisma/seed.ts');
  const seedSource = readFileSync(seedPath, 'utf8');

  function extractBlock(startMarker: string, endMarker: string): string {
    const startIdx = seedSource.indexOf(startMarker);
    if (startIdx === -1) {
      throw new Error(`Missing marker: ${startMarker}`);
    }
    const endIdx = seedSource.indexOf(endMarker, startIdx);
    if (endIdx === -1) {
      throw new Error(`Missing end marker: ${endMarker}`);
    }
    return seedSource.slice(startIdx, endIdx);
  }

  const permissionsBlock = extractBlock(
    'const PERMISSIONS: PermissionSeed[] =',
    'const ROLE_PERMISSION_MATRIX: Record<string, string[]> =',
  );
  const matrixBlock = extractBlock(
    'const ROLE_PERMISSION_MATRIX: Record<string, string[]> =',
    'async function seed(): Promise<void>',
  );

  it('defines journals.update, journals.submit, and journals.void in PERMISSIONS', () => {
    expect(permissionsBlock).toContain("name: 'journals.update'");
    expect(permissionsBlock).toContain("name: 'journals.submit'");
    expect(permissionsBlock).toContain("name: 'journals.void'");
  });

  it('preserves existing journal and approval permission definitions without adding journals.approve or journals.reject', () => {
    for (const permName of [
      'journals.create',
      'journals.read',
      'journals.post',
      'journals.reverse',
      'approvals.read',
      'approvals.approve',
      'approvals.reject',
    ]) {
      expect(permissionsBlock).toContain(`name: '${permName}'`);
    }

    expect(permissionsBlock).not.toContain("name: 'journals.approve'");
    expect(permissionsBlock).not.toContain("name: 'journals.reject'");
  });

  it('does not assign the new journal permissions in ROLE_PERMISSION_MATRIX or seed workflow policy defaults', () => {
    expect(matrixBlock).not.toContain('journals.update');
    expect(matrixBlock).not.toContain('journals.submit');
    expect(matrixBlock).not.toContain('journals.void');
    expect(seedSource).not.toContain('finance.journal_workflow_policy');
  });
});
