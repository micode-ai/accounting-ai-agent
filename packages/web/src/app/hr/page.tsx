'use client';

import React, { Suspense } from 'react';
import Link from 'next/link';
import { MessageSquare } from 'lucide-react';
import { ProtectedRoute } from '@/components/auth/ProtectedRoute';
import { HrSection } from '@/components/hr/HrSection';
import { useHrT } from '@/components/hr/i18n';

export default function HrPage() {
  return (
    <ProtectedRoute>
      <HrPageContent />
    </ProtectedRoute>
  );
}

function HrPageContent() {
  const { t } = useHrT();
  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
      <header className="bg-white dark:bg-gray-800 shadow-sm">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-3 sm:py-4 flex items-center justify-between gap-3">
          <h1 className="text-lg sm:text-2xl font-bold text-gray-900 dark:text-white">{t.title}</h1>
          <Link href="/chat" className="flex items-center gap-2 px-3 py-2 text-sm text-gray-600 hover:text-gray-900 hover:bg-gray-100 dark:text-gray-400 dark:hover:text-gray-100 dark:hover:bg-gray-700 rounded-lg">
            <MessageSquare className="w-4 h-4" />
            <span>Chat</span>
          </Link>
        </div>
      </header>
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
        <Suspense fallback={null}>
          <HrSection />
        </Suspense>
      </main>
    </div>
  );
}
