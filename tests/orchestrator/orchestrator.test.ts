/**
 * Tests for OrchestratorAgent routing, dispatch, timeouts, and policy.
 *
 * Laya and ChromaDB are stubbed, so these run offline and fast.
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import winston from 'winston';
import type { IAgent } from '../../src/core/agents/agents.js';
import type { ProjectIndexer } from '../../src/core/rag/ProjectIndexer.js';
import type { LayaRouter } from '../../src/core/routing/LayaRouter.js';
import { OrchestratorAgent } from '../../src/core/orchestrator/OrchestratorAgent.js';
import type { AgentIntent, AgentPayload, AgentReport, LayaRoutingOutcome } from '../../src/types/index.js';
import { defaultProjectConfig } from '../../src/utils/projectConfig.js';
import { issue, report } from '../helpers.js';

const silentLogger = winston.createLogger({ silent: true });

const stubIndexer = {
  retrieveContext: async () => [],
  formatContext: () => '',
} as unknown as ProjectIndexer;

function laya(decide: () => Promise<Partial<LayaRoutingOutcome>>): LayaRouter {
  return { decide } as unknown as LayaRouter;
}
const layaDown = laya(async () => {
  throw new Error('connect ECONNREFUSED');
});

/** Fake agent that records calls and returns a canned report. */
function fakeAgent(intent: AgentIntent, opts: { data?: AgentReport; hang?: boolean; fail?: boolean } = {}): IAgent & { calls: AgentPayload[] } {
  const calls: AgentPayload[] = [];
  const name = `Fake-${intent}`;
  return {
    name,
    intent,
    calls,
    async execute(payload) {
      calls.push(payload);
      if (opts.hang) return new Promise(() => undefined);
      if (opts.fail) throw new Error('boom');
      return { agent: name, intent, success: true, summary: 'ok', data: opts.data, durationMs: 1 };
    },
  };
}

function payload(prompt: string, intents: AgentIntent[] = [], timeoutMs = 1_000): AgentPayload {
  return {
    prompt,
    intents,
    traceId: 't-1',
    options: { analyze: false, secure: false, monitor: false, verbose: false, json: false, dryRun: false, timeoutMs },
  };
}

function orchestrator(agents: IAgent[], layaRouter: LayaRouter = layaDown, extra: Partial<ConstructorParameters<typeof OrchestratorAgent>[0]> = {}): OrchestratorAgent {
  return new OrchestratorAgent({ logger: silentLogger, agents, layaRouter, indexer: stubIndexer, ...extra });
}

describe('OrchestratorAgent.route', () => {
  it('explicit flags win with full confidence and skip Laya', async () => {
    let asked = false;
    const o = orchestrator([], laya(async () => ((asked = true), {})));
    const decision = await o.route(payload('anything', ['secure', 'monitor']));
    assert.deepEqual(decision.intents, ['secure', 'monitor']);
    assert.equal(decision.confidence, 1);
    assert.equal(asked, false);
  });

  it('uses the Laya choice when it is confident', async () => {
    const o = orchestrator([], laya(async () => ({ intent: 'monitor', intentConfidence: 0.9, urgency: 0.2, complexity: 1, model: 'm' })));
    const decision = await o.route(payload('anything'));
    assert.deepEqual(decision.intents, ['monitor']);
    assert.equal(decision.confidence, 0.9);
  });

  it('falls back to the keyword heuristic when Laya is under-confident', async () => {
    const o = orchestrator([], laya(async () => ({ intent: 'monitor', intentConfidence: 0.1, urgency: 0.5, complexity: 0, model: 'm' })));
    const decision = await o.route(payload('audit auth for injection flaws'));
    assert.deepEqual(decision.intents, ['secure']);
    assert.match(decision.reason, /low-confidence/);
  });

  it('falls back to the keyword heuristic when Laya is unreachable', async () => {
    const o = orchestrator([]);
    assert.deepEqual((await o.route(payload('audit auth for injection flaws'))).intents, ['secure']);
    assert.deepEqual((await o.route(payload('check docker containers'))).intents, ['monitor']);
    assert.deepEqual((await o.route(payload('refactor login handler'))).intents, ['analyze']);
  });

  it('heuristic does not match substrings ("login" is not "log", "decode" is not "code")', async () => {
    const o = orchestrator([]);
    assert.deepEqual((await o.route(payload('decode the login catalog'))).intents, ['analyze']);
  });
});

describe('OrchestratorAgent.dispatch', () => {
  it('delegates only to the routed agent and attaches RAG context', async () => {
    const code = fakeAgent('analyze');
    const sec = fakeAgent('secure');
    const res = await orchestrator([code, sec]).dispatch(payload('scan', ['secure']));
    assert.equal(sec.calls.length, 1);
    assert.equal(code.calls.length, 0);
    assert.deepEqual(sec.calls[0]!.intents, ['secure']);
    assert.equal(sec.calls[0]!.context?.routingReason, 'explicit CLI flags');
    assert.deepEqual(res.results.map((r) => r.success), [true]);
  });

  it('turns a timed-out agent into a failed result without failing the others', async () => {
    const res = await orchestrator([fakeAgent('analyze', { hang: true }), fakeAgent('secure')]).dispatch(
      payload('x', ['analyze', 'secure'], 20),
    );
    assert.equal(res.results[0]!.success, false);
    assert.match(res.results[0]!.summary, /timed out after 20ms/);
    assert.equal(res.results[1]!.success, true);
  });

  it('turns a thrown error into a failed result', async () => {
    const res = await orchestrator([fakeAgent('analyze', { fail: true })]).dispatch(payload('x', ['analyze']));
    assert.equal(res.results[0]!.success, false);
    assert.match(res.results[0]!.summary, /boom/);
  });

  it('reports intents with no registered agent', async () => {
    const res = await orchestrator([]).dispatch(payload('x', ['monitor']));
    assert.equal(res.results[0]!.success, false);
    assert.match(res.results[0]!.summary, /No agent registered/);
  });

  it('applies .helixrc.json policy to agent reports and recomputes the summary', async () => {
    const data = report([
      issue({ ruleId: 'console-statement', severity: 'info', location: { filePath: 'src/a.ts', line: 1 } }),
      issue({ ruleId: 'any-type', severity: 'low', location: { filePath: 'src/a.ts', line: 2 } }),
    ]);
    const projectConfig = { ...defaultProjectConfig(), disabledRules: ['console-statement'], severityOverrides: { 'any-type': 'high' as const } };
    const res = await orchestrator([fakeAgent('analyze', { data })], layaDown, { projectConfig }).dispatch(payload('x', ['analyze']));
    const out = res.results[0]!.data as AgentReport;
    assert.deepEqual(out.issues.map((i) => [i.ruleId, i.severity]), [['any-type', 'high']]);
    assert.equal(res.results[0]!.summary, '1 issue — 1 high across 3 files');
  });
});
