import { connect } from 'node:net';
import { randomUUID } from 'node:crypto';

type Context = 'W-M' | 'W-NA' | 'N';
type ScenarioRequest = {
  actor: 'prescriber' | 'reviewer' | 'otherReviewer' | 'prescriberSecondAccount';
  action:
    | 'acknowledge'
    | 'request'
    | 'discover'
    | 'detail'
    | 'claim'
    | 'release_own'
    | 'takeover'
    | 'decide';
  patch?: Record<string, unknown>;
  omit?: readonly string[];
  key?: string;
};

type ReviewReadback = {
  requestVersion: number;
  assignmentVersion: number;
  laneState: 'pending' | 'approved' | 'rejected';
  currentAssignmentRef: string | null;
  assignment: {
    ref: string;
    claimedAt: string;
    leaseExpiresAt: string;
    releasedAt: string | null;
  };
  decision: {
    ref: string;
    evidenceRevision: string;
    signatureEvidenceRef: string;
    signatureDigest: string;
  } | null;
};
type Effects = {
  requests: number;
  assignments: number;
  decisions: number;
  acknowledgements: number;
  reviewSignatures: number;
  prescriptionSignatures: number;
  audit: number;
  outbox: number;
  receipts: number;
};

function invoke<T>(method: string, payload?: unknown): Promise<T> {
  const port = Number(process.env['F012_T036_ROUTE_RPC_PORT']);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('T036 route scenario RPC is unavailable outside admitted mode');
  }
  return new Promise((resolve, reject) => {
    const socket = connect({ host: '127.0.0.1', port });
    const id = randomUUID();
    let buffer = '';
    socket.once('connect', () => {
      socket.write(JSON.stringify({ id, method, payload }) + '\n');
    });
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      const end = buffer.indexOf('\n');
      if (end < 0) return;
      const response = JSON.parse(buffer.slice(0, end)) as {
        id: string;
        value?: T;
        error?: string;
      };
      socket.end();
      if (response.id !== id) return reject(new Error('T036 route scenario response mismatch'));
      if (response.error) return reject(new Error(response.error));
      resolve(response.value as T);
    });
    socket.once('error', reject);
  });
}

export function createAdmittedReviewScenario() {
  const admittedContext = process.env['F012_T036_CONTEXT'];
  return {
    async prepare(
      context: Context,
      options?: { requestTtlMs?: number; includeSecondAccount?: boolean },
    ) {
      if (context !== admittedContext) {
        throw new Error('T036 scenario context does not match the admitted fixture');
      }
      await invoke('prepare', { context, ...options });
    },
    async invoke(input: ScenarioRequest) {
      const response = await invoke<{
        status: number;
        headers: Record<string, string>;
        body: unknown;
      }>('invoke', input);
      return {
        status: response.status,
        headers: { get: (name: string) => response.headers[name.toLowerCase()] ?? null },
        json: async () => response.body,
      };
    },
    effects: () => invoke<Effects>('effects'),
    request: () => invoke<{ createdAt: string; expiresAt: string; state: string }>('request'),
    reviewReadback: () => invoke<ReviewReadback>('reviewReadback'),
    setActionClock: (boundary: 'requestExpiry' | 'assignmentExpiry') =>
      invoke<void>('setActionClock', { boundary }),
    setNativeFactorAge: (milliseconds: number) =>
      invoke<void>('setNativeFactorAge', { milliseconds }),
    invalidateEvidence: () => invoke<void>('invalidateEvidence'),
    revokeHolder: () => invoke<void>('revokeHolder'),
  };
}
