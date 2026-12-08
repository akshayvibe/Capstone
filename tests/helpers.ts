/**
 * Shared test builders for reports and CLI responses.
 */

import type { AgentIssue, AgentReport, AgentResult, CliResponse } from '../src/types/index.js';
import { addIssue, emptyReport, formatSummary } from '../src/core/agents/report.js';

export function issue(overrides: Partial<AgentIssue> & Pick<AgentIssue, 'ruleId' | 'severity'>): AgentIssue {
  return {
    id: `${overrides.ruleId}:${overrides.location?.filePath ?? 'none'}:${overrides.location?.line ?? 0}`,
    title: overrides.ruleId,
    message: `${overrides.ruleId} message`,
    category: 'code-quality',
    evidence: '',
    ...overrides,
  };
}

export function report(issues: AgentIssue[], agent = 'CodeAgent'): AgentReport {
  const r = emptyReport(agent, 'analyze');
  for (const i of issues) addIssue(r, i);
  r.filesScanned = 3;
  return r;
}

export function result(data: AgentReport, success = true): AgentResult {
  return { agent: data.agent, intent: data.intent, success, summary: formatSummary(data), data, durationMs: 12 };
}

export function response(results: AgentResult[]): CliResponse {
  return {
    traceId: 'trace-1',
    prompt: 'review | the code',
    intents: ['analyze'],
    dryRun: false,
    results,
    durationMs: 42,
  };
}
