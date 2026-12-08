/**
 * Tests for --output / --format / --fail-on parsing and the fail-on counter.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeReportingOptions } from '../../src/cli/options.js';
import { countFindingsAtOrAbove } from '../../src/core/agents/report.js';
import { CliValidationError } from '../../src/utils/errors.js';
import { issue, report } from '../helpers.js';

describe('normalizeReportingOptions', () => {
  it('defaults to nothing', () => {
    assert.deepEqual(normalizeReportingOptions({}), { output: undefined, format: undefined, failOn: undefined });
  });

  it('infers the format from --output', () => {
    assert.equal(normalizeReportingOptions({ output: 'scan.sarif' }).format, 'sarif');
    assert.equal(normalizeReportingOptions({ output: 'r.md' }).format, 'md');
  });

  it('lets --format override the extension and accepts "markdown"', () => {
    assert.equal(normalizeReportingOptions({ output: 'r.txt', format: 'markdown' }).format, 'md');
  });

  it('rejects unknown formats and un-inferable filenames', () => {
    assert.throws(() => normalizeReportingOptions({ format: 'pdf' }), CliValidationError);
    assert.throws(() => normalizeReportingOptions({ output: 'report.txt' }), CliValidationError);
  });

  it('validates --fail-on and prefers it over the project default', () => {
    assert.equal(normalizeReportingOptions({ failOn: 'HIGH' }).failOn, 'high');
    assert.equal(normalizeReportingOptions({}, { failOn: 'medium' }).failOn, 'medium');
    assert.equal(normalizeReportingOptions({ failOn: 'critical' }, { failOn: 'medium' }).failOn, 'critical');
    assert.throws(() => normalizeReportingOptions({ failOn: 'severe' }), CliValidationError);
  });
});

describe('countFindingsAtOrAbove', () => {
  const reports = [
    report([
      issue({ ruleId: 'a', severity: 'critical' }),
      issue({ ruleId: 'b', severity: 'medium' }),
      issue({ ruleId: 'c', severity: 'low' }),
      issue({ ruleId: 'tool-unavailable', severity: 'info' }),
    ]),
  ];

  it('counts findings at or above the threshold', () => {
    assert.equal(countFindingsAtOrAbove(reports, 'critical'), 1);
    assert.equal(countFindingsAtOrAbove(reports, 'medium'), 2);
    assert.equal(countFindingsAtOrAbove(reports, 'low'), 3);
  });

  it('ignores scan bookkeeping issues such as a missing tool', () => {
    assert.equal(countFindingsAtOrAbove(reports, 'info'), 3);
  });
});
