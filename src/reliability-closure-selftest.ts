import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildReliabilityStatus, evaluateReliabilityTerminalAcceptance } from './batch-proof.js';

const digest = 'a'.repeat(64);
const base = {
  objectiveId: 'original-objective', requiredCriteria: ['A', 'B'], candidateDigest: digest,
  authorityCurrent: true, receiptValid: true, issuerRole: 'INDEPENDENT_VERIFIER',
  receiptObjectiveId: 'original-objective', receiptCandidateDigest: digest,
  criteria: { A: 'PASS', B: 'PASS' }
};

test('terminal acceptance requires independent same-objective current evidence', () => {
  assert.equal(evaluateReliabilityTerminalAcceptance(base), 'PASS');
  for (const patch of [
    { issuerRole: 'EXECUTOR' },
    { receiptObjectiveId: 'different' },
    { receiptCandidateDigest: 'b'.repeat(64) },
    { criteria: { A: 'PASS' } },
    { criteria: { A: 'PASS', B: 'FAIL' } },
    { authorityCurrent: false },
    { receiptValid: false },
    { requiredCriteria: [] }
  ]) assert.equal(evaluateReliabilityTerminalAcceptance({ ...base, ...patch } as typeof base), 'HOLD');
});

test('operator status preserves the exact reliability projection and counters', () => {
  assert.deepEqual(buildReliabilityStatus({
    batchId: 'fixture', originalObjective: 'original', phase: 'HOLD', totalCheckpoints: 3,
    acceptedCheckpointIds: ['T1'], currentCheckpointId: 'T2', candidateDigest: digest,
    executionCount: 2, maxExecutions: 6, currentAttempts: 1, maxAttempts: 3,
    reasonClass: 'INFRASTRUCTURE', reason: 'verifier unavailable',
    nextAllowedAction: 'RETRY_VERIFICATION', deadline: '2026-12-15T00:00:00.000Z', evidenceRefs: ['proof']
  }), {
    batchId: 'fixture', originalObjective: 'original', phase: 'HOLD', totalCheckpoints: 3,
    acceptedCount: 1, currentCheckpointId: 'T2', candidateDigest: digest,
    executions: 2, executionsRemaining: 4, attemptsRemaining: 2,
    reasonClass: 'INFRASTRUCTURE', reason: 'verifier unavailable',
    nextAllowedAction: 'RETRY_VERIFICATION', deadline: '2026-12-15T00:00:00.000Z', evidenceRefs: ['proof']
  });
});
