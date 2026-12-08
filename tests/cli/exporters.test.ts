/**
 * Tests for Markdown / SARIF / JSON report exporters.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { exportResponse, inferFormat, toMarkdown, toSarif } from '../../src/cli/exporters.js';
import { issue, report, response, result } from '../helpers.js';

const ROOT = path.resolve('/repo');

const sample = response([
  result(
    report([
      issue({ ruleId: 'todo-comment', severity: 'info', location: { filePath: path.join(ROOT, 'src/a.ts'), line: 4, column: 1 } }),
      issue({
        ruleId: 'insecure-url',
        severity: 'medium',
        title: 'Insecure | URL',
        remediation: 'Use https://',
        location: { filePath: 'src/b.ts', line: 9, column: 3, endLine: 9, endColumn: 20 },
      }),
      issue({ ruleId: 'tool-unavailable', severity: 'info', category: 'environment' }),
    ]),
  ),
]);

describe('inferFormat', () => {
  it('maps extensions to formats', () => {
    assert.equal(inferFormat('out/report.md'), 'md');
    assert.equal(inferFormat('report.MARKDOWN'), 'md');
    assert.equal(inferFormat('helix.sarif'), 'sarif');
    assert.equal(inferFormat('helix.sarif.json'), 'sarif');
    assert.equal(inferFormat('report.json'), 'json');
    assert.equal(inferFormat('report.txt'), undefined);
  });
});

describe('toMarkdown', () => {
  const md = toMarkdown(sample, ROOT);

  it('renders a summary row with counts per agent', () => {
    assert.match(md, /\| CodeAgent \| ✅ ok \| 0 \| 0 \| 1 \| 0 \| 2 \| 3 \|/);
  });

  it('sorts issues by severity and uses root-relative locations', () => {
    const medium = md.indexOf('`insecure-url`');
    const info = md.indexOf('`todo-comment`');
    assert.ok(medium > 0 && medium < info, 'medium issue listed before info issue');
    assert.ok(md.includes('`src/a.ts:4`'));
    assert.ok(!md.includes(ROOT + path.sep), 'absolute paths are not leaked');
  });

  it('escapes pipes so table cells stay intact', () => {
    assert.ok(md.includes('review \\| the code'));
    assert.ok(md.includes('**Insecure \\| URL**'));
    assert.ok(md.includes('_Fix:_ Use https://'));
  });

  it('handles a run where no agents executed', () => {
    assert.ok(toMarkdown(response([]), ROOT).includes('_No agents were executed._'));
  });
});

describe('toSarif', () => {
  const sarif = toSarif(sample, ROOT) as {
    version: string;
    runs: Array<{
      tool: { driver: { name: string; rules: Array<{ id: string }> } };
      results: Array<{
        ruleId: string;
        ruleIndex: number;
        level: string;
        locations: Array<{ physicalLocation: { artifactLocation: { uri: string }; region?: Record<string, number> } }>;
      }>;
      properties: { unlocatedIssues: number };
    }>;
  };
  const run = sarif.runs[0]!;

  it('emits a single SARIF 2.1.0 run from the HELIX driver', () => {
    assert.equal(sarif.version, '2.1.0');
    assert.equal(sarif.runs.length, 1);
    assert.equal(run.tool.driver.name, 'HELIX');
  });

  it('maps severities to SARIF levels and links each result to its rule', () => {
    assert.deepEqual(
      run.results.map((r) => [r.ruleId, r.level]),
      [
        ['insecure-url', 'warning'],
        ['todo-comment', 'note'],
      ],
    );
    for (const r of run.results) assert.equal(run.tool.driver.rules[r.ruleIndex]!.id, r.ruleId);
  });

  it('uses relative URIs with a region', () => {
    const loc = run.results[0]!.locations[0]!.physicalLocation;
    assert.equal(loc.artifactLocation.uri, 'src/b.ts');
    assert.deepEqual(loc.region, { startLine: 9, startColumn: 3, endLine: 9, endColumn: 20 });
    assert.equal(run.results[1]!.locations[0]!.physicalLocation.artifactLocation.uri, 'src/a.ts');
  });

  it('omits location-less issues and counts them', () => {
    assert.equal(run.results.length, 2);
    assert.equal(run.properties.unlocatedIssues, 1);
  });
});

describe('exportResponse', () => {
  it('json format round-trips the response', () => {
    assert.deepEqual(JSON.parse(exportResponse(sample, 'json', ROOT)), JSON.parse(JSON.stringify(sample)));
  });
});
