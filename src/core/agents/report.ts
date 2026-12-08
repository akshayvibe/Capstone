/**
 * Shared report-building utilities for all specialized sub-agents.
 *
 * Single-responsibility: normalize issues, counts, summaries, and
 * raw-evidence capping so each agent stays focused on detection logic.
 */

import type { AgentIntent, AgentIssue, AgentReport, Severity } from '../../types/index.js';

const SEVERITY_ORDER: Severity[] = ['critical', 'high', 'medium', 'low', 'info'];
const RAW_EVIDENCE_MAX_CHARS = 64 * 1024;

export function emptyReport(agent: string, intent: AgentIntent): AgentReport {
  return {
    agent,
    intent,
    generatedAt: new Date().toISOString(),
    issues: [],
    counts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
    filesScanned: 0,
    toolsUsed: [],
    toolsUnavailable: [],
  };
}

export function addIssue(report: AgentReport, issue: AgentIssue): void {
  report.issues.push(issue);
  report.counts[issue.severity] += 1;
}

export function addToolUnavailable(report: AgentReport, tool: string, reason: string): void {
  report.toolsUnavailable.push(`${tool}: ${reason}`);
  addIssue(report, {
    id: `${report.agent}:tool-unavailable:${tool}`,
    ruleId: 'tool-unavailable',
    title: `${tool} is unavailable`,
    message: reason,
    severity: 'info',
    category: 'environment',
    evidence: `${tool} could not be executed`,
  });
}

export function formatSummary(report: AgentReport): string {
  const parts: string[] = [];
  for (const severity of SEVERITY_ORDER) {
    const count = report.counts[severity];
    if (count > 0) {
      parts.push(`${count} ${severity}`);
    }
  }
  const issuesText = parts.length > 0 ? parts.join(', ') : 'no issues';
  return `${report.issues.length} ${report.issues.length === 1 ? 'issue' : 'issues'} — ${issuesText}${report.filesScanned > 0 ? ` across ${report.filesScanned} file${report.filesScanned === 1 ? '' : 's'}` : ''}`;
}

export function capEvidence(raw: string, maxChars: number = RAW_EVIDENCE_MAX_CHARS): string {
  if (raw.length <= maxChars) return raw;
  return `${raw.slice(0, maxChars - 1)}…`;
}

export function attachRawEvidence(report: AgentReport, raw: unknown, verbose: boolean): void {
  if (!verbose) return;
  const serialized = typeof raw === 'string' ? raw : JSON.stringify(raw, null, 2);
  report.rawEvidence = capEvidence(serialized);
}

export function severityRank(severity: Severity): number {
  return SEVERITY_ORDER.indexOf(severity);
}

/** Narrow an unknown `AgentResult.data` to an `AgentReport`. */
export function isAgentReport(data: unknown): data is AgentReport {
  return typeof data === 'object' && data !== null && 'issues' in data && 'counts' in data;
}

/**
 * Bookkeeping issues about the scan itself (missing tool, unparsable
 * file, crashed rule). Excluded from `--fail-on` so a CI box without
 * semgrep does not fail the build on an `info` "tool unavailable" note.
 */
export const META_RULE_IDS: ReadonlySet<string> = new Set(['tool-unavailable', 'parse-failure', 'rule-error']);

/** Count real findings at or above `threshold` severity across reports. */
export function countFindingsAtOrAbove(reports: readonly AgentReport[], threshold: Severity): number {
  const limit = severityRank(threshold);
  let count = 0;
  for (const report of reports) {
    for (const issue of report.issues) {
      if (!META_RULE_IDS.has(issue.ruleId) && severityRank(issue.severity) <= limit) count += 1;
    }
  }
  return count;
}

/** Project policy applied to every agent report (see `.helixrc.json`). */
export interface ReportFilter {
  disabledRules: readonly string[];
  severityOverrides: Readonly<Record<string, Severity>>;
  isIgnoredPath: (filePath: string) => boolean;
}

/**
 * Return a new report with disabled rules and ignored paths removed and
 * severity overrides applied. Counts are rebuilt so they always match
 * `issues`. The input report is not mutated.
 */
export function applyReportFilter(report: AgentReport, filter: ReportFilter): AgentReport {
  const disabled = new Set(filter.disabledRules);
  const next: AgentReport = {
    ...report,
    issues: [],
    counts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
  };
  for (const issue of report.issues) {
    if (disabled.has(issue.ruleId)) continue;
    if (issue.location !== undefined && filter.isIgnoredPath(issue.location.filePath)) continue;
    const override = filter.severityOverrides[issue.ruleId];
    addIssue(next, override !== undefined ? { ...issue, severity: override } : issue);
  }
  return next;
}
