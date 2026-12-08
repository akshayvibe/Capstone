/**
 * Tests for .helixrc.json parsing, glob matching, and report filtering.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyReportFilter } from '../../src/core/agents/report.js';
import { CliValidationError } from '../../src/utils/errors.js';
import { createPathMatcher, globToRegExp, loadProjectConfig, parseProjectConfig } from '../../src/utils/projectConfig.js';
import { issue, report } from '../helpers.js';

describe('parseProjectConfig', () => {
  it('normalizes a full config', () => {
    const cfg = parseProjectConfig(
      { failOn: 'high', ignorePaths: ['scripts/'], rules: { disabled: ['console-statement'], severity: { 'todo-comment': 'low' } } },
      '/repo/.helixrc.json',
    );
    assert.deepEqual(cfg, {
      source: '/repo/.helixrc.json',
      failOn: 'high',
      ignorePaths: ['scripts/'],
      disabledRules: ['console-statement'],
      severityOverrides: { 'todo-comment': 'low' },
    });
  });

  it('rejects unknown keys and bad severities with the offending path', () => {
    assert.throws(() => parseProjectConfig({ failon: 'high' }, '.helixrc.json'), CliValidationError);
    assert.throws(
      () => parseProjectConfig({ rules: { severity: { x: 'urgent' } } }, '.helixrc.json'),
      (err: Error) => err instanceof CliValidationError && err.message.includes('rules.severity.x'),
    );
  });
});

describe('loadProjectConfig', () => {
  it('returns defaults when the file is missing and throws on invalid JSON', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'helixrc-'));
    try {
      assert.equal(loadProjectConfig(dir).source, undefined);
      fs.writeFileSync(path.join(dir, '.helixrc.json'), '{ not json');
      assert.throws(() => loadProjectConfig(dir), CliValidationError);
      fs.writeFileSync(path.join(dir, '.helixrc.json'), '{"failOn":"low"}');
      assert.equal(loadProjectConfig(dir).failOn, 'low');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('globToRegExp', () => {
  const cases: Array<[string, string, boolean]> = [
    ['scripts/', 'scripts/build.ts', true],
    ['scripts', 'tools/scripts/x.ts', true],
    ['/scripts', 'tools/scripts/x.ts', false],
    ['*.generated.ts', 'src/deep/api.generated.ts', true],
    ['src/*.ts', 'src/a.ts', true],
    ['src/*.ts', 'src/sub/a.ts', false],
    ['src/**/*.test.ts', 'src/a.test.ts', true],
    ['src/**/*.test.ts', 'src/x/y/a.test.ts', true],
    ['src/**/*.test.ts', 'lib/a.test.ts', false],
    ['file?.ts', 'file1.ts', true],
    ['a.b', 'aXb', false],
  ];
  for (const [glob, file, expected] of cases) {
    it(`${glob} ${expected ? 'matches' : 'does not match'} ${file}`, () => {
      assert.equal(globToRegExp(glob).test(file), expected);
    });
  }

  it('createPathMatcher handles absolute and relative paths', () => {
    const root = path.resolve('/repo');
    const isIgnored = createPathMatcher(['vendor/'], root);
    assert.equal(isIgnored(path.join(root, 'vendor', 'lib.js')), true);
    assert.equal(isIgnored('vendor/lib.js'), true);
    assert.equal(isIgnored(path.join(root, 'src', 'lib.js')), false);
  });
});

describe('applyReportFilter', () => {
  const original = report([
    issue({ ruleId: 'console-statement', severity: 'info', location: { filePath: 'src/a.ts', line: 1 } }),
    issue({ ruleId: 'todo-comment', severity: 'info', location: { filePath: 'src/a.ts', line: 2 } }),
    issue({ ruleId: 'any-type', severity: 'low', location: { filePath: 'vendor/x.ts', line: 3 } }),
    issue({ ruleId: 'any-type', severity: 'low', location: { filePath: 'src/b.ts', line: 4 } }),
  ]);
  const filtered = applyReportFilter(original, {
    disabledRules: ['console-statement'],
    severityOverrides: { 'todo-comment': 'medium' },
    isIgnoredPath: createPathMatcher(['vendor/']),
  });

  it('drops disabled rules and ignored paths, applies overrides, rebuilds counts', () => {
    assert.deepEqual(
      filtered.issues.map((i) => [i.ruleId, i.severity, i.location?.filePath]),
      [
        ['todo-comment', 'medium', 'src/a.ts'],
        ['any-type', 'low', 'src/b.ts'],
      ],
    );
    assert.deepEqual(filtered.counts, { critical: 0, high: 0, medium: 1, low: 1, info: 0 });
  });

  it('does not mutate the original report', () => {
    assert.equal(original.issues.length, 4);
    assert.equal(original.counts.info, 2);
  });
});
