export interface PreparedEnrollment<Result> {
  enrollmentId: string;
  requestBinding: string;
  subjectId: string;
  sessionId: string;
  personId: string;
  restriction: 'mfa_enrollment_only' | null;
  markerExpiresAtMs: number;
  tokenExpiresAt: number;
  result: Result;
}

export interface EnrollmentMarker<Result> {
  enrollmentId: string;
  expiresAtMs: number;
  prepared?: PreparedEnrollment<Result>;
}

type EnrollmentFailure = 'unavailable' | 'expired' | 'changed' | 'session';
type MarkerPort<Result> = {
  load(): Promise<EnrollmentMarker<Result> | undefined>;
  now(): number;
  deny(failure: EnrollmentFailure): never;
};

function requireLive<Result>(
  port: MarkerPort<Result>,
  marker: EnrollmentMarker<Result> | undefined,
  enrollmentId: string,
): EnrollmentMarker<Result> {
  if (!marker || marker.enrollmentId !== enrollmentId) return port.deny('unavailable');
  if (!Number.isFinite(marker.expiresAtMs) || port.now() >= marker.expiresAtMs)
    return port.deny('expired');
  return marker;
}

// Call while holding the predecessor factor serialization lock. The sealed
// marker is the durable handoff if recording the original receipt is interrupted.
export async function prepareEnrollment<Result>(
  port: MarkerPort<Result> & {
    save(marker: EnrollmentMarker<Result>): Promise<void>;
    verify(): Promise<
      Omit<PreparedEnrollment<Result>, 'enrollmentId' | 'requestBinding' | 'markerExpiresAtMs'>
    >;
  },
  enrollmentId: string,
  requestBinding: string,
): Promise<PreparedEnrollment<Result>> {
  const marker = requireLive(port, await port.load(), enrollmentId);
  if (marker.prepared) {
    if (marker.prepared.requestBinding !== requestBinding) return port.deny('changed');
    return marker.prepared;
  }
  const result = await port.verify();
  const prepared = {
    ...result,
    enrollmentId,
    requestBinding,
    markerExpiresAtMs: marker.expiresAtMs,
  };
  await port.save({ ...marker, prepared });
  return prepared;
}

// Caller owns admission, the original receipt and factor serialization on
// the same guarded local transaction. Every port operation here is local.
export async function commitEnrollment<Result>(
  port: MarkerPort<Result> & {
    current(prepared: PreparedEnrollment<Result>): Promise<boolean>;
    apply(prepared: PreparedEnrollment<Result>): Promise<void>;
  },
  prepared: PreparedEnrollment<Result>,
  requestBinding: string,
): Promise<Result> {
  if (prepared.requestBinding !== requestBinding) return port.deny('changed');
  const marker = requireLive(port, await port.load(), prepared.enrollmentId);
  if (
    marker.expiresAtMs !== prepared.markerExpiresAtMs ||
    marker.prepared?.requestBinding !== requestBinding ||
    marker.prepared?.sessionId !== prepared.sessionId ||
    marker.prepared?.subjectId !== prepared.subjectId
  )
    return port.deny('changed');
  // The marker and prepared receipt are separately sealed. The matching
  // marker supplies the canonical prepared data for effects and response.
  const bound = marker.prepared;
  if (!(await port.current(bound))) return port.deny('session');
  const now = port.now();
  if (now >= marker.expiresAtMs) return port.deny('expired');
  if (!Number.isFinite(bound.tokenExpiresAt) || now >= bound.tokenExpiresAt * 1_000)
    return port.deny('session');
  await port.apply(bound);
  return bound.result;
}
