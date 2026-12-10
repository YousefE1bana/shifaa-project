export const adapterTestPath = 'services/api/test/feature-012-native-authority.integration.test.ts';
const suiteTitle = 'F012 installed transaction adapter';
const scenarios = ['subject', 'workforce', 'active recovery'];
const titleFor = (scenario) =>
  'applies the installed ' + scenario + ' guard on the active repository transaction';

const outcomes = new Map([
  ['passed', 'PASS'],
  ['failed', 'FAIL'],
  ['skipped', 'SKIPPED'],
  ['pending', 'UNEXECUTED'],
  ['todo', 'UNEXECUTED'],
]);

function counts(cases) {
  const passed = cases.filter((item) => item?.status === 'passed').length;
  const failed = cases.filter((item) => item?.status === 'failed').length;
  const skipped = cases.filter((item) => item?.status === 'skipped').length;
  return {
    executed: passed + failed,
    passed,
    failed,
    skipped,
    incomplete: cases.length - passed - failed - skipped,
  };
}

function isAdapterFile(name) {
  if (typeof name !== 'string') return false;
  const normalized = name.replaceAll('\\', '/');
  return normalized === adapterTestPath || normalized.endsWith('/' + adapterTestPath);
}

function caseIdentity(row) {
  if (
    typeof row?.title !== 'string' ||
    !row.title.trim() ||
    !Array.isArray(row.ancestorTitles) ||
    !row.ancestorTitles.every((ancestor) => typeof ancestor === 'string') ||
    !outcomes.has(row.status)
  )
    return undefined;
  return JSON.stringify([...row.ancestorTitles, row.title]);
}

const isRevision = (value) => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);

export function bindHostedNativeRevision({
  eventName,
  eventRevision,
  eventRef,
  eventPayload,
  revision,
  mergeHead,
}) {
  const pullRequest = eventPayload?.pull_request;
  if (!['pull_request', 'push', 'workflow_dispatch'].includes(eventName))
    return { error: 'UNSUPPORTED_NATIVE_EVENT' };
  if (!isRevision(revision) || revision !== eventRevision)
    return { error: 'INVALID_REVISION_BINDING' };
  if (!eventPayload || typeof eventPayload !== 'object' || Array.isArray(eventPayload))
    return { error: 'INVALID_NATIVE_EVENT_PAYLOAD' };

  if (eventName === 'pull_request') {
    if (
      !Number.isSafeInteger(eventPayload.number) ||
      eventPayload.number < 1 ||
      eventRef !== 'refs/pull/' + eventPayload.number + '/merge' ||
      !isRevision(pullRequest?.head?.sha) ||
      pullRequest.head.sha !== mergeHead
    )
      return { error: 'INVALID_NATIVE_PR_BINDING' };
    return { eventName, eventRevision, revision, pullRequestHead: mergeHead };
  }

  if (Object.hasOwn(eventPayload, 'pull_request') || mergeHead !== undefined)
    return { error: 'UNEXPECTED_NATIVE_PR_IDENTITY' };
  if (eventName === 'push') {
    if (
      eventRef !== 'refs/heads/main' ||
      eventPayload.ref !== eventRef ||
      eventPayload.after !== eventRevision ||
      eventPayload.deleted === true
    )
      return { error: 'INVALID_NATIVE_PUSH_BINDING' };
  } else {
    const ref = typeof eventRef === 'string' && /^refs\/(?:heads|tags)\/(.+)$/.exec(eventRef);
    if (!ref || (eventPayload.ref !== eventRef && eventPayload.ref !== ref[1]))
      return { error: 'INVALID_NATIVE_DISPATCH_BINDING' };
  }
  return { eventName, eventRevision, revision, pullRequestHead: null };
}

// Consumer of Vitest JSON only. A green process alone cannot prove the requested
// installed cases, and no reporter output can establish reviewer independence.
export function summarizeHostedNativeAdapter(report, context) {
  const { exitCode } = context;
  const { error, ...binding } = bindHostedNativeRevision(context);
  const files = report?.testResults;
  const file = Array.isArray(files) && files.length === 1 ? files[0] : undefined;
  const rows =
    isAdapterFile(file?.name) && Array.isArray(file.assertionResults) ? file.assertionResults : [];
  const hosted = rows.filter(
    (item) => Array.isArray(item?.ancestorTitles) && item.ancestorTitles[0] === suiteTitle,
  );
  const adapterCounts = counts(rows);
  const hostedCounts = counts(hosted);
  const identities = rows.map(caseIdentity);
  const reportDiagnostics = [];
  if (!isAdapterFile(file?.name) || !Array.isArray(file?.assertionResults))
    reportDiagnostics.push('MISSING_ADAPTER_RESULTS');
  if (identities.includes(undefined) || new Set(identities).size !== rows.length)
    reportDiagnostics.push('INVALID_OR_DUPLICATE_CASE_IDENTITY');
  if (error) reportDiagnostics.push(error);
  const requiredCases = scenarios.map((scenario) => {
    const matches = hosted.filter(
      (item) => item.ancestorTitles.length === 1 && item.title === titleFor(scenario),
    );
    if (matches.length === 0) return { scenario, status: 'unreported', outcome: 'MISSING' };
    if (matches.length > 1) return { scenario, status: 'duplicate', outcome: 'FAIL' };
    const observed = matches[0].status;
    return {
      scenario,
      status: ['passed', 'failed', 'skipped'].includes(observed) ? observed : 'incomplete',
      outcome: outcomes.get(observed) ?? 'FAIL',
    };
  });
  const pass =
    reportDiagnostics.length === 0 &&
    exitCode === 0 &&
    report?.success === true &&
    file?.status === 'passed' &&
    hosted.length === scenarios.length &&
    requiredCases.every((item) => item.outcome === 'PASS') &&
    adapterCounts.failed === 0 &&
    adapterCounts.skipped === 0 &&
    adapterCounts.incomplete === 0;
  return {
    profile: 'f012-hosted-native-adapter',
    ...binding,
    status: pass ? 'PASS' : 'FAIL',
    exitCode,
    adapterCounts,
    hostedCounts,
    requiredCases,
    requiredCaseCounts: Object.fromEntries(
      ['PASS', 'FAIL', 'SKIPPED', 'UNEXECUTED', 'MISSING'].map((outcome) => [
        outcome,
        requiredCases.filter((item) => item.outcome === outcome).length,
      ]),
    ),
    reportDiagnostics,
  };
}
