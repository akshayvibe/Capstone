/**
 * Report exporters: turn one `CliResponse` into a shareable artifact.
 *
 * - `md`    — human-readable Markdown (PR comments, wikis, demos).
 * - `sarif` — SARIF 2.1.0, the format GitHub Code Scanning ingests, so
 *             HELIX findings appear inline on pull requests.
 * - `json`  — the raw `CliResponse`, identical to `--json` output.
 *
 * Pure functions only — writing files is the caller's job.
 */

import path from 'node:path';
import type { AgentIssue, AgentReport, CliResponse, Severity } from '../types/index.js';
import { isAgentReport, severityRank } from '../core/agents/report.js';

export const HELIX_VERSION = '0.1.0';

export type ExportFormat = 'md' | 'sarif' | 'json';
export const EXPORT_FORMATS: readonly ExportFormat[] = ['md', 'sarif', 'json'];

/** Max issue rows per agent in Markdown, so a noisy scan stays readable. */
const MD_MAX_ROWS_PER_AGENT = 200;

/** Infer the export format from an output filename, or undefined if unknown. */
export function inferFormat(file: string): ExportFormat | undefined {
  const lower = file.toLowerCase();
  if (lower.endsWith('.sarif') || lower.endsWith('.sarif.json')) return 'sarif';
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) return 'md';
  if (lower.endsWith('.json')) return 'json';
  return undefined;
}

/** All normalized agent reports in a response (failed agents carry none). */
export function collectReports(response: CliResponse): AgentReport[] {
  return response.results.map((r) => r.data).filter(isAgentReport);
}

export function exportResponse(response: CliResponse, format: ExportFormat, rootPath: string = process.cwd()): string {
  switch (format) {
    case 'md':
      return toMarkdown(response, rootPath);
    case 'sarif':
      return `${JSON.stringify(toSarif(response, rootPath), null, 2)}\n`;
    case 'json':
      return `${JSON.stringify(response, null, 2)}\n`;
  }
}

// ---------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------

/** Root-relative, `/`-separated path (SARIF URIs and Markdown both want this). */
function relativePath(filePath: string, rootPath: string): string {
  const rel = path.isAbsolute(filePath) ? path.relative(rootPath, filePath) : filePath;
  return rel.split(path.sep).join('/');
}

function sortedIssues(report: AgentReport): AgentIssue[] {
  return [...report.issues].sort((a, b) => severityRank(a.severity) - severityRank(b.severity));
}

// ---------------------------------------------------------------------------
// Markdown
// ---------------------------------------------------------------------------

/** Escape text for a single Markdown table cell. */
function cell(text: string): string {
  return text.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim();
}

function formatLocation(issue: AgentIssue, rootPath: string): string {
  if (issue.location === undefined) return '—';
  const file = relativePath(issue.location.filePath, rootPath);
  return issue.location.line !== undefined ? `\`${file}:${issue.location.line}\`` : `\`${file}\``;
}

export function toMarkdown(response: CliResponse, rootPath: string = process.cwd()): string {
  const out: string[] = [];
  out.push('# HELIX report', '');
  out.push('| | |', '|---|---|');
  out.push(`| Prompt | ${cell(response.prompt)} |`);
  out.push(`| Intents | ${response.intents.join(', ') || '(none)'}${response.dryRun ? ' (dry run)' : ''} |`);
  out.push(`| Trace | \`${response.traceId}\` |`);
  out.push(`| Duration | ${response.durationMs} ms |`);
  out.push('');

  if (response.results.length === 0) {
    out.push('_No agents were executed._', '');
    return out.join('\n');
  }

  out.push('## Summary', '');
  out.push('| Agent | Status | Critical | High | Medium | Low | Info | Files |');
  out.push('|---|---|---:|---:|---:|---:|---:|---:|');
  for (const result of response.results) {
    const status = result.success ? '✅ ok' : '❌ failed';
    if (isAgentReport(result.data)) {
      const c = result.data.counts;
      out.push(`| ${result.agent} | ${status} | ${c.critical} | ${c.high} | ${c.medium} | ${c.low} | ${c.info} | ${result.data.filesScanned} |`);
    } else {
      out.push(`| ${result.agent} | ${status} | — | — | — | — | — | — |`);
    }
  }
  out.push('');

  for (const result of response.results) {
    out.push(`## ${result.agent}`, '');
    out.push(`${cell(result.summary)} (${result.durationMs} ms)`, '');
    if (!isAgentReport(result.data)) continue;
    const report = result.data;
    if (report.toolsUsed.length > 0) out.push(`**Tools used:** ${report.toolsUsed.join(', ')}  `);
    if (report.toolsUnavailable.length > 0) out.push(`**Unavailable:** ${report.toolsUnavailable.map(cell).join('; ')}  `);
    if (report.issues.length === 0) {
      out.push('', '_No issues found._', '');
      continue;
    }
    out.push('');
    out.push('| Severity | Rule | Location | Finding |', '|---|---|---|---|');
    const issues = sortedIssues(report);
    for (const issue of issues.slice(0, MD_MAX_ROWS_PER_AGENT)) {
      const finding = issue.remediation !== undefined ? `**${cell(issue.title)}** — ${cell(issue.message)}<br>_Fix:_ ${cell(issue.remediation)}` : `**${cell(issue.title)}** — ${cell(issue.message)}`;
      out.push(`| ${issue.severity} | \`${cell(issue.ruleId)}\` | ${formatLocation(issue, rootPath)} | ${finding} |`);
    }
    if (issues.length > MD_MAX_ROWS_PER_AGENT) {
      out.push('', `_…and ${issues.length - MD_MAX_ROWS_PER_AGENT} more. Export with \`--format sarif\` or \`--format json\` for the full list._`);
    }
    out.push('');
  }
  return out.join('\n');
}

// ---------------------------------------------------------------------------
// SARIF 2.1.0
// ---------------------------------------------------------------------------

type SarifLevel = 'error' | 'warning' | 'note';

const SARIF_LEVEL: Record<Severity, SarifLevel> = {
  critical: 'error',
  high: 'error',
  medium: 'warning',
  low: 'note',
  info: 'note',
};

/** GitHub ranks security alerts by this 0–10 score on the rule. */
const SECURITY_SEVERITY: Record<Severity, string> = {
  critical: '9.5',
  high: '8.0',
  medium: '5.5',
  low: '3.0',
  info: '0.0',
};

const SECURITY_CATEGORIES = new Set<AgentIssue['category']>(['vulnerability', 'secret', 'dependency']);

interface SarifRule {
  id: string;
  shortDescription: { text: string };
  defaultConfiguration: { level: SarifLevel };
  properties: Record<string, string | string[]>;
}

/**
 * Build one SARIF run with driver "HELIX" covering every agent.
 *
 * Issues without a file location (environment probes, missing tools)
 * cannot be anchored in code — GitHub rejects location-less results —
 * so they are omitted and counted in `run.properties.unlocatedIssues`.
 */
export function toSarif(response: CliResponse, rootPath: string = process.cwd()): Record<string, unknown> {
  const rules: SarifRule[] = [];
  const ruleIndex = new Map<string, number>();
  const results: Record<string, unknown>[] = [];
  let unlocated = 0;

  for (const report of collectReports(response)) {
    for (const issue of sortedIssues(report)) {
      const loc = issue.location;
      if (loc === undefined) {
        unlocated += 1;
        continue;
      }

      let index = ruleIndex.get(issue.ruleId);
      if (index === undefined) {
        const tags = [issue.category, report.agent];
        if (SECURITY_CATEGORIES.has(issue.category)) tags.push('security');
        const properties: Record<string, string | string[]> = { tags };
        if (SECURITY_CATEGORIES.has(issue.category)) properties['security-severity'] = SECURITY_SEVERITY[issue.severity];
        index = rules.length;
        ruleIndex.set(issue.ruleId, index);
        rules.push({
          id: issue.ruleId,
          shortDescription: { text: issue.title },
          defaultConfiguration: { level: SARIF_LEVEL[issue.severity] },
          properties,
        });
      }

      const region: Record<string, number> = {};
      if (loc.line !== undefined) region['startLine'] = Math.max(1, loc.line);
      if (loc.column !== undefined) region['startColumn'] = Math.max(1, loc.column);
      if (loc.endLine !== undefined) region['endLine'] = Math.max(1, loc.endLine);
      if (loc.endColumn !== undefined) region['endColumn'] = Math.max(1, loc.endColumn);

      const uri = relativePath(loc.filePath, rootPath);
      const physicalLocation: Record<string, unknown> = {
        artifactLocation: { uri, uriBaseId: '%SRCROOT%' },
      };
      if (region['startLine'] !== undefined) physicalLocation['region'] = region;

      const message = issue.remediation !== undefined ? `${issue.message} Fix: ${issue.remediation}` : issue.message;
      results.push({
        ruleId: issue.ruleId,
        ruleIndex: index,
        level: SARIF_LEVEL[issue.severity],
        message: { text: message || issue.title },
        locations: [{ physicalLocation }],
        // Machine-independent (no absolute paths) so alerts track across CI runs.
        partialFingerprints: { helixIssue: `${issue.ruleId}:${uri}:${loc.line ?? 0}` },
        properties: { severity: issue.severity, category: issue.category, agent: report.agent },
      });
    }
  }

  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'HELIX',
            version: HELIX_VERSION,
            informationUri: 'https://github.com/akshayvibe/Capstone',
            rules,
          },
        },
        results,
        properties: { prompt: response.prompt, intents: response.intents, unlocatedIssues: unlocated },
      },
    ],
  };
}
