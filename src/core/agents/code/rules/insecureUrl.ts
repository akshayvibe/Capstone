/**
 * Flag hard-coded URLs that should not ship:
 *
 * - loopback URLs (`localhost`, `127.0.0.1`, `0.0.0.0`) — usually a dev
 *   endpoint that breaks in any other environment;
 * - plain `http://` URLs to remote hosts — traffic is unencrypted.
 *
 * Well-known XML / schema namespace URIs are identifiers, not endpoints,
 * and are ignored.
 */

import type { CodeRule, RuleContext } from './types.js';
import { createIssue } from './types.js';

const URL_PATTERN = /\bhttps?:\/\/[^\s'"`<>)]+/i;
const LOOPBACK_HOST = /^(localhost|127(?:\.\d{1,3}){3}|0\.0\.0\.0|\[::1\])$/i;
const NAMESPACE_HOSTS = new Set(['www.w3.org', 'json-schema.org', 'schemas.xmlsoap.org', 'schemas.microsoft.com', 'ns.adobe.com']);

function hostOf(url: string): string | undefined {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}

export const insecureUrlRule: CodeRule = {
  id: 'insecure-url',
  category: 'misconfiguration',
  defaultSeverity: 'low',
  languages: [],

  check(ctx: RuleContext) {
    const issues: ReturnType<typeof createIssue>[] = [];
    for (const node of ctx.tree.rootNode.descendantsOfType(['string', 'template_string'])) {
      const url = URL_PATTERN.exec(node.text)?.[0];
      if (url === undefined) continue;
      const host = hostOf(url);
      if (host === undefined) continue;

      if (LOOPBACK_HOST.test(host)) {
        issues.push(
          createIssue(insecureUrlRule, ctx, node, 'Hard-coded local URL', `"${url}" points at a local machine and will not work in other environments.`, {
            severity: 'low',
            remediation: 'Read the endpoint from configuration or an environment variable.',
          }),
        );
      } else if (url.toLowerCase().startsWith('http://') && !NAMESPACE_HOSTS.has(host.toLowerCase())) {
        issues.push(
          createIssue(insecureUrlRule, ctx, node, 'Insecure HTTP URL', `"${url}" uses unencrypted HTTP.`, {
            severity: 'medium',
            remediation: 'Use https:// for remote endpoints.',
          }),
        );
      }
    }
    return issues;
  },
};
