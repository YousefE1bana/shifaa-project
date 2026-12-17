// F012 synthetic mechanism v1 only. This is not a facility policy or a clinical deadline.
const VIRTUAL_WINDOW_MS = 60_000;

type Lane = 'pending' | 'approved' | 'rejected';
type Window = 'unstarted' | 'active' | 'expired' | 'invalid';

export type EmergencyClock = Readonly<{ version: number; startedAt: number; endsAt: number }>;

/**
 * Trusted server snapshot at one validation point, not a request DTO. Person keys
 * identify underlying people, not accounts. Current proof includes scope, AAL2,
 * evidence and the applicable held assignment/designation, not a cached approval.
 * A null reviewer person means a pending lane with no bound holder; a current
 * holder or any recorded decision always has a real person binding. All instants
 * are in milliseconds; actionAt and virtualNow are independent.
 */
export type EmergencyState = Readonly<{
  request: 'live' | 'terminal-invalid';
  pharmacist: Lane;
  secondPhysician: Lane;
  signed: boolean;
  attendingPerson: string;
  pharmacistPerson: string | null;
  physicianPerson: string | null;
  attendingCurrent: boolean;
  physicianCurrent: boolean;
  pharmacistCurrent: boolean;
  evidenceCurrent: boolean;
  obligation: 'pending' | 'reviewed' | 'missing' | 'blocked_unreviewed';
  requestExpiresAt: number;
  actionAt: number;
  virtualNow: number;
  clock: EmergencyClock | null;
}>;

export type EmergencyGate = Readonly<{
  window: Window;
  maySignSeparately: boolean;
  mayReviewPharmacist: boolean;
  mayStartOnPhysicianApproval: boolean;
}>;

function windowState({ clock, secondPhysician, signed, virtualNow }: EmergencyState): Window {
  if (clock === null) {
    return secondPhysician === 'approved' || signed ? 'invalid' : 'unstarted';
  }
  if (
    secondPhysician !== 'approved' ||
    clock?.version !== 1 ||
    !Number.isSafeInteger(clock.startedAt) ||
    !Number.isSafeInteger(clock.endsAt) ||
    clock.endsAt - clock.startedAt !== VIRTUAL_WINDOW_MS ||
    !Number.isSafeInteger(virtualNow) ||
    virtualNow < clock.startedAt
  ) {
    return 'invalid';
  }
  return virtualNow < clock.endsAt ? 'active' : 'expired';
}

function knownPerson(person: unknown): person is string {
  return typeof person === 'string' && person.length > 0 && person.trim() === person;
}

function boundLanePerson(person: string | null, lane: Lane, current: boolean): boolean {
  return person === null ? lane === 'pending' && current === false : knownPerson(person);
}

function independentPeople(state: EmergencyState): boolean {
  const { attendingPerson, physicianPerson, pharmacistPerson } = state;
  if (
    !knownPerson(attendingPerson) ||
    !boundLanePerson(physicianPerson, state.secondPhysician, state.physicianCurrent) ||
    !boundLanePerson(pharmacistPerson, state.pharmacist, state.pharmacistCurrent)
  ) {
    return false;
  }
  const people = [attendingPerson, physicianPerson, pharmacistPerson].filter(
    (person) => person !== null,
  );
  return new Set(people.map((person) => person.toLowerCase())).size === people.length;
}

function currentRequest(state: EmergencyState): boolean {
  return (
    state.request === 'live' &&
    Number.isSafeInteger(state.actionAt) &&
    Number.isSafeInteger(state.requestExpiresAt) &&
    state.actionAt < state.requestExpiresAt &&
    state.attendingCurrent === true &&
    state.evidenceCurrent === true &&
    independentPeople(state)
  );
}

// Pending work is not an approval: it needs its own current holder to decide,
// not to keep the other lane pending or to stand in for an approved binding.
function coherentLanes(state: EmergencyState): boolean {
  const physician =
    state.secondPhysician === 'pending' ||
    (state.secondPhysician === 'approved' && state.physicianCurrent === true);
  const pharmacist =
    (state.pharmacist === 'pending' && state.obligation === 'pending') ||
    (state.pharmacist === 'approved' &&
      state.obligation === 'reviewed' &&
      state.pharmacistCurrent === true);
  return physician && pharmacist;
}

/** Q2 action gates only. Never sign, reopen a lane, infer delivery or rewrite prior effects. */
export function evaluateEmergencyPolicy(state: EmergencyState): EmergencyGate {
  const window = windowState(state);
  if (
    window === 'invalid' ||
    !currentRequest(state) ||
    !coherentLanes(state) ||
    typeof state.signed !== 'boolean' ||
    typeof state.physicianCurrent !== 'boolean' ||
    typeof state.pharmacistCurrent !== 'boolean'
  ) {
    return {
      window,
      maySignSeparately: false,
      mayReviewPharmacist: false,
      mayStartOnPhysicianApproval: false,
    };
  }

  return {
    window,
    mayStartOnPhysicianApproval:
      window === 'unstarted' &&
      state.secondPhysician === 'pending' &&
      state.physicianCurrent &&
      Number.isSafeInteger(state.virtualNow) &&
      Number.isSafeInteger(state.virtualNow + VIRTUAL_WINDOW_MS),
    mayReviewPharmacist: state.pharmacist === 'pending' && state.pharmacistCurrent,
    maySignSeparately:
      !state.signed &&
      state.secondPhysician === 'approved' &&
      (window === 'active' || (window === 'expired' && state.pharmacist === 'approved')),
  };
}

/** Candidate for the atomic first physician approval only. Replays use the persisted clock. */
export function firstEmergencyClockOnApproval(state: EmergencyState): EmergencyClock | null {
  if (!evaluateEmergencyPolicy(state).mayStartOnPhysicianApproval) return null;
  const startedAt = state.virtualNow;
  return Object.freeze({ version: 1, startedAt, endsAt: startedAt + VIRTUAL_WINDOW_MS });
}
