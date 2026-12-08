/**
 * Per-project HELIX configuration loaded from `.helixrc.json`.
 *
 * Environment variables configure *infrastructure* (sidecars, keys,
 * timeouts); `.helixrc.json` configures *policy* for one repository —
 * which rules run, which paths are ignored, and how severe findings are.
 * It is committed alongside the code so every developer and CI run
 * applies the same policy.
 *
 * ```json
 * {
 *   "failOn": "high",
 *   "ignorePaths": ["scripts/", "**\/*.generated.ts"],
 *   "rules": {
 *     "disabled": ["console-statement"],
 *     "severity": { "todo-comment": "low" }
 *   }
 * }
 * ```
 */

import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { Severity } from '../types/index.js';
import { CliValidationError } from './errors.js';

export const PROJECT_CONFIG_FILE = '.helixrc.json';

export const SEVERITIES: readonly Severity[] = ['critical', 'high', 'medium', 'low', 'info'];

const severitySchema = z.enum(['critical', 'high', 'medium', 'low', 'info']);

const projectConfigSchema = z.strictObject({
  /** Exit non-zero when any finding is at or above this severity. */
  failOn: severitySchema.optional(),
  /** Gitignore-style globs, relative to the project root. */
  ignorePaths: z.array(z.string().min(1)).optional(),
  rules: z
    .strictObject({
      /** Rule ids whose findings are dropped entirely. */
      disabled: z.array(z.string().min(1)).optional(),
      /** Per-rule severity overrides, keyed by rule id. */
      severity: z.record(z.string(), severitySchema).optional(),
    })
    .optional(),
});

/** Normalized, validated project configuration. */
export interface ProjectConfig {
  /** Absolute path of the file this config was read from; undefined for defaults. */
  source: string | undefined;
  failOn: Severity | undefined;
  ignorePaths: string[];
  disabledRules: string[];
  severityOverrides: Record<string, Severity>;
}

export function defaultProjectConfig(): ProjectConfig {
  return { source: undefined, failOn: undefined, ignorePaths: [], disabledRules: [], severityOverrides: {} };
}

/** Validate already-parsed JSON. Throws `CliValidationError` with a readable message. */
export function parseProjectConfig(json: unknown, source: string): ProjectConfig {
  const result = projectConfigSchema.safeParse(json);
  if (!result.success) {
    const problems = result.error.issues
      .map((issue) => `  - ${issue.path.length > 0 ? issue.path.join('.') : '(root)'}: ${issue.message}`)
      .join('\n');
    throw new CliValidationError(`Invalid ${path.basename(source)}:\n${problems}`, { source });
  }
  const cfg = result.data;
  return {
    source,
    failOn: cfg.failOn,
    ignorePaths: cfg.ignorePaths ?? [],
    disabledRules: cfg.rules?.disabled ?? [],
    severityOverrides: cfg.rules?.severity ?? {},
  };
}

/**
 * Load `.helixrc.json` from `rootPath`. A missing file yields defaults;
 * a malformed one throws so a typo never silently disables policy.
 */
export function loadProjectConfig(rootPath: string = process.cwd()): ProjectConfig {
  const file = path.join(rootPath, PROJECT_CONFIG_FILE);
  let raw: string;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return defaultProjectConfig();
    throw new CliValidationError(`Could not read ${file}: ${err instanceof Error ? err.message : String(err)}`);
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch (err: unknown) {
    throw new CliValidationError(`${file} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  return parseProjectConfig(json, file);
}

/**
 * Convert a gitignore-style glob into a RegExp over `/`-separated
 * project-relative paths.
 *
 * - `*` matches within one path segment, `**` across segments, `?` one char.
 * - A pattern without `/` matches at any depth (`*.gen.ts`).
 * - A pattern also matches everything beneath it (`scripts` ⇒ `scripts/a.ts`).
 */
export function globToRegExp(glob: string): RegExp {
  let g = glob.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  const anchored = g.startsWith('/') || g.replace(/\/+$/, '').includes('/');
  g = g.replace(/^\/+/, '').replace(/\/+$/, '');

  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i] as string;
    if (c === '*') {
      if (g[i + 1] === '*') {
        i++;
        if (g[i + 1] === '/') {
          i++;
          re += '(?:.*/)?';
        } else {
          re += '.*';
        }
      } else {
        re += '[^/]*';
      }
    } else if (c === '?') {
      re += '[^/]';
    } else {
      re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${anchored ? '' : '(?:.*/)?'}${re}(?:/.*)?$`);
}

/**
 * Build a predicate answering "is this file ignored by the project config?".
 * Accepts absolute paths (CodeAgent) and root-relative paths (semgrep, gitleaks).
 */
export function createPathMatcher(patterns: readonly string[], rootPath: string = process.cwd()): (filePath: string) => boolean {
  const regexes = patterns.map(globToRegExp);
  if (regexes.length === 0) return () => false;
  return (filePath: string): boolean => {
    const rel = (path.isAbsolute(filePath) ? path.relative(rootPath, filePath) : filePath).split(path.sep).join('/');
    return regexes.some((re) => re.test(rel));
  };
}
