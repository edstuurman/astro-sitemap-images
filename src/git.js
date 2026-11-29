import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

/**
 * Creates a memoized resolver for the latest git commit ISO timestamp of a file.
 * Executes at most one batched `git log` process per resolver instance and falls
 * back to `fs.statSync().mtime` when git history is unavailable.
 *
 * @param {string} [cwd]
 * @param {{ statFallback?: boolean }} [options]
 * @returns {(filePath: string) => string | undefined}
 */
export function createGitLastModResolver(cwd = process.cwd(), options = {}) {
  const baseDir = path.resolve(cwd);
  const statFallback = options.statFallback !== false;
  /** @type {Map<string, string | undefined>} */
  const cache = new Map();
  let batchLoaded = false;

  function ensureBatchLoaded() {
    if (batchLoaded) return;
    batchLoaded = true;

    try {
      const output = execFileSync(
        'git',
        ['log', '--relative', '--format=__COMMIT__%cI', '--name-only'],
        {
          cwd: baseDir,
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'ignore'],
          maxBuffer: 16 * 1024 * 1024,
        }
      );

      /** @type {string | undefined} */
      let currentIso;

      for (const rawLine of output.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line) continue;

        if (line.startsWith('__COMMIT__')) {
          const parsed = new Date(line.slice(10));
          currentIso = Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
          continue;
        }

        if (currentIso) {
          const absPath = path.resolve(baseDir, line);
          if (!cache.has(absPath)) {
            cache.set(absPath, currentIso);
          }
        }
      }
    } catch {
      // Git unavailable, not a git repository, or shallow clone with no commits
    }
  }

  return function resolveGitLastMod(filePath) {
    if (!filePath || typeof filePath !== 'string') return undefined;

    ensureBatchLoaded();
    const absPath = path.resolve(baseDir, filePath);

    if (cache.has(absPath)) {
      return cache.get(absPath);
    }

    if (statFallback) {
      try {
        if (fs.existsSync(absPath)) {
          const stat = fs.statSync(absPath);
          if (stat.isFile()) {
            const iso = stat.mtime.toISOString();
            cache.set(absPath, iso);
            return iso;
          }
        }
      } catch {
        // Ignore stat permission/race errors
      }
    }

    cache.set(absPath, undefined);
    return undefined;
  };
}
