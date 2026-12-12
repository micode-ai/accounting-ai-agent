'use client';

import React from 'react';
import { ProtectedRoute } from '@/components/auth/ProtectedRoute';
import { KSeFSettingsForm, KSeFEnvironmentBadge } from '@/components/ksef';
import { KSeFContractorManager } from '../../../components/ksef/KSeFContractorManager';
import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { useLocale } from '@/contexts/LocaleContext';
import enTranslations from '@/i18n/locales/en.json';
import plTranslations from '@/i18n/locales/pl.json';
import ruTranslations from '@/i18n/locales/ru.json';

const translations = {
  en: enTranslations,
  pl: plTranslations,
  ru: ruTranslations,
};

export default function KSeFSettingsPage() {
  return (
    <ProtectedRoute>
      <KSeFSettingsContent />
    </ProtectedRoute>
  );
}

function KSeFSettingsContent() {
  const { locale } = useLocale();
  const t = translations[locale].ksef;

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
      <header className="bg-white dark:bg-gray-800 shadow-sm">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-3 sm:py-4">
          <div className="flex flex-wrap items-center justify-between gap-3 w-full">
            <div className="flex items-center gap-3 sm:gap-4 min-w-0">
              <Link href="/ksef" className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300">
                <ArrowLeft className="h-5 w-5" />
              </Link>
              <h1 className="text-lg sm:text-2xl font-bold whitespace-nowrap text-gray-900 dark:text-white">{t.title} {t.settings}</h1>
            </div>
            <KSeFEnvironmentBadge />
          </div>
        </div>
      </header>
      <main className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
        <KSeFSettingsForm />
        <KSeFContractorManager />
      </main>
    </div>
  );
}
