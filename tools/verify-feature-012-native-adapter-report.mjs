const suiteTitle = 'F012 installed transaction adapter';
const scenarios = ['subject', 'workforce', 'active recovery'];
const titleFor = (scenario) =>
  'applies the installed ' + scenario + ' guard on the active repository transaction';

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

export function summarizeHostedNativeAdapter(report, { revision, pullRequestHead, exitCode }) {
  const files = report?.testResults;
  const file = Array.isArray(files) && files.length === 1 ? files[0] : undefined;
  const rows =
    typeof file?.name === 'string' &&
    file.name
      .replaceAll('\\', '/')
      .endsWith('/services/api/test/feature-012-native-authority.integration.test.ts') &&
    Array.isArray(file.assertionResults)
      ? file.assertionResults
      : [];
  const hosted = rows.filter(
    (item) => Array.isArray(item?.ancestorTitles) && item.ancestorTitles.includes(suiteTitle),
  );
  const adapterCounts = counts(rows);
  const hostedCounts = counts(hosted);
  const requiredCases = scenarios.map((scenario) => {
    const matches = hosted.filter((item) => item.title === titleFor(scenario));
    let status = 'unreported';
    if (matches.length > 1) status = 'duplicate';
    if (matches.length === 1) {
      const observed = matches[0].status;
      status = ['passed', 'failed', 'skipped'].includes(observed) ? observed : 'incomplete';
    }
    return { scenario, status };
  });
  const pass =
    exitCode === 0 &&
    report?.success === true &&
    file?.status === 'passed' &&
    hosted.length === scenarios.length &&
    requiredCases.every((item) => item.status === 'passed') &&
    adapterCounts.failed === 0 &&
    adapterCounts.skipped === 0 &&
    adapterCounts.incomplete === 0;
  return {
    profile: 'f012-hosted-native-adapter',
    revision,
    pullRequestHead,
    status: pass ? 'PASS' : 'FAIL',
    exitCode,
    adapterCounts,
    hostedCounts,
    requiredCases,
  };
}
