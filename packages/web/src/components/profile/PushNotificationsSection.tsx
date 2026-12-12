'use client';

import React, { useState } from 'react';
import { Bell, BellOff, Loader2, AlertCircle, Check } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { usePushNotifications } from '@/hooks/usePushNotifications';
import type { LeadDays } from '@/lib/api/push';

export interface PushNotificationsTranslations {
  title: string;
  description: string;
  enable: string;
  disable: string;
  sendTest: string;
  testSent: string;
  testNone: string;
  testRateLimited: string;
  remindersLabel: string;
  leadDaysLabel: string;
  leadDaysOptions: { '1': string; '3': string; '7': string };
  on: string;
  off: string;
  needsInstall: string;
  unsupported: string;
  denied: string;
  disabledServer: string;
  error: string;
}

interface PushNotificationsSectionProps {
  translations: PushNotificationsTranslations;
}

const LEAD_DAYS: LeadDays[] = [1, 3, 7];

export function PushNotificationsSection({ translations: t }: PushNotificationsSectionProps) {
  const { status, enable, disable, sendTest, prefs, updatePrefs } = usePushNotifications();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    setInfo(null);
    try {
      const result = await action();
      if (typeof result === 'string') setInfo(result);
    } catch {
      setError(t.error);
    } finally {
      setBusy(false);
    }
  };

  const hint =
    status === 'needs-install'
      ? t.needsInstall
      : status === 'unsupported'
        ? t.unsupported
        : status === 'denied'
          ? t.denied
          : status === 'disabled-server'
            ? t.disabledServer
            : status === 'error'
              ? t.error
              : null;

  return (
    <div className="border border-gray-200 dark:border-gray-700 rounded-lg p-4">
      <div className="flex items-center gap-2 mb-1">
        <Bell className="w-5 h-5 text-blue-500" />
        <h3 className="font-medium text-gray-900 dark:text-gray-100">{t.title}</h3>
      </div>
      <p className="text-sm text-gray-500 dark:text-gray-400 mb-3">{t.description}</p>

      {error && (
        <div className="mb-3 p-2 bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-800 rounded-lg flex items-center gap-2">
          <AlertCircle className="h-4 w-4 text-red-600 dark:text-red-400 flex-shrink-0" />
          <p className="text-sm text-red-800 dark:text-red-400">{error}</p>
        </div>
      )}
      {info && (
        <div className="mb-3 p-2 bg-green-50 dark:bg-green-900/30 border border-green-200 dark:border-green-800 rounded-lg flex items-center gap-2">
          <Check className="h-4 w-4 text-green-600 dark:text-green-400 flex-shrink-0" />
          <p className="text-sm text-green-800 dark:text-green-400">{info}</p>
        </div>
      )}

      {status === 'loading' && <Loader2 className="h-5 w-5 animate-spin text-gray-400" />}

      {hint && <p className="text-xs text-gray-500 dark:text-gray-400">{hint}</p>}

      {status === 'off' && (
        <Button size="sm" onClick={() => run(enable)} disabled={busy}>
          {busy ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Bell className="h-4 w-4 mr-1" />}
          {t.enable}
        </Button>
      )}

      {status === 'on' && (
        <div className="space-y-3">
          <span className="inline-flex items-center gap-1.5 px-2 py-1 rounded-full text-xs font-medium bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400">
            <Check className="h-3 w-3" />
            {t.on}
          </span>
          <label className="flex items-center gap-2 text-sm text-gray-700 dark:text-gray-300">
            <input
              type="checkbox"
              checked={prefs?.enabled ?? true}
              disabled={busy || !prefs}
              onChange={(e) => run(() => updatePrefs({ enabled: e.target.checked }))}
            />
            {t.remindersLabel}
          </label>
          <div className="flex items-center gap-2">
            <label htmlFor="push-lead-days" className="text-sm text-gray-700 dark:text-gray-300">
              {t.leadDaysLabel}
            </label>
            <select
              id="push-lead-days"
              value={prefs?.leadDays ?? 3}
              disabled={busy || !prefs}
              onChange={(e) => run(() => updatePrefs({ leadDays: Number(e.target.value) as LeadDays }))}
              className="rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-sm px-2 py-1"
            >
              {LEAD_DAYS.map((d) => (
                <option key={d} value={d}>
                  {t.leadDaysOptions[String(d) as '1' | '3' | '7']}
                </option>
              ))}
            </select>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" className="whitespace-nowrap" onClick={() => run(async () => {
                const outcome = await sendTest();
                return outcome === 'sent' ? t.testSent : outcome === 'none' ? t.testNone : t.testRateLimited;
              })} disabled={busy}>
              {t.sendTest}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => run(disable)}
              disabled={busy}
              className="shrink-0 whitespace-nowrap text-red-600 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-900/20"
            >
              <BellOff className="h-4 w-4 mr-1" />
              {t.disable}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
