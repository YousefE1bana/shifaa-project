import { createHash } from 'node:crypto';
import { checkFeature012WireSchema, feature012Schemas } from '@shifaa/contracts/feature-012';
import { encodeFeature012Canonical } from '@shifaa/core/feature-012/digests';
import fixtures from '../../../../../specs/012-prescription-safety-governed-overrides/readiness/engineering-fixtures.candidate.json';
import PrescriptionWorkspace from './PrescriptionWorkspace';
import type { DraftInput } from './prescribing-session';

const items = fixtures.cases.map(({ caseId, item }): DraftInput['items'][number] => {
  const sealedInput = {
    caseId,
    item,
    inputSha256: createHash('sha256').update(encodeFeature012Canonical(item)).digest('hex'),
  };
  if (!checkFeature012WireSchema(feature012Schemas.FixtureInput, sealedInput)) {
    throw new Error('F012 synthetic fixture does not match the generated contract');
  }
  return sealedInput as DraftInput['items'][number];
});
const encounterPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export default async function PrescriptionsPage({
  searchParams,
}: {
  searchParams: Promise<{ encounterId?: string | string[]; lang?: string | string[] }>;
}) {
  const { encounterId, lang } = await searchParams;
  const context =
    typeof encounterId === 'string' && encounterPattern.test(encounterId) ? encounterId : undefined;
  return (
    <PrescriptionWorkspace
      key={context}
      encounterId={context}
      initialLocale={lang === 'en-EG' ? 'en-EG' : 'ar-EG'}
      items={items}
    />
  );
}
