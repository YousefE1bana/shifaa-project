import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import '../../../src/app/globals.css';

export const metadata: Metadata = {
  title: 'SHIFAA | F012 Academic Workspace',
};

export default function AcademicLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ar-EG" dir="rtl">
      <body>{children}</body>
    </html>
  );
}
