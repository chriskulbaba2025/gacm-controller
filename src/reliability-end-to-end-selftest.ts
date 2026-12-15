import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  BatchCoordinator,
  JsonBatchStateStore,
  frozenDigest,
  type BatchAdapters,
  type BatchPlan,
  type Candidate,
  type ExecutionReceipt,
  type FrozenTranche,
} from './batch-coordinator.js';

const hex = (value: string) => value.repeat(64);

function plan(): BatchPlan {
  const tranches: FrozenTranche[] = ['T1', 'T2'].map((id) => ({
    id,
    objective: `checkpoint ${id}`,
    verificationContractDigest: hex(id === 'T1' ? 'a' : 'b'),
    executionRecipeDigest: hex('c'),
    allowedPaths: ['src/**'],
    forbiddenPaths: ['.env'],
    maxAttempts: 1,
    verificationRecovery: {
      schema: 'GACM_VERIFICATION_RECOVERY_V1',
      maxRetries: 1,
      eligibleFailures: ['INFRASTRUCTURE'],
      effectScope: 'LOCAL_ZERO_SPEND',
    },
  }));
  const value = {
    schema: 'GACM_PREAPPROVED_SEQUENTIAL_BATCH_V1' as const,
    batchId: 'sr06-end-to-end',
    project: 'sandbox',
    repository: 'fixture-repository',
    startSha: 'a'.repeat(40),
    approvedBranch: 'fixture',
    originalObjective: 'complete the frozen sequential objective',
    model: 'gpt-5.6-luna' as const,
    reasoningEffort: 'medium' as const,
    maxExecutions: 2,
    maxDurationSeconds: 120,
    maxProviderSpendUsd: 0,
    permitsProductionMutation: false as const,
    permitsPushMergeDeployPublish: false as const,
    permitsSubagents: false as const,
    tranches,
    approval: { approverId: 'fixture', authorityRecord: 'sr06-authority', frozenDigest: '' },
  };
  value.approval.frozenDigest = frozenDigest(value);
  return value;
}

test('SR-06 end-to-end recovery gates restart and preserves rollback boundary', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'gacm-sr06-e2e-'));
  try {
    const q = plan();
    const store = new JsonBatchStateStore(path.join(root, 'state'));
    const candidate: Candidate = {
      workspaceId: path.join(root, 'candidate'),
      sourceSha: q.startSha,
      changeDigest: hex('d'),
      changedPaths: ['src/candidate.ts'],
    };
    const receipt: ExecutionReceipt = {
      runId: 'sr06-end-to-end-T1-1',
      candidate,
      model: q.model,
      effort: q.reasoningEffort,
      status: 'EXECUTED',
    };
    let executions = 0;
    let verifications = 0;
    let approvals = 0;
    let preflights = 0;
    let restartPreflightSawReceipt = false;
    let failRestartPreflight = false;
    const adapters: BatchAdapters = {
      verifyApproval: async (p, digest) => {
        approvals++;
        return { status: 'PASS', authorityId: p.approval.authorityRecord, digest };
      },
      preflight: async (_p, state) => {
        preflights++;
        if (state.inFlight?.receipt?.candidate.changeDigest === candidate.changeDigest &&
            state.lastCandidate?.changeDigest === candidate.changeDigest) {
          restartPreflightSawReceipt = true;
          if (failRestartPreflight) throw new Error('fixture preflight denied');
        }
      },
      execute: async (p, t) => {
        executions++;
        return { ...receipt, runId: `${p.batchId}-${t.id}-1` };
      },
      verifyCandidateScope: async () => undefined,
      verify: async (_p, t, r) => {
        verifications++;
        if (verifications === 1) throw new Error('recoverable verifier interruption');
        return {
          status: 'PASS', issuerRole: 'INDEPENDENT_VERIFIER', runId: r.runId,
          changeDigest: r.candidate.changeDigest, contractDigest: hex(t.id === 'T1' ? 'a' : 'b'), evidenceRefs: ['receipt'],
          objectiveId: q.originalObjective, receiptObjectiveId: q.originalObjective,
          receiptCandidateDigest: r.candidate.changeDigest, authorityCurrent: true, receiptValid: true,
          criteria: { T1: 'PASS' },
        };
      },
      revalidateAccepted: async (_p, s, c) => ({
        status: 'PASS', issuerRole: 'INDEPENDENT_VERIFIER', candidateChangeDigest: c.changeDigest,
        acceptedTrancheIds: s.accepted.map((x) => x.trancheId), evidenceRefs: ['recheck'],
      }),
      reconcileExecutionEffect: async () => 'UNKNOWN',
    };

    const first = await new BatchCoordinator(adapters, store).run(q);
    assert.equal(first.phase, 'HOLD');
    assert.match(first.reason ?? '', /^VERIFICATION_INTERRUPTED:/);
    assert.equal(executions, 1);

    failRestartPreflight = true;
    const held = await new BatchCoordinator(adapters, store).run(q);
    assert.equal(held.phase, 'HOLD');
    assert.match(held.reason ?? '', /^VERIFICATION_RESTART_PREFLIGHT_FAILED:/);
    assert.equal(executions, 1);
    assert.equal(restartPreflightSawReceipt, true);

    failRestartPreflight = false;
    const completed = await new BatchCoordinator(adapters, store).run(q);
    assert.equal(completed.phase, 'COMPLETE');
    assert.equal(executions, 2);
    assert.equal(verifications, 3);
    assert.ok(approvals >= 4);
    assert.ok(preflights >= 3);
    assert.deepEqual(completed.accepted.map((x) => x.trancheId), ['T1', 'T2']);
    assert.equal(completed.accepted[0]?.changeDigest, candidate.changeDigest);

    const persisted = JSON.parse(await readFile(path.join(root, 'state', `${q.batchId}.json`), 'utf8')) as Record<string, unknown>;
    assert.equal(persisted.phase, 'COMPLETE');
    assert.equal(persisted.inFlight, null);

    const unknown = structuredClone(q);
    unknown.batchId = 'sr06-unknown-effect';
    unknown.approval.frozenDigest = frozenDigest(unknown);
    const unknownStore = new JsonBatchStateStore(path.join(root, 'unknown-state'));
    await unknownStore.save({
      schema: 'GACM_SEQUENTIAL_BATCH_STATE_V1', batchId: unknown.batchId,
      frozenDigest: unknown.approval.frozenDigest, phase: 'PENDING', trancheIndex: 0,
      attempts: { T1: 1 }, familyAttempts: {}, executionCount: 1,
      startedAt: new Date().toISOString(), reservedSpendUsd: 0, actualSpendUsd: 0,
      inFlight: { trancheId: 'T1', operationId: 'unknown-effect-operation' },
      accepted: [], lastCandidate: null, intents: [], outcomes: [],
    });
    const unknownState = await new BatchCoordinator({ ...adapters,
      reconcileExecutionEffect: async () => 'UNKNOWN',
    }, unknownStore).run(unknown);
    assert.equal(unknownState.phase, 'HOLD');
    assert.equal(unknownState.reason, 'EXECUTOR_EFFECT_RECONCILIATION_UNRESOLVED');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
