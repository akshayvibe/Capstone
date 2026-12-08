/**
 * Surface `TODO` / `FIXME` / `HACK` / `XXX` markers left in comments.
 *
 * `TODO` is informational; `FIXME`, `HACK`, and `XXX` usually mark known
 * defects or shortcuts, so they are reported one level higher.
 */

import type { Severity } from '../../../../types/index.js';
import type { CodeRule, RuleContext } from './types.js';
import { createIssue } from './types.js';

// The marker must lead a comment line (after `//`, `/*`, or `*`), so prose
// that merely mentions "the TODO list" is not flagged. `TODO(name):` is allowed.
const MARKER = /^[\s/*]*(TODO|FIXME|HACK|XXX)\b(?:\([^)]*\))?[\s:-]*(.*)$/m;
const MAX_NOTE_CHARS = 120;

export const todoCommentsRule: CodeRule = {
  id: 'todo-comment',
  category: 'code-quality',
  defaultSeverity: 'info',
  languages: [],

  check(ctx: RuleContext) {
    const issues: ReturnType<typeof createIssue>[] = [];
    for (const node of ctx.tree.rootNode.descendantsOfType('comment')) {
      const match = MARKER.exec(node.text);
      if (match === null) continue;
      const tag = match[1] as string;
      const note = (match[2] ?? '').replace(/\*\/\s*$/, '').trim().slice(0, MAX_NOTE_CHARS);
      const severity: Severity = tag === 'TODO' ? 'info' : 'low';
      issues.push(
        createIssue(
          todoCommentsRule,
          ctx,
          node,
          `${tag} comment`,
          note.length > 0 ? `${tag}: ${note}` : `Unresolved ${tag} marker.`,
          { severity, remediation: 'Resolve the note, or track it in your issue tracker and remove the marker.' },
        ),
      );
    }
    return issues;
  },
};
