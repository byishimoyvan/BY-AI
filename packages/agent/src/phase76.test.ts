import { describe, expect, it } from 'vitest';
import { routeUserMessage, intentAllowsTool } from './intent-router';
import { GitSafetyGuard } from '@by-ai-lab/security';
import { mkdtempSync, rmSync } from 'fs';
import os from 'os';
import path from 'path';

/**
 * Phase 76 — the git-on-study incident regression suite.
 *
 * Spec sections 1, 13, 32: knowledge/study/chat requests must NEVER reach git
 * tools; explicit git requests route to GIT and get git tools; the guard
 * refuses mutating git ops outside real repositories.
 */

describe('Phase 76 routing: knowledge/study never triggers git (spec 1, 32)', () => {
  const NON_GIT = [
    'study cybersecurity',
    'Study this PDF',
    'study machine learning',
    'learn about networking',
    'explain cybersecurity',
    'what is photosynthesis?',
    'read this document',
    'teach yourself about networking',
    'remember this: my wifi password is in the drawer',
    'hello',
    'what is the time?',
    'solve x² - 9x + 8 = 0',
  ];

  for (const text of NON_GIT) {
    it(`\"${text}\" never gets git tools`, () => {
      const decision = routeUserMessage(text);
      expect(intentAllowsTool(decision.intent, 'git.commit')).toBe(false);
      expect(intentAllowsTool(decision.intent, 'git.status')).toBe(false);
      expect(intentAllowsTool(decision.intent, 'git.diff')).toBe(false);
      expect(intentAllowsTool(decision.intent, 'git.log')).toBe(false);
    });
  }

  it('study requests route to KNOWLEDGE_STUDY (read-only allowlist)', () => {
    const d = routeUserMessage('Study cybersecurity');
    expect(d.intent).toBe('KNOWLEDGE_STUDY');
    // Knowledge tools ARE allowed; project mutations are not.
    expect(intentAllowsTool(d.intent, 'knowledge.search')).toBe(true);
    expect(intentAllowsTool(d.intent, 'filesystem.read')).toBe(true);
    expect(intentAllowsTool(d.intent, 'filesystem.write')).toBe(false);
    expect(intentAllowsTool(d.intent, 'project.create')).toBe(false);
    expect(intentAllowsTool(d.intent, 'terminal.execute')).toBe(false);
  });

  it('study + attachment routes to DOCUMENT_ANALYSIS (still read-only)', () => {
    const d = routeUserMessage('Study this PDF', true);
    expect(d.intent).toBe('DOCUMENT_ANALYSIS');
    expect(intentAllowsTool(d.intent, 'filesystem.write')).toBe(false);
    expect(intentAllowsTool(d.intent, 'git.commit')).toBe(false);
  });

  it('a project request is NOT swallowed by study wording', () => {
    const d = routeUserMessage('Create a study planner app');
    expect(d.intent).toBe('PROJECT_TASK');
    expect(intentAllowsTool(d.intent, 'project.create')).toBe(true);
  });

  it('explicit git requests route to GIT and DO get git tools', () => {
    for (const text of ['commit my changes', 'create a branch called feature-x', 'git status', 'push this project to GitHub']) {
      const d = routeUserMessage(text);
      expect(d.intent).toBe('GIT');
      expect(d.toolWorkflow).toBe(true);
      expect(intentAllowsTool(d.intent, 'git.status')).toBe(true);
      expect(intentAllowsTool(d.intent, 'git.commit')).toBe(true);
    }
  });

  it('non-git tasks cannot invoke git even via unrestricted intents (defense layer)', () => {
    // PROJECT_TASK is unrestricted, but git tools still require intent == GIT.
    expect(intentAllowsTool('PROJECT_TASK', 'git.commit')).toBe(false);
    expect(intentAllowsTool('GENERAL_CHAT', 'git.commit')).toBe(false);
    expect(intentAllowsTool('CODING', 'git.push' as never)).toBe(false);
  });

  it('non-project tasks cannot create projects automatically', () => {
    expect(intentAllowsTool('KNOWLEDGE_STUDY', 'project.create')).toBe(false);
    expect(intentAllowsTool('FILE_ANALYSIS', 'project.create')).toBe(false);
    expect(intentAllowsTool('DOCUMENT_ANALYSIS', 'filesystem.delete')).toBe(false);
  });
});

describe('GitSafetyGuard (spec 5, 13)', () => {
  it('reports a non-repository honestly and blocks mutating ops there', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'byai-nogit-'));
    try {
      const guard = new GitSafetyGuard(dir);
      expect(await guard.isGitRepository()).toBe(false);
      await expect(guard.assertAllowed('commit')).rejects.toThrow(/not a Git repository/i);
      await expect(guard.assertAllowed('checkout')).rejects.toThrow(/not a Git repository/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('allows read-only ops without a repository (they report honestly)', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'byai-nogit2-'));
    try {
      const guard = new GitSafetyGuard(dir);
      const status = await guard.assertAllowed('status');
      expect(status.allowed).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('always blocks reset and clone regardless of context', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'byai-gitblock-'));
    try {
      const guard = new GitSafetyGuard(dir);
      await expect(guard.assertAllowed('reset')).rejects.toThrow(/GIT_OPERATION_BLOCKED/);
      await expect(guard.assertAllowed('clone')).rejects.toThrow(/GIT_OPERATION_BLOCKED/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('recognizes a REAL git repository and permits commit there', async () => {
    // The BY AI checkout itself is the guaranteed-real repo in this environment.
    const guard = new GitSafetyGuard(process.cwd());
    // process.cwd() may not be a repo in CI sandboxes; only assert when it is one.
    const isRepo = await guard.isGitRepository();
    if (isRepo) {
      const res = await guard.assertAllowed('commit');
      expect(res.allowed).toBe(true);
    } else {
      await expect(guard.assertAllowed('commit')).rejects.toThrow(/not a Git repository/i);
    }
  });
});
