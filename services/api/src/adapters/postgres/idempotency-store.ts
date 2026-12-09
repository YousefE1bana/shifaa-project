import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { JSONValue, TransactionSql } from 'postgres';

import { ApiPolicyError } from '../../modules/identity-onboarding/errors.js';
import type { Feature012IdempotencyScope } from '../../modules/feature-012/coordinator.js';
import {
  hashRequest,
  idempotencyPrincipalType,
  idempotencyScopeHash,
  type IdempotencyRequest,
  type IdempotencyStore,
  type StoredHttpResult,
} from '../../platform/idempotency.js';
import { PostgresIdentityRepository } from './identity-repository.js';

const GUARDED_PREPARED_ROUTES: ReadonlySet<string> = new Set([
  '/v1/auth/recovery/:caseId/complete',
  '/v1/auth/register',
  '/v1/auth/mfa/enroll/verify',
]);

interface ProtectedEnvelope {
  encoding: 'aes-256-gcm-v1';
  nonce: string;
  tag: string;
  ciphertext: string;
}

interface IdempotencyRow {
  id: string;
  request_hash: string;
  state: 'processing' | 'completed' | 'failed';
  response_status: number | null;
  response_headers: unknown;
  response_body: unknown;
  resource_type: string | null;
}

export interface LockedFeature012Idempotency {
  readonly tx: TransactionSql;
  readonly id: string;
  readonly principalHash: string;
  readonly requestHash: string;
  readonly inserted: boolean;
  readonly state: IdempotencyRow['state'];
  readonly targetId: string | null;
  readonly status: number | null;
  readonly envelope: unknown;
}

const feature012ReceiptType = 'f012-canonical-receipt';

export class PostgresIdempotencyStore implements IdempotencyStore {
  public constructor(
    private readonly repository: PostgresIdentityRepository,
    private readonly responseEncryptionKey: Uint8Array,
    private readonly now: () => Date = () => new Date(),
  ) {}

  private protect(value: unknown) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.responseEncryptionKey, nonce);
    const payload =
      value instanceof Uint8Array
        ? { kind: 'bytes', value: Buffer.from(value).toString('base64') }
        : { kind: 'json', value };
    const ciphertext = Buffer.concat([
      cipher.update(JSON.stringify(payload), 'utf8'),
      cipher.final(),
    ]);
    return {
      encoding: 'aes-256-gcm-v1',
      nonce: nonce.toString('base64url'),
      tag: cipher.getAuthTag().toString('base64url'),
      ciphertext: ciphertext.toString('base64url'),
    };
  }

  private unprotect<T>(value: unknown): T {
    if (!value || typeof value !== 'object')
      throw new Error('Stored idempotency response is not a protected envelope.');
    const candidate = value as Partial<ProtectedEnvelope>;
    if (
      candidate.encoding !== 'aes-256-gcm-v1' ||
      typeof candidate.nonce !== 'string' ||
      typeof candidate.tag !== 'string' ||
      typeof candidate.ciphertext !== 'string'
    ) {
      throw new Error('Stored idempotency response is not a protected envelope.');
    }
    const envelope = candidate as ProtectedEnvelope;
    const decipher = createDecipheriv(
      'aes-256-gcm',
      this.responseEncryptionKey,
      Buffer.from(envelope.nonce, 'base64url'),
    );
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64url'));
    const decoded: unknown = JSON.parse(
      Buffer.concat([
        decipher.update(Buffer.from(envelope.ciphertext, 'base64url')),
        decipher.final(),
      ]).toString('utf8'),
    );
    if (decoded && typeof decoded === 'object') {
      const payload = decoded as Record<string, unknown>;
      if (payload['kind'] === 'bytes' && typeof payload['value'] === 'string') {
        return new Uint8Array(Buffer.from(payload['value'], 'base64')) as T;
      }
      if (payload['kind'] === 'json') return payload['value'] as T;
    }
    return decoded as T;
  }

  private completedResult<T>(record: IdempotencyRow): StoredHttpResult<T> {
    if (record.state !== 'completed' || typeof record.response_status !== 'number') {
      throw new Error('Completed idempotency result is incomplete.');
    }
    return {
      status: record.response_status,
      headers: this.unprotectHeaders(record.response_headers),
      body: this.unprotect<T>(record.response_body),
    };
  }

  private unprotectHeaders(value: unknown): Readonly<Record<string, string | string[]>> {
    if (!value) return {};
    if (typeof value === 'object' && (value as Partial<ProtectedEnvelope>).encoding) {
      return this.unprotect<Record<string, string | string[]>>(value);
    }
    return value as Record<string, string | string[]>;
  }

  // Rank one of an already admitted transaction. No generic expiry sweep, nested
  // transaction, transient staging, or cached authorization applies to this path.
  public async lockFeature012(
    tx: TransactionSql,
    input: Feature012IdempotencyScope,
    mode: 'execute' | 'reconcile',
  ): Promise<LockedFeature012Idempotency | undefined> {
    const scope = {
      principalHash: idempotencyScopeHash('principal', input.actor),
      method: input.method,
      routeTemplate: input.route,
      keyHash: idempotencyScopeHash('f012-key', JSON.stringify([input.resourceId, input.key])),
    };
    await tx`select set_config('shifaa.principal_hash',${scope.principalHash},true)`;
    let inserted = false;
    if (mode === 'execute') {
      const rows = await tx`
        insert into platform.idempotency_records
          (principal_type, principal_hash, method, route_template, key_hash,
           request_hash, state, resource_type, expires_at)
        values (${idempotencyPrincipalType}, ${scope.principalHash}, ${scope.method},
                ${scope.routeTemplate}, ${scope.keyHash}, ${input.requestHash}, 'processing',
                ${feature012ReceiptType}, 'infinity'::timestamptz)
        on conflict (principal_type, principal_hash, method, route_template, key_hash) do nothing
        returning id`;
      inserted = rows.length === 1;
    }
    const [row] = await tx<(IdempotencyRow & { resource_id: string | null })[]>`
      select id, request_hash, state, response_status, response_body, resource_type, resource_id
      from platform.idempotency_records
      where principal_type=${idempotencyPrincipalType} and principal_hash=${scope.principalHash}
        and method=${scope.method} and route_template=${scope.routeTemplate} and key_hash=${scope.keyHash}
      for update`;
    if (!row && mode === 'reconcile') return undefined;
    if (row?.resource_type !== feature012ReceiptType) {
      throw new ApiPolicyError('vendor-unavailable', 503, 'The protected receipt is unavailable.');
    }
    await tx`select set_config('shifaa.f012_reservation_id',${row.id},true)`;
    return {
      tx,
      id: row.id,
      principalHash: scope.principalHash,
      requestHash: row.request_hash,
      inserted,
      state: row.state,
      targetId: row.resource_id,
      status: row.response_status,
      envelope: row.response_body,
    };
  }

  public checkFeature012Request(
    lock: LockedFeature012Idempotency,
    input: Feature012IdempotencyScope,
  ): void {
    if (lock.requestHash !== input.requestHash) {
      throw new ApiPolicyError(
        'idempotency-key-reused',
        409,
        'Use a new Idempotency-Key when the request changes.',
      );
    }
    if (lock.state !== 'completed' && !lock.inserted) {
      throw new ApiPolicyError(
        'idempotency-in-progress',
        409,
        'The original request is still processing.',
      );
    }
  }

  public async completeFeature012(
    tx: TransactionSql,
    lock: LockedFeature012Idempotency,
    targetId: string,
    status: number,
    envelope: JSONValue,
  ): Promise<void> {
    if (lock.tx !== tx || !lock.inserted || lock.state !== 'processing') {
      throw new Error('F012 receipt requires its original transaction and reservation');
    }
    await tx`select set_config('shifaa.principal_hash',${lock.principalHash},true)`;
    const completed = await tx`
      update platform.idempotency_records
      set state='completed', resource_id=${targetId}::uuid, response_status=${status},
          response_body=${tx.json(envelope)}, updated_at=clock_timestamp()
      where id=${lock.id}::uuid and state='processing'
        and request_hash=${lock.requestHash} and resource_type=${feature012ReceiptType}
      returning id`;
    if (completed.length !== 1) {
      throw new ApiPolicyError(
        'vendor-unavailable',
        503,
        'The protected receipt could not be recorded.',
      );
    }
  }

  public async execute<T, P = undefined>(
    input: IdempotencyRequest<T, P>,
  ): Promise<StoredHttpResult<T>> {
    if (input.prepare && input.authorizeReplay)
      throw new Error('Replay authorization requires the atomic idempotency path.');
    if (input.key.length < 16 || input.key.length > 128) {
      throw new ApiPolicyError(
        'idempotency-key-invalid',
        400,
        'Idempotency-Key must contain between 16 and 128 characters.',
      );
    }
    const requestHash = hashRequest(input.body);
    const scope = persistedScope(input);
    const expiresAt = new Date(
      this.now().getTime() + (input.retentionMs ?? 24 * 60 * 60_000),
    ).toISOString();
    if (input.prepare) {
      if (input.guardAuthority)
        throw new Error('Prepared authority routes require a named guarded completion');
      const reservation = await this.reserve<T, P>(input, scope, requestHash, expiresAt);
      if (reservation.kind === 'result') return reservation.result;
      let prepared: P;
      if (reservation.kind === 'prepared') prepared = reservation.prepared;
      else {
        try {
          prepared = await input.prepare();
          await this.storePrepared(input, scope, requestHash, prepared);
        } catch (error) {
          await this.removeReservation(scope);
          throw error;
        }
      }
      return this.complete(input, scope, requestHash, prepared);
    }
    const commit = async (sql: TransactionSql): Promise<StoredHttpResult<T>> => {
      await sql`select set_config('shifaa.principal_hash',${scope.principalHash},true),set_config('statement_timeout','10000',true),set_config('lock_timeout','5000',true)`;
      await sql`delete from platform.idempotency_records where principal_type=${idempotencyPrincipalType} and principal_hash=${scope.principalHash} and expires_at<=${this.now().toISOString()}::timestamptz`;
      await sql`
        insert into platform.idempotency_records(principal_type,principal_hash,method,route_template,key_hash,request_hash,state,expires_at)
        values(${idempotencyPrincipalType},${scope.principalHash},${input.method.toUpperCase()},${input.route},${scope.keyHash},${requestHash},'processing',${expiresAt}::timestamptz)
        on conflict(principal_type,principal_hash,method,route_template,key_hash) do nothing`;
      const [record] = await sql<IdempotencyRow[]>`
        select * from platform.idempotency_records
        where principal_type=${idempotencyPrincipalType} and principal_hash=${scope.principalHash}
          and method=${input.method.toUpperCase()} and route_template=${input.route} and key_hash=${scope.keyHash}
        for update`;
      if (!record) throw new Error('Idempotency record could not be locked.');
      if (record.request_hash !== requestHash)
        throw new ApiPolicyError(
          'idempotency-key-reused',
          409,
          'Use a new Idempotency-Key when the request changes.',
        );
      if (record.state === 'completed') {
        const replay = this.completedResult<T>(record);
        await input.authorizeReplay?.(replay.body);
        return replay;
      }
      const result = await input.work(undefined as P);
      await sql`
        update platform.idempotency_records set state='completed',response_status=${result.status},
          response_headers=${sql.json(this.protect(result.headers))},response_body=${sql.json(this.protect(result.body))},updated_at=now()
        where id=${record.id}::uuid`;
      return result;
    };
    return input.guardAuthority
      ? this.repository.withAuthorityWriterTransaction(commit)
      : this.repository.withRawTransaction(commit);
  }

  private async reserve<T, P>(
    input: { principal: string; method: string; route: string; key: string },
    scope: PersistedIdempotencyScope,
    requestHash: string,
    expiresAt: string,
  ): Promise<
    | { kind: 'new' }
    | { kind: 'prepared'; prepared: P }
    | { kind: 'result'; result: StoredHttpResult<T> }
  > {
    const inserted = await this.repository.withRawTransaction(async (sql) => {
      await sql`select set_config('shifaa.principal_hash',${scope.principalHash},true)`;
      await sql`delete from platform.idempotency_records where principal_type=${idempotencyPrincipalType} and principal_hash=${scope.principalHash} and expires_at<=${this.now().toISOString()}::timestamptz`;
      const rows = await sql`
        insert into platform.idempotency_records(principal_type,principal_hash,method,route_template,key_hash,request_hash,state,expires_at)
        values(${idempotencyPrincipalType},${scope.principalHash},${input.method.toUpperCase()},${input.route},${scope.keyHash},${requestHash},'processing',${expiresAt}::timestamptz)
        on conflict(principal_type,principal_hash,method,route_template,key_hash) do nothing returning id`;
      return rows.length > 0;
    });
    if (inserted) return { kind: 'new' };
    for (let attempt = 0; attempt < 100; attempt++) {
      const record = await this.repository.withRawTransaction(async (sql) => {
        await sql`select set_config('shifaa.principal_hash',${scope.principalHash},true)`;
        const [row] = await sql<
          IdempotencyRow[]
        >`select * from platform.idempotency_records where principal_type=${idempotencyPrincipalType} and principal_hash=${scope.principalHash} and method=${input.method.toUpperCase()} and route_template=${input.route} and key_hash=${scope.keyHash}`;
        return row;
      });
      if (!record) return this.reserve<T, P>(input, scope, requestHash, expiresAt);
      if (record.request_hash !== requestHash)
        throw new ApiPolicyError(
          'idempotency-key-reused',
          409,
          'Use a new Idempotency-Key when the request changes.',
        );
      if (record.state === 'completed')
        return { kind: 'result', result: this.completedResult<T>(record) };
      if (record.resource_type === 'staged-native-completed' && record.response_body) {
        return { kind: 'prepared', prepared: this.unprotect<P>(record.response_body) };
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new ApiPolicyError(
      'idempotency-in-progress',
      409,
      'The original request is still processing.',
    );
  }

  private async storePrepared<P>(
    input: { principal: string; method: string; route: string; key: string },
    scope: PersistedIdempotencyScope,
    requestHash: string,
    prepared: P,
  ): Promise<void> {
    await this.repository.withRawTransaction(async (sql) => {
      await sql`select set_config('shifaa.principal_hash',${scope.principalHash},true)`;
      const rows = await sql`
        update platform.idempotency_records
        set resource_type='staged-native-completed',response_body=${sql.json(this.protect(prepared))},updated_at=now()
        where principal_type=${idempotencyPrincipalType} and principal_hash=${scope.principalHash}
          and method=${input.method.toUpperCase()} and route_template=${input.route} and key_hash=${scope.keyHash}
          and request_hash=${requestHash} and state='processing'
        returning id`;
      if (rows.length !== 1) throw new Error('Prepared native command checkpoint was lost.');
    });
  }

  private async complete<T, P>(
    input: {
      principal: string;
      method: string;
      route: string;
      key: string;
      work: (prepared: P) => Promise<StoredHttpResult<T>>;
    },
    scope: PersistedIdempotencyScope,
    requestHash: string,
    prepared: P,
  ): Promise<StoredHttpResult<T>> {
    const commit = async (sql: TransactionSql): Promise<StoredHttpResult<T>> => {
      await sql`select set_config('shifaa.principal_hash',${scope.principalHash},true)`;
      const [record] = await sql<
        IdempotencyRow[]
      >`select * from platform.idempotency_records where principal_type=${idempotencyPrincipalType} and principal_hash=${scope.principalHash} and method=${input.method.toUpperCase()} and route_template=${input.route} and key_hash=${scope.keyHash} and request_hash=${requestHash} for update`;
      if (!record) throw new Error('Prepared idempotency reservation was lost.');
      if (record.state === 'completed') return this.completedResult<T>(record);
      const result = await input.work(prepared);
      // The staged work may install a domain actor context on this shared transaction.
      // Restore the idempotency principal before its forced-RLS completion write.
      await sql`select set_config('shifaa.principal_hash',${scope.principalHash},true)`;
      const completed =
        await sql`update platform.idempotency_records set state='completed',resource_type=null,response_status=${result.status},response_headers=${sql.json(this.protect(result.headers))},response_body=${sql.json(this.protect(result.body))},updated_at=now() where id=${record.id}::uuid returning id`;
      if (completed.length !== 1) throw new Error('Prepared idempotency reservation was lost.');
      return result;
    };
    // Native preparation and its sealed checkpoint have already finished.
    // The final receipt must be locked only after rank-zero admission.
    if (scope.method === 'POST' && GUARDED_PREPARED_ROUTES.has(scope.routeTemplate))
      return this.repository.withAuthorityWriterTransaction(commit);
    return this.repository.withRawTransaction(commit);
  }

  private async removeReservation(scope: PersistedIdempotencyScope): Promise<void> {
    await this.repository.withRawTransaction(async (sql) => {
      await sql`select set_config('shifaa.principal_hash',${scope.principalHash},true)`;
      await sql`delete from platform.idempotency_records where principal_type=${idempotencyPrincipalType} and principal_hash=${scope.principalHash} and method=${scope.method} and route_template=${scope.routeTemplate} and key_hash=${scope.keyHash} and state='processing'`;
    });
  }
}

type PersistedIdempotencyScope = {
  principalHash: string;
  method: string;
  routeTemplate: string;
  keyHash: string;
};

function persistedScope(input: {
  principal: string;
  method: string;
  route: string;
  key: string;
}): PersistedIdempotencyScope {
  return {
    principalHash: idempotencyScopeHash('principal', input.principal),
    method: input.method.toUpperCase(),
    routeTemplate: input.route,
    keyHash: idempotencyScopeHash('key', input.key),
  };
}
