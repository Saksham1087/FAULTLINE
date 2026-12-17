import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { PatchProposal } from '../../packages/shared/index.ts';
import { getSandboxBaseUrl } from '../../packages/shared/index.ts';

export class SandboxManager {
  private child: ChildProcess | null = null;
  private activeWorktreeDir: string | null = null;
  private readonly repoRoot: string;
  private readonly dbPath: string;
  private readonly port: number;

  constructor(repoRoot = process.cwd()) {
    this.repoRoot = repoRoot;
    this.port = Number(process.env.SANDBOX_PORT || 3001);
    this.dbPath = process.env.NOVAMART_DB_PATH || path.join(this.repoRoot, 'data', 'novamart.db');
  }

  getDbPath(): string {
    return this.dbPath;
  }

  getActiveWorktreePath(): string | null {
    return this.activeWorktreeDir;
  }

  async ensureRunning(): Promise<void> {
    if (await this.isHealthy()) return;
    await this.startFromDir(this.activeWorktreeDir || this.repoRoot);
  }

  async isHealthy(): Promise<boolean> {
    try {
      const res = await fetch(`${getSandboxBaseUrl()}/health`, { signal: AbortSignal.timeout(1500) });
      return res.ok;
    } catch {
      return false;
    }
  }

  async startFromDir(rootDir: string): Promise<void> {
    await this.stop();
    const serverEntry = path.join(rootDir, 'apps', 'target-sandbox', 'server.ts');
    const tsxBin = path.join(this.repoRoot, 'node_modules', '.bin', 'tsx');
    const cmd = fs.existsSync(tsxBin) ? tsxBin : 'node';

    this.child = spawn(cmd, [serverEntry], {
      cwd: rootDir,
      env: {
        ...process.env,
        SANDBOX_PORT: String(this.port),
        NOVAMART_DB_PATH: this.dbPath,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    this.child.stdout?.on('data', (chunk) => {
      process.stdout.write(chunk);
    });
    this.child.stderr?.on('data', (chunk) => {
      process.stderr.write(chunk);
    });

    await this.waitForHealth(10000);
  }

  async stop(): Promise<void> {
    if (!this.child) return;
    const proc = this.child;
    this.child = null;
    if (proc.exitCode === null && !proc.killed) {
      proc.kill('SIGTERM');
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          try {
            proc.kill('SIGKILL');
          } catch {
            // ignore
          }
          resolve();
        }, 2000);
        proc.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  private async waitForHealth(timeoutMs: number): Promise<void> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (await this.isHealthy()) {
        return;
      }
      await new Promise((r) => setTimeout(r, 120));
    }
    throw new Error(`NovaMart sandbox failed to pass /health within ${timeoutMs}ms.`);
  }

  async applyPatchInWorktreeAndRestart(
    findingId: string,
    proposal: PatchProposal
  ): Promise<{ worktreePath: string; previousWorktreePath: string | null }> {
    const previousWorktreePath = this.activeWorktreeDir;
    const worktreesBase = path.join(this.repoRoot, '.worktrees');
    fs.mkdirSync(worktreesBase, { recursive: true });
    const worktreePath = path.join(worktreesBase, `patch-${findingId}-${Date.now()}`);

    // Create a genuine isolated git worktree at HEAD
    execFileSync('git', ['worktree', 'add', '--detach', worktreePath, 'HEAD'], {
      cwd: this.repoRoot,
      stdio: 'pipe',
    });

    // If a prior worktree already carries verified patches, preserve its routes.ts before applying this patch
    const targetFileInWorktree = path.join(worktreePath, proposal.filePath);
    if (previousWorktreePath && fs.existsSync(path.join(previousWorktreePath, proposal.filePath))) {
      fs.copyFileSync(path.join(previousWorktreePath, proposal.filePath), targetFileInWorktree);
    }

    const currentSource = fs.readFileSync(targetFileInWorktree, 'utf-8');
    let nextSource: string;

    if (currentSource.includes(proposal.originalSnippet)) {
      nextSource = currentSource.replace(proposal.originalSnippet, proposal.patchedSnippet);
    } else {
      // Fallback normalized-whitespace replacement if LLM stripped trailing whitespace
      const escaped = proposal.originalSnippet.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
      const regex = new RegExp(escaped);
      if (!regex.test(currentSource)) {
        this.removeWorktree(worktreePath);
        throw new Error(`Could not locate target snippet in ${proposal.filePath} inside worktree.`);
      }
      nextSource = currentSource.replace(regex, proposal.patchedSnippet);
    }

    fs.writeFileSync(targetFileInWorktree, nextSource, 'utf-8');

    // Restart NovaMart child process from the patched git worktree
    this.activeWorktreeDir = worktreePath;
    await this.startFromDir(worktreePath);

    return { worktreePath, previousWorktreePath };
  }

  async rollbackToPrevious(failedWorktreePath: string, previousWorktreePath: string | null): Promise<void> {
    this.activeWorktreeDir = previousWorktreePath;
    await this.startFromDir(previousWorktreePath || this.repoRoot);
    this.removeWorktree(failedWorktreePath);
  }

  async resetToUnpatchedClean(): Promise<void> {
    const prev = this.activeWorktreeDir;
    this.activeWorktreeDir = null;
    await this.startFromDir(this.repoRoot);
    if (prev) {
      this.removeWorktree(prev);
    }
    // Clean any leftover worktrees
    const worktreesBase = path.join(this.repoRoot, '.worktrees');
    if (fs.existsSync(worktreesBase)) {
      for (const entry of fs.readdirSync(worktreesBase)) {
        this.removeWorktree(path.join(worktreesBase, entry));
      }
    }
    await fetch(`${getSandboxBaseUrl()}/api/reset`, { method: 'POST' });
  }

  private removeWorktree(worktreePath: string): void {
    try {
      execFileSync('git', ['worktree', 'remove', '--force', worktreePath], {
        cwd: this.repoRoot,
        stdio: 'pipe',
      });
    } catch {
      try {
        fs.rmSync(worktreePath, { recursive: true, force: true });
        execFileSync('git', ['worktree', 'prune'], { cwd: this.repoRoot, stdio: 'pipe' });
      } catch {
        // ignore cleanup error
      }
    }
  }
}
