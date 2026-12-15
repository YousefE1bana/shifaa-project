import postgres, { type TransactionSql } from 'postgres';

import {
  Feature012CommitUncertain,
  Feature012Coordinator,
  type Feature012Receipt,
} from '../../modules/feature-012/coordinator.js';
import type { Feature012PayloadProtection } from '../../modules/feature-012/protection.js';
import type { ServerVerifiedNativeContext } from '../../modules/feature-012/native-authority.js';
import { ApiPolicyError } from '../../modules/identity-onboarding/errors.js';
import { retainSourceCapture, retainSourceWriter } from './feature-012-source-fence.js';
import type { PostgresIdentityContinuityService } from './identity-continuity-service.js';
import type { PostgresIdentityRepository } from './identity-repository.js';
import type { LockedFeature012Idempotency, PostgresIdempotencyStore } from './idempotency-store.js';

type SourceScope = Parameters<Awaited<ReturnType<typeof retainSourceWriter>>['lockGeneration']>[0];
type ReceiptDocument = Omit<Feature012Receipt, 'body'> & {
  idempotencyId: string;
  requestHash: string;
  body: string;
};
type ReceiptEnvelope = {
  version: number;
  contractId: string;
  keyRef: string;
  nonce: string;
  ciphertext: string;
  authTag: string;
};

function missingReceipt(): ApiPolicyError {
  return new ApiPolicyError('vendor-unavailable', 503, 'The protected receipt is unavailable.');
}

function receiptField(resourceId: string, resourceVersion: number) {
  return {
    field: 'canonical_receipt',
    resourceId,
    resourceVersion,
    retentionClass: 'CLINICAL_RECORD' as const,
  };
}

function validateResponse(receipt: Omit<Feature012Receipt, 'body'>): void {
  if (
    !Number.isInteger(receipt.status) ||
    receipt.status < 200 ||
    receipt.status > 299 ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(receipt.requestId) ||
    (receipt.language !== 'ar-EG' && receipt.language !== 'en-EG') ||
    (receipt.etag !== undefined && !/^"[\x21\x23-\x7e]{1,192}"$/.test(receipt.etag))
  )
    throw missingReceipt();
}

function seal(
  protection: Feature012PayloadProtection,
  lock: LockedFeature012Idempotency,
  receipt: Feature012Receipt,
): ReceiptEnvelope {
  validateResponse(receipt);
  const document: ReceiptDocument = {
    ...receipt,
    body: Buffer.from(receipt.body).toString('base64'),
    idempotencyId: lock.id,
    requestHash: lock.requestHash,
  };
  const plaintext = Buffer.from(JSON.stringify(document), 'utf8');
  let envelope;
  try {
    envelope = protection.seal(receiptField(receipt.targetId, receipt.targetVersion), plaintext);
  } finally {
    plaintext.fill(0);
  }
  return {
    version: receipt.targetVersion,
    contractId: envelope.contractId,
    keyRef: envelope.keyRef,
    nonce: Buffer.from(envelope.nonce).toString('base64url'),
    ciphertext: Buffer.from(envelope.ciphertext).toString('base64url'),
    authTag: Buffer.from(envelope.authTag).toString('base64url'),
  };
}

function open(
  protection: Feature012PayloadProtection,
  lock: LockedFeature012Idempotency,
): Feature012Receipt {
  if (
    lock.state !== 'completed' ||
    !lock.targetId ||
    typeof lock.envelope !== 'object' ||
    !lock.envelope
  ) {
    throw missingReceipt();
  }
  try {
    const { version, contractId, keyRef, nonce, ciphertext, authTag } =
      lock.envelope as ReceiptEnvelope;
    const plaintext = protection.open(receiptField(lock.targetId, version), {
      contractId,
      keyRef,
      nonce: Buffer.from(nonce, 'base64url'),
      ciphertext: Buffer.from(ciphertext, 'base64url'),
      authTag: Buffer.from(authTag, 'base64url'),
    });
    let document: ReceiptDocument;
    try {
      document = JSON.parse(Buffer.from(plaintext).toString('utf8')) as ReceiptDocument;
    } finally {
      plaintext.fill(0);
    }
    if (
      document.idempotencyId !== lock.id ||
      document.requestHash !== lock.requestHash ||
      document.targetId !== lock.targetId ||
      document.targetVersion !== version ||
      document.status !== lock.status ||
      typeof document.body !== 'string' ||
      !document.binding
    )
      throw missingReceipt();
    const { idempotencyId: _id, requestHash: _hash, body, ...receipt } = document;
    validateResponse(receipt);
    return { ...receipt, body: new Uint8Array(Buffer.from(body, 'base64')) };
  } catch {
    throw missingReceipt();
  }
}

function confirmedRetryableAbort(error: unknown): boolean {
  return (
    error instanceof postgres.PostgresError && (error.code === '40P01' || error.code === '40001')
  );
}

function commitMayHaveSucceeded(error: unknown): boolean {
  if (!(error instanceof postgres.PostgresError)) return true;
  return error.code.startsWith('08') || error.code === '40003' || error.severity !== 'ERROR';
}

function transactionUnavailable(error: unknown): boolean {
  if (error instanceof postgres.PostgresError) {
    return error.code.startsWith('08') || ['55P03', '57014', '25P04'].includes(error.code);
  }
  return (
    error instanceof Error &&
    'code' in error &&
    ['CONNECTION_CLOSED', 'CONNECTION_DESTROYED', 'CONNECTION_ENDED', 'CONNECT_TIMEOUT'].some(
      (code) => code === error.code,
    )
  );
}

function statementBudget(remainingMs: number): string {
  // Cancel active SQL early enough for PostgreSQL to acknowledge a rollback
  // before the hard transaction timeout closes the connection.
  return String(Math.max(1, remainingMs - 150));
}

async function requireOutermostTransaction(repository: PostgresIdentityRepository): Promise<void> {
  // The scope probe does no SQL. Its callback cannot fail.
  const nested = await repository.withExistingRawTransaction(async () => true).catch(() => false);
  if (nested) throw new Error('The operation requires an outermost transaction');
}

async function retainWorkforce(
  tx: TransactionSql,
  continuity: PostgresIdentityContinuityService,
  context: ServerVerifiedNativeContext,
  role: 'CLN' | 'PHA',
): Promise<void> {
  await tx`select set_config('shifaa.person_id', ${context.personId}, true),
                  set_config('shifaa.principal', ${context.subjectId}, true),
                  set_config('shifaa.session_id', ${context.sessionId}, true),
                  set_config('shifaa.actor_role', ${role}, true),
                  set_config('shifaa.aal', ${String(context.aal)}, true),
                  set_config('shifaa.purposes', ${context.purpose}, true),
                  set_config('shifaa.facility_id', ${context.facilityId ?? ''}, true),
                  set_config('shifaa.case_id', ${context.caseId ?? ''}, true),
                  set_config('shifaa.action', ${context.action}, true)`;
  await continuity.retain(tx, context, 'workforce_sensitive');
}

export function postgresFeature012WorkforceRead(
  repository: PostgresIdentityRepository,
  continuity: PostgresIdentityContinuityService,
  role: 'CLN' | 'PHA',
) {
  return async <T>(
    context: ServerVerifiedNativeContext,
    read: (tx: TransactionSql) => Promise<T>,
  ): Promise<T> => {
    await requireOutermostTransaction(repository);
    try {
      return await repository.withRawTransaction(() =>
        continuity.withNativeAuthorityTransaction(async (tx) => {
          await tx`set transaction isolation level read committed`;
          await tx`select set_config('transaction_timeout', '5000', true),
                          set_config('statement_timeout', ${statementBudget(5_000)}, true),
                          set_config('lock_timeout', '2000', true)`;
          await retainSourceCapture(tx, context);
          await retainWorkforce(tx, continuity, context, role);
          const response = await read(tx);
          await continuity.retain(tx, context, 'workforce_sensitive');
          return response;
        }),
      );
    } catch (error) {
      if (error instanceof postgres.PostgresError && error.code === '42501') {
        throw new ApiPolicyError('access-denied', 403, 'Current authority is required.');
      }
      if (
        transactionUnavailable(error) ||
        (error instanceof postgres.PostgresError && error.code === '55000')
      ) {
        throw new ApiPolicyError(
          'vendor-unavailable',
          503,
          'The required current state is unavailable.',
        );
      }
      throw error;
    }
  };
}

export function createPostgresFeature012Coordinator<
  Source extends SourceScope = SourceScope,
>(input: {
  repository: PostgresIdentityRepository;
  continuity: PostgresIdentityContinuityService;
  idempotency: PostgresIdempotencyStore;
  protection: Feature012PayloadProtection;
  // The trusted use case selects its role. Local authority is checked separately.
  role: 'CLN' | 'PHA';
}): Feature012Coordinator<TransactionSql, Source, LockedFeature012Idempotency> {
  const { repository, continuity, idempotency, protection, role } = input;
  return new Feature012Coordinator<TransactionSql, Source, LockedFeature012Idempotency>({
    async begin<T>(work: (tx: TransactionSql) => Promise<T>, remaining: () => number): Promise<T> {
      await requireOutermostTransaction(repository);
      let callbackCompleted = false;
      try {
        // The native transaction guard also rejects an inherited, expired
        // repository scope before the first SQL statement in the callback.
        return await repository.withRawTransaction(() =>
          continuity.withNativeAuthorityTransaction(async (tx) => {
            remaining();
            await tx`set transaction isolation level read committed`;
            const budget = remaining();
            await tx`select set_config('transaction_timeout', ${String(budget)}, true),
                            set_config('statement_timeout', ${statementBudget(budget)}, true),
                            set_config('lock_timeout', ${String(Math.min(2_000, budget))}, true)`;
            const receipt = await work(tx);
            remaining();
            callbackCompleted = true;
            return receipt;
          }),
        );
      } catch (error) {
        if (callbackCompleted && commitMayHaveSucceeded(error))
          throw new Feature012CommitUncertain();
        if (error instanceof postgres.PostgresError && error.code === '42501') {
          throw new ApiPolicyError('access-denied', 403, 'Current authority is required.');
        }
        if (
          transactionUnavailable(error) ||
          (error instanceof postgres.PostgresError && error.code === '55000')
        ) {
          throw new ApiPolicyError(
            'vendor-unavailable',
            503,
            'The required current state is unavailable.',
          );
        }
        throw error;
      }
    },
    isConfirmedRetryableAbort: confirmedRetryableAbort,
    async limitStatement(tx, remainingMs) {
      await tx`select set_config('statement_timeout', ${statementBudget(remainingMs)}, true)`;
    },
    retainAdmission: retainSourceWriter,
    retainNative: (tx, context) => retainWorkforce(tx, continuity, context, role),
    async databaseTime(tx) {
      const [row] = await tx<{ actionAt: string }[]>`select clock_timestamp()::text as "actionAt"`;
      if (!row) throw missingReceipt();
      return row.actionAt;
    },
    async lockIdempotency(tx, scope, mode) {
      const lock = await idempotency.lockFeature012(tx, scope, mode);
      return lock ? { lock, completed: lock.state === 'completed' } : undefined;
    },
    checkRequest: (lock, scope) => idempotency.checkFeature012Request(lock, scope),
    openReceipt: (lock) => open(protection, lock),
    complete(tx, lock, receipt) {
      return idempotency.completeFeature012(
        tx,
        lock,
        receipt.targetId,
        receipt.status,
        seal(protection, lock, receipt),
      );
    },
  });
}
