import type { AgentIntent, CliOptions, RawCliOptions, Severity } from '../types/index.js';
import { CliValidationError } from '../utils/errors.js';
import { SEVERITIES } from '../utils/projectConfig.js';
import { EXPORT_FORMATS, inferFormat, type ExportFormat } from './exporters.js';

export const DEFAULT_TIMEOUT_MS = 30_000;

/** Normalize raw commander options into a validated CliOptions object. */
export function normalizeOptions(raw: RawCliOptions): CliOptions {
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  if (raw.timeout !== undefined) {
    const parsed = Number(raw.timeout);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      throw new CliValidationError(`Invalid --timeout value: "${raw.timeout}". Expected a positive number of ms.`);
    }
    timeoutMs = Math.floor(parsed);
  }
  return {
    analyze: raw.analyze === true,
    secure: raw.secure === true,
    monitor: raw.monitor === true,
    verbose: raw.verbose === true,
    json: raw.json === true,
    dryRun: raw.dryRun === true,
    timeoutMs,
  };
}

/** Derive explicit intents from flags; empty => let orchestrator infer. */
export function intentsFromOptions(opts: CliOptions): AgentIntent[] {
  const intents: AgentIntent[] = [];
  if (opts.analyze) intents.push('analyze');
  if (opts.secure) intents.push('secure');
  if (opts.monitor) intents.push('monitor');
  return intents;
}

/** Report export + CI gating options (one-shot commands only). */
export interface ReportingOptions {
  /** File to write the exported report to; undefined = no file. */
  output: string | undefined;
  /** Export format; set when `--format` is given or inferred from `--output`. */
  format: ExportFormat | undefined;
  /** Exit non-zero when a finding is at or above this severity. */
  failOn: Severity | undefined;
}

function parseSeverity(raw: string, flag: string): Severity {
  const value = raw.trim().toLowerCase();
  if (!(SEVERITIES as readonly string[]).includes(value)) {
    throw new CliValidationError(`Invalid ${flag} value: "${raw}". Expected one of: ${SEVERITIES.join(', ')}.`);
  }
  return value as Severity;
}

/**
 * Validate `--output`, `--format`, and `--fail-on`.
 * `--fail-on` falls back to `failOn` from `.helixrc.json`; the flag wins.
 */
export function normalizeReportingOptions(raw: RawCliOptions, defaults: { failOn?: Severity | undefined } = {}): ReportingOptions {
  let format: ExportFormat | undefined;
  if (raw.format !== undefined) {
    const value = raw.format.trim().toLowerCase();
    const alias = value === 'markdown' ? 'md' : value;
    if (!(EXPORT_FORMATS as readonly string[]).includes(alias)) {
      throw new CliValidationError(`Invalid --format value: "${raw.format}". Expected one of: ${EXPORT_FORMATS.join(', ')}.`);
    }
    format = alias as ExportFormat;
  }

  const output = raw.output !== undefined && raw.output.trim().length > 0 ? raw.output.trim() : undefined;
  if (output !== undefined && format === undefined) {
    format = inferFormat(output);
    if (format === undefined) {
      throw new CliValidationError(`Cannot infer report format from "${output}". Use a .md, .sarif, or .json extension, or pass --format.`);
    }
  }

  return {
    output,
    format,
    failOn: raw.failOn !== undefined ? parseSeverity(raw.failOn, '--fail-on') : defaults.failOn,
  };
}
