import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const authority = 'docs/governance/SHIFAA-Current-Authority-Map-v1.md';
const dashboard = 'docs/governance/SHIFAA-Engineering-Delivery-Dashboard.md';
const indexPath = 'docs/governance/repository-modernization-v1/feature-status-map.json';
const roadmap = 'docs/governance/SHIFAA-Remaining-Specs-Roadmap.md';
const sha = /^[a-f0-9]{40}$/;
const requirements = /\b(?:FR|NFR)-[A-Z0-9]+-\d{3}\b/g;
const references = /(?:\x60([^ \x60]+)\x60|\]\(([^ )]+)\))/g;

function refs(text) {
  return [...text.matchAll(references)].map((match) => (match[1] ?? match[2]).split('#')[0]);
}

export function readTaskLedger(text) {
  const starts = [...text.matchAll(/^(?:-|\*) \[([ xX])\] (T\d{3})\b([^\n]*)/gm)];
  return starts.map((match, index) => {
    const body = text
      .slice(match.index + match[0].length, starts[index + 1]?.index)
      .split(/^#/m)[0];
    const depends = body.match(/^\s*- (?:Depends on|Dependencies):\s*([^\n]+)/im)?.[1];
    const acceptance = body.match(/^\s*- Acceptance evidence:\s*([^\n]+)/im)?.[1] ?? '';
    const heading = match[3];
    return {
      id: match[2],
      line: text.slice(0, match.index).split('\n').length,
      checked: match[1] !== ' ',
      requirements: [...new Set(heading.match(requirements) ?? [])],
      dependencies: depends ? [...new Set(depends.match(/\bT\d{3}\b/g) ?? [])] : null,
      targets: refs(heading),
      acceptance: refs(acceptance),
    };
  });
}

function snapshotFor(input, revision, at) {
  if (!input) return { quality: 'UNAVAILABLE', issues: [], pullRequests: [] };
  const elapsed = Date.parse(at) - Date.parse(input.observedAt);
  if (
    input.revision !== revision ||
    !Number.isFinite(elapsed) ||
    elapsed < 0 ||
    elapsed > 24 * 60 * 60 * 1000
  )
    return { quality: 'STALE_OR_WRONG_REVISION', issues: [], pullRequests: [] };
  const valid = Array.isArray(input.issues) && Array.isArray(input.pullRequests);
  return {
    quality: valid && input.complete === true ? 'COMPLETE' : 'PARTIAL',
    observedAt: input.observedAt,
    issues: Array.isArray(input.issues) ? input.issues : [],
    pullRequests: Array.isArray(input.pullRequests) ? input.pullRequests : [],
  };
}

function evidenceState(record) {
  const status = record?.status ?? '';
  // These receipt vocabulary entries describe the exact referenced task only.
  if (
    [
      'INTEGRATED_ENGINEERING_ACCEPTED',
      'ENGINEERING_ACCEPTED',
      'SCHEMA_ENGINEERING_ACCEPTANCE',
    ].includes(status)
  )
    return 'ENGINEERING_ACCEPTED';
  if (status === 'IMPLEMENTED') return 'IMPLEMENTED';
  if (status === 'VERIFIED' || /^PASS_T\d{3}_/.test(status) || /_VERIFICATION_PASSED$/.test(status))
    return 'VERIFIED';
  if (/^(?:FAIL|UNEXECUTED|BLOCKED|DEFERRED)(?:_|$)/.test(status)) return status.split('_')[0];
  return 'UNKNOWN';
}

export function buildProjectStatus({ read, paths, ancestor, revision, at, github, verifiedMain }) {
  const known = new Set(paths);
  const snapshot = snapshotFor(github, revision, at);
  const index = JSON.parse(read(indexPath));
  const prior = new Map(index.features.map((entry) => [entry.feature, entry]));
  const roadmapRows = [
    ...read(roadmap).matchAll(
      /^\| (0\d\d)\s+\|([^|]+)\|[^|]+\|[^|]+\|\s*(None|0\d\d)\s*\|\s*(None|0\d\d)\s*\|/gm,
    ),
  ];
  if (roadmapRows.length !== 26 || new Set(roadmapRows.map((row) => row[1])).size !== 26)
    throw new Error('Expected a unique frozen F001â€“F026 sequence');
  const mappedIssues = Map.groupBy(
    snapshot.issues.filter((item) => /^\[[^\]]+\] T\d{3}:/.test(item?.title ?? '')),
    ({ title }) => /^\[([^\]]+)\] (T\d{3}):/.exec(title).slice(1).join('/'),
  );
  const pullRequests = Map.groupBy(snapshot.pullRequests, (item) => item?.number);
  const features = roadmapRows.map(([, number, name, previous, next]) => {
    const feature = 'F' + number;
    const existing = prior.get(feature);
    const directory = existing?.featureDirectory;
    const ledger = directory && known.has(directory + '/tasks.md') ? directory + '/tasks.md' : null;
    const tasks = ledger ? readTaskLedger(read(ledger)) : [];
    const ids = Map.groupBy(tasks, (task) => task.id);
    const indexLinks = Object.fromEntries(
      ['spec.md', 'plan.md', 'tasks.md', 'decisions', 'contracts', 'evidence'].map((key) => [
        key,
        directory &&
        (known.has(directory + '/' + key) ||
          paths.some((path) => path.startsWith(directory + '/' + key + '/')))
          ? directory + '/' + key
          : null,
      ]),
    );
    for (const task of tasks) {
      const conflicts = [];
      const states = ['TASK_AUTHORED'];
      const key = directory.split('/').at(-1) + '/' + task.id;
      const issueMatches = mappedIssues.get(key) ?? [];
      const match = issueMatches.length === 1 ? issueMatches[0] : null;
      const uniqueNumber =
        match &&
        Number.isSafeInteger(match.number) &&
        snapshot.issues.filter((entry) => entry?.number === match.number).length === 1;
      const duplicate = ids.get(task.id).length !== 1;
      const issue = uniqueNumber && !duplicate ? match : null;
      if (duplicate) conflicts.push('AMBIGUOUS_LEDGER_TASK_ID');
      if (issueMatches.length > 1) conflicts.push('AMBIGUOUS_ISSUE_MAPPING');
      if (match && !uniqueNumber) conflicts.push('DUPLICATE_OR_INVALID_ISSUE_NUMBER');
      const evidence = [
        ...new Set(
          task.acceptance.flatMap((path) => {
            const scoped = path.startsWith('specs/')
              ? path
              : posix.normalize(directory + '/' + path);
            return known.has(scoped) && scoped.startsWith(directory + '/evidence/') ? [scoped] : [];
          }),
        ),
      ];
      if (task.checked && evidence.length === 0)
        conflicts.push('CHECKED_WITHOUT_RESOLVED_TASK_EVIDENCE');
      const receipts = [];
      for (const path of evidence.filter((path) => path.endsWith('.json'))) {
        let record;
        try {
          record = JSON.parse(read(path));
        } catch {
          conflicts.push('INVALID_RECEIPT');
          continue;
        }
        if (record?.task !== task.id) {
          if (record?.task) conflicts.push('RECEIPT_TASK_MISMATCH');
          continue;
        }
        if (issue && record.issue && record.issue !== issue.number) {
          conflicts.push('RECEIPT_ISSUE_MISMATCH');
          continue;
        }
        const state = evidenceState(record);
        if (state !== 'UNKNOWN') states.push(state);
        if (['FAIL', 'UNEXECUTED', 'BLOCKED'].includes(state))
          conflicts.push('VERIFICATION_' + state);
        const pr = pullRequests.get(record.pullRequest);
        const merge = pr?.length === 1 && pr[0].state === 'MERGED' ? pr[0].mergeCommit?.oid : null;
        const integrated = merge && sha.test(merge) && ancestor(merge, revision);
        if (integrated) states.push('INTEGRATED');
        if (merge && !integrated) conflicts.push('MERGE_NOT_VERIFIED_AT_REVISION');
        receipts.push({
          path,
          status: record.status ?? null,
          pullRequest: record.pullRequest ?? null,
          integratedRevision: integrated ? merge : null,
        });
      }
      if (
        issue?.state === 'OPEN' &&
        (task.checked || states.includes('IMPLEMENTED') || states.includes('INTEGRATED'))
      )
        conflicts.push('OPEN_ISSUE_WITH_COMPLETION_SIGNAL');
      if (issue?.state === 'CLOSED' && !task.checked)
        conflicts.push('CLOSED_ISSUE_WITH_UNCHECKED_LEDGER');
      const source = task.targets.filter((path) => known.has(path) && !path.startsWith('specs/'));
      const edges = [
        ...task.requirements.map((id) => ({ type: 'requirement', to: id })),
        ...(issue ? [{ type: 'issue', to: issue.number }] : []),
        ...source.map((path) => ({
          type: /(?:^|\/)tests?\/|\.test\.|\.spec\./.test(path) ? 'test' : 'source',
          to: path,
        })),
        ...evidence.map((path) => ({ type: 'evidence', to: path })),
        ...receipts
          .filter((item) => item.integratedRevision)
          .map((item) => ({ type: 'integratedRevision', to: item.integratedRevision })),
      ];
      Object.assign(task, {
        states: [...new Set(states.length === 1 ? [...states, 'UNKNOWN'] : states)],
        issue: issue
          ? {
              number: issue.number,
              state: issue.state,
              assignees: issue.assignees?.map(({ login }) => login) ?? [],
            }
          : null,
        receipts,
        conflicts: [...new Set(conflicts)],
        edges,
        dependencyEligible:
          !task.checked &&
          !duplicate &&
          task.dependencies !== null &&
          task.dependencies.every((id) => ids.get(id)?.length === 1 && ids.get(id)[0].checked),
      });
    }
    return {
      feature,
      name: name.trim(),
      previous,
      next,
      directory: directory ?? null,
      entrypoints: indexLinks,
      authored: ledger ? tasks.length : null,
      checked: ledger ? tasks.filter((task) => task.checked).length : null,
      unchecked: ledger ? tasks.filter((task) => !task.checked).length : null,
      canonicalStatus: ledger ? 'TASK_AUTHORED' : 'PLANNED',
      historicalIndexLifecycle: existing?.lifecycle ?? null,
      acceptanceLimit: existing?.acceptanceDimension ?? 'No task ledger at this revision.',
      historicalIndexRevision: existing ? index.observedCommit : null,
      nextDependencyEligible: tasks
        .filter((task) => task.dependencyEligible)
        .map(({ id, issue }) => ({ id, issue: issue?.number ?? null })),
      tasks,
    };
  });
  const obligationRefs = [
    ...new Set(
      read('shifaa-prd.md')
        .split('\n')
        .flatMap((line) =>
          /^\|\s*\x60?OPEN-[A-Z]+-\d{3}/.test(line) ? (line.match(/OPEN-[A-Z]+-\d{3}/g) ?? []) : [],
        ),
    ),
  ].sort();
  const issueRef = (number) => {
    const rows = snapshot.issues.filter((issue) => issue?.number === number);
    return { number, state: rows.length === 1 ? rows[0].state : 'UNKNOWN' };
  };
  return {
    schemaVersion: 1,
    revision,
    timestamp: at,
    verifiedMain,
    sources: { index: indexPath, roadmap, authority, dashboard, obligations: 'shifaa-prd.md' },
    github: { quality: snapshot.quality, observedAt: snapshot.observedAt ?? null },
    scope:
      'Task counts cover authored ledgers at this revision. Dependency eligibility is a ledger observation, not permission or acceptance.',
    obligations: { referenceIds: obligationRefs, issues: [493, 502, 658].map(issueRef) },
    blockers:
      Array.isArray(github?.blockers) && snapshot.quality === 'COMPLETE'
        ? github.blockers.filter(
            ({ revision: entryRevision, outcome }) =>
              entryRevision === revision && outcome === 'FAILURE',
          )
        : [],
    openPullRequests: snapshot.pullRequests
      .filter((pr) => pr?.state === 'OPEN')
      .map(({ number, title, isDraft, headRefOid }) => ({ number, title, isDraft, headRefOid }))
      .sort((a, b) => a.number - b.number),
    features,
  };
}

export function renderProjectStatus(report) {
  const table = report.features.map(
    (feature) =>
      '| ' +
      [
        feature.feature,
        feature.name,
        feature.authored ?? 'â€”',
        feature.checked ?? 'â€”',
        feature.unchecked ?? 'â€”',
        feature.nextDependencyEligible
          .map(({ id, issue }) => id + (issue ? ' #' + issue : ''))
          .join(', ') || 'â€”',
      ].join(' | ') +
      ' |',
  );
  const assignments = report.features.flatMap(({ feature, tasks }) =>
    tasks
      .filter(({ issue }) => issue?.state === 'OPEN' && issue.assignees.length)
      .map(
        ({ id, issue }) =>
          '- ' + feature + '/' + id + ' #' + issue.number + ' Â· ' + issue.assignees.join(', '),
      ),
  );
  const conflicts = report.features.flatMap(({ feature, tasks }) =>
    tasks
      .filter((task) => task.conflicts.length)
      .map(({ id, conflicts }) => '- ' + feature + '/' + id + ' Â· ' + conflicts.join(', ')),
  );
  return [
    '# SHIFAA project status',
    '',
    report.revision + ' Â· ' + report.timestamp + ' Â· ' + report.github.quality,
    '',
    report.scope,
    '',
    '| Feature | Name | Authored | Checked | Unchecked | Dependency-eligible |',
    '| --- | --- | ---: | ---: | ---: | --- |',
    ...table,
    '',
    '## Current assignment observations',
    '',
    ...assignments,
    '',
    '## Open pull requests',
    '',
    ...report.openPullRequests.map((pr) => '- #' + pr.number + ' Â· ' + pr.title),
    '',
    '## Current CI blockers',
    '',
    ...report.blockers.map((run) => '- ' + run.name + ' Â· run ' + run.id),
    '',
    '## Outstanding obligations',
    '',
    ...report.obligations.issues.map((item) => '- #' + item.number + ' Â· ' + item.state),
    '',
    'Canonical gate register: ' +
      report.sources.obligations +
      '. See JSON for per-feature acceptance and traceability.',
    '',
    '## Reconciliation findings',
    '',
    ...conflicts,
    '',
  ].join('\n');
}

export function renderFeatureStatus(report, id) {
  const feature = report.features.find((entry) => entry.feature === id);
  if (!feature) throw new Error('Unknown feature ID');
  const entrypoints = Object.entries(feature.entrypoints).flatMap(([key, path]) =>
    path ? ['- ' + key + ' · ' + path] : [],
  );
  const receipts = feature.tasks.flatMap(({ id, receipts }) =>
    receipts.map(({ path, status }) => '- ' + id + ' · ' + path + ' · ' + (status ?? 'UNKNOWN')),
  );
  return [
    '# ' + id + ' · ' + feature.name,
    '',
    report.revision + ' · ' + report.timestamp,
    '',
    'Ledger state: ' + feature.canonicalStatus + '. ' + feature.acceptanceLimit,
    'Predecessor ' + feature.previous + ' · successor ' + feature.next,
    'Dependency-eligible: ' +
      (feature.nextDependencyEligible.map(({ id }) => id).join(', ') || 'none'),
    '',
    'Governing references: ' + report.sources.authority + ' and ' + report.sources.roadmap,
    'Gate and assurance references: ' +
      report.sources.obligations +
      ' and ' +
      report.obligations.issues.map(({ number, state }) => '#' + number + ' ' + state).join(', '),
    '',
    ...entrypoints,
    '',
    ...receipts,
    '',
  ].join('\n');
}

function main() {
  const { values } = parseArgs({
    options: {
      revision: { type: 'string' },
      at: { type: 'string' },
      github: { type: 'string' },
      feature: { type: 'string' },
      format: { type: 'string', default: 'json' },
    },
  });
  const root = resolve(import.meta.dirname, '..');
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const remote = git('ls-remote', 'origin', 'refs/heads/main').split(/\s/)[0];
  if (!sha.test(remote) || (values.revision && values.revision !== remote))
    throw new Error('Requested revision is not verified remote main');
  const at = values.at ?? new Date().toISOString();
  if (!Number.isFinite(Date.parse(at)) || !['json', 'md'].includes(values.format))
    throw new Error('Invalid observation time or output format');
  const report = buildProjectStatus({
    revision: remote,
    at,
    verifiedMain: true,
    github: values.github
      ? JSON.parse(readFileSync(values.github, 'utf8').replace(/^\uFEFF/, ''))
      : null,
    paths: git('ls-tree', '-r', '--name-only', remote).split('\n'),
    read: (path) => git('show', remote + ':' + path),
    ancestor: (commit, tip) =>
      spawnSync('git', ['merge-base', '--is-ancestor', commit, tip], { cwd: root }).status === 0,
  });
  console.log(
    values.feature
      ? renderFeatureStatus(report, values.feature)
      : values.format === 'md'
        ? renderProjectStatus(report)
        : JSON.stringify(report, null, 2),
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
