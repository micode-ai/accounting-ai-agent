'use client';

import { useLocale } from '@/contexts/LocaleContext';
import { LegalPageLayout } from '@/components/legal/LegalPageLayout';
import { LocaleLink as Link } from '@/components/LocaleLink';
import enTranslations from '@/i18n/locales/en.json';
import plTranslations from '@/i18n/locales/pl.json';
import ruTranslations from '@/i18n/locales/ru.json';

const translations = { en: enTranslations, pl: plTranslations, ru: ruTranslations };

/**
 * Public account-deletion page (Google Play "delete account" URL). No auth.
 * Content must match AccountDeletionService (see docs/ACCOUNT_DELETION.md).
 */
export default function DeleteAccountPage() {
  const { locale } = useLocale();
  const t = translations[locale].accountDeletion.page;
  const sections = t.sections as Array<{ title: string; items: string[]; note?: string }>;

  return (
    <LegalPageLayout title={t.title}>
      <p className="text-gray-700 dark:text-gray-300 leading-relaxed">{t.intro}</p>
      {sections.map((section) => (
        <section key={section.title}>
          <h2 className="text-xl font-semibold text-gray-900 dark:text-white mb-3">{section.title}</h2>
          <ul className="list-disc pl-6 space-y-2 text-gray-700 dark:text-gray-300 leading-relaxed">
            {section.items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          {section.note && <p className="mt-3 text-gray-700 dark:text-gray-300 leading-relaxed">{section.note}</p>}
        </section>
      ))}
      <p className="flex flex-wrap gap-4 text-sm">
        <Link href="/privacy-policy" className="text-blue-600 hover:underline dark:text-blue-400">
          {t.privacyLink}
        </Link>
        <Link href="/rodo" className="text-blue-600 hover:underline dark:text-blue-400">
          {t.rodoLink}
        </Link>
      </p>
    </LegalPageLayout>
  );
}
