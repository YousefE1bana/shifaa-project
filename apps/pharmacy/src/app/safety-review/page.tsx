import SafetyReviewWorkspace from './SafetyReviewWorkspace';

export default async function SafetyReviewPage({
  searchParams,
}: {
  searchParams: Promise<{ lang?: string }>;
}) {
  const { lang } = await searchParams;
  return <SafetyReviewWorkspace initialLocale={lang === 'en-EG' ? 'en-EG' : 'ar-EG'} />;
}
