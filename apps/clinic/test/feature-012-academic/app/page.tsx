import fixtures from '../../../../../specs/012-prescription-safety-governed-overrides/readiness/engineering-fixtures.candidate.json';
import later from '../../../../../specs/012-prescription-safety-governed-overrides/test-preparation/later-journeys.json';
import us1 from '../../../../../specs/012-prescription-safety-governed-overrides/test-preparation/us1.json';
import type { FixtureCaseId, FixtureOption } from './draft';
import { reviewExamples, type SafetyExample } from './examples';
import { Workspace } from './workspace';

const fixtureIds = [
  'SYNTHETIC_CASE_0001',
  'SYNTHETIC_CASE_0002',
  'SYNTHETIC_CASE_0003',
] as const satisfies readonly FixtureCaseId[];

const options: FixtureOption[] = fixtureIds.map((id) => {
  const fixture = fixtures.cases.find(({ caseId }) => caseId === id);
  if (!fixture) throw new Error('Required academic fixture missing: ' + id);
  return { id, productCode: fixture.item.productCoding.code };
});

const sourceNames = ['allergy', 'medication', 'content'] as const;
const sourceStates = ['verified_empty', 'missing', 'stale', 'partial', 'unavailable'] as const;

const safetyExamples: SafetyExample[] = us1.sourceRows.map(({ id, source, state, assessment }) => {
  const name = sourceNames.find((value) => value === source);
  const status = sourceStates.find((value) => value === state.replace('-', '_'));
  if (!name || !status || assessment !== 'not_fully_checked') {
    throw new Error('Unexpected academic source row: ' + id);
  }
  return { kind: 'source', id, source: name, state: status, assessment };
});

function requireLaterCase<Id extends string>(id: Id): Id {
  if (!later.cases.some((item) => item.id === id))
    throw new Error('Preparation case missing: ' + id);
  return id;
}

safetyExamples.push({
  kind: 'warning',
  id: requireLaterCase('normal-warning-required'),
  assessment: 'not_fully_checked',
});

for (const example of reviewExamples) requireLaterCase(example.caseId);

export default function AcademicPage() {
  return <Workspace fixtures={options} examples={safetyExamples} />;
}
