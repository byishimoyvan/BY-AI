import fs from 'fs/promises';
import path from 'path';
import { AgentKitError, ArtifactRecord, FileBackup } from './types';

/**
 * Section 11 — Artifact manager.
 *
 * Tracks every file created/modified/deleted/restored by a task and produces
 * the clean per-task summary the user sees. Purely bookkeeping: it never
 * touches the filesystem itself.
 */
export class ArtifactManager {
  private artifacts: ArtifactRecord[] = [];

  record(artifact: ArtifactRecord): void {
    this.artifacts.push(artifact);
  }

  recordAll(artifacts: ArtifactRecord[]): void {
    this.artifacts.push(...artifacts);
  }

  list(taskId?: string): ArtifactRecord[] {
    return taskId ? this.artifacts.filter((a) => a.taskId === taskId) : [...this.artifacts];
  }

  paths(taskId?: string): string[] {
    return this.list(taskId).map((a) => a.path);
  }

  summary(taskId?: string): string[] {
    return this.list(taskId).map((a) => {
      const name = path.basename(a.path);
      switch (a.change) {
        case 'created':
          return `created ${name}`;
        case 'modified':
          return `modified ${name}`;
        case 'deleted':
          return `deleted ${name}`;
        case 'restored':
          return `restored ${name}`;
      }
    });
  }

  get undoable(): boolean {
    return this.artifacts.some((a) => a.undoable);
  }
}

/**
 * Section 13 — Recovery engine.
 *
 * Real backups in memory (previous file content) plus real restore operations.
 * A restore re-writes the exact previous content; a creation is undone by
 * deleting the created file. Restores are idempotent per path within a task.
 */
export class RecoveryEngine {
  private backups = new Map<string, FileBackup>();
  private restored = new Set<string>();

  capture(backup: FileBackup): void {
    // Keep the FIRST (oldest) backup per path — undo always restores the
    // original pre-task state, not an intermediate one.
    if (!this.backups.has(backup.path)) {
      this.backups.set(backup.path, backup);
    }
  }

  get backupCount(): number {
    return this.backups.size;
  }

  paths(): string[] {
    return Array.from(this.backups.keys());
  }

  /**
   * Restore one path to its pre-task state.
   * Returns the applied change kind, or throws when there is no backup.
   */
  async restorePath(absPath: string): Promise<'restored' | 'deleted-created'> {
    const backup = this.backups.get(path.resolve(absPath));
    if (!backup) {
      throw new AgentKitError('RECOVERY_FAILED', `No backup recorded for ${absPath}`);
    }
    if (backup.previousContent === null) {
      // The task created this file — undo by deleting it.
      await fs.rm(path.resolve(absPath), { force: true });
      return 'deleted-created';
    }
    const tmp = `${backup.path}.byai-restore-tmp`;
    await fs.writeFile(tmp, backup.previousContent, 'utf-8');
    await fs.rename(tmp, backup.path);
    return 'restored';
  }

  /**
   * Undo the whole task: restore every modified file and delete every created
   * one. Returns per-path outcomes; a failed restore does not abort the rest.
   */
  async restoreAll(): Promise<Array<{ path: string; outcome: 'restored' | 'deleted-created' | 'failed'; error?: string }>> {
    const results: Array<{ path: string; outcome: 'restored' | 'deleted-created' | 'failed'; error?: string }> = [];
    for (const p of this.backups.keys()) {
      try {
        const outcome = await this.restorePath(p);
        results.push({ path: p, outcome });
      } catch (err) {
        results.push({ path: p, outcome: 'failed', error: err instanceof Error ? err.message : String(err) });
      }
    }
    return results;
  }
}
