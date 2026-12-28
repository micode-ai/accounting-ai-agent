'use client';

import React, { useEffect, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { LocaleLink as Link } from '@/components/LocaleLink';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogBody,
  DialogFooter,
} from '@/components/ui/dialog';
import { deleteAccount } from '@/lib/api/auth';
import { ApiError } from '@/lib/api/api-client';
import { useAuth } from '@/contexts/AuthContext';
import { useLocale } from '@/contexts/LocaleContext';
import enTranslations from '@/i18n/locales/en.json';
import plTranslations from '@/i18n/locales/pl.json';
import ruTranslations from '@/i18n/locales/ru.json';

const translations = {
  en: enTranslations.accountDeletion.modal,
  pl: plTranslations.accountDeletion.modal,
  ru: ruTranslations.accountDeletion.modal,
};

type ErrorCode = keyof (typeof translations)['en']['errors'];
const KNOWN_ERRORS: ErrorCode[] = [
  'email_mismatch',
  'password_required',
  'invalid_password',
  'org_admin_has_members',
  'billing_cancel_failed',
];

interface DeleteAccountModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Danger-zone dialog: explains what is deleted / kept, asks for the account email (+ password for
 * password accounts), calls DELETE /api/users/me, then signs out and leaves the app.
 */
export function DeleteAccountModal({ open, onOpenChange }: DeleteAccountModalProps) {
  const { user, logout } = useAuth();
  const { locale } = useLocale();
  const t = translations[locale] ?? translations.en;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // OAuth-only accounts have no password to confirm with; unknown (older API) asks for it.
  const needsPassword = user?.hasPassword !== false;
  const emailMatches = !!user && email.trim().toLowerCase() === user.email.trim().toLowerCase();
  const canSubmit = emailMatches && (!needsPassword || password.length > 0) && !isDeleting;

  useEffect(() => {
    if (open) {
      setEmail('');
      setPassword('');
      setError(null);
    }
  }, [open]);

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setIsDeleting(true);
    setError(null);
    try {
      await deleteAccount({ confirmEmail: email.trim(), ...(needsPassword ? { password } : {}) });
      // Tokens are already invalid server-side; logout clears the local session.
      await Promise.resolve(logout());
      window.location.replace('/');
    } catch (err) {
      const code = err instanceof ApiError ? (err.code as ErrorCode) : null;
      setError(code && KNOWN_ERRORS.includes(code) ? t.errors[code] : t.errors.generic);
      setIsDeleting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !isDeleting && onOpenChange(next)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-red-700 dark:text-red-400">
            <AlertTriangle className="h-5 w-5" />
            {t.title}
          </DialogTitle>
          <DialogDescription>{t.description}</DialogDescription>
        </DialogHeader>

        <form onSubmit={onSubmit}>
          <DialogBody className="space-y-4 text-sm">
            <div>
              <p className="font-medium text-gray-900 dark:text-gray-100 mb-1">{t.deletedTitle}</p>
              <ul className="list-disc pl-5 space-y-0.5 text-gray-700 dark:text-gray-300">
                {t.deleted.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
            <div>
              <p className="font-medium text-gray-900 dark:text-gray-100 mb-1">{t.keptTitle}</p>
              <ul className="list-disc pl-5 space-y-0.5 text-gray-700 dark:text-gray-300">
                {t.kept.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </div>
            <p className="text-gray-600 dark:text-gray-400">{t.adminNote}</p>
            <Link
              href="/delete-account"
              target="_blank"
              className="inline-block text-blue-600 hover:text-blue-700 dark:text-blue-400 dark:hover:text-blue-300 underline-offset-2 hover:underline"
            >
              {t.moreInfo}
            </Link>

            {error && (
              <div role="alert" className="p-3 bg-red-50 border border-red-200 rounded-lg dark:bg-red-950/40 dark:border-red-900">
                <div className="flex items-start gap-2 text-red-800 dark:text-red-300">
                  <X className="h-4 w-4 mt-0.5 shrink-0" />
                  <p className="font-medium">{error}</p>
                </div>
              </div>
            )}

            <div>
              <label htmlFor="delete-account-email" className="block font-medium text-gray-700 dark:text-gray-300 mb-1.5">
                {t.emailLabel}
              </label>
              <Input
                id="delete-account-email"
                type="email"
                autoComplete="off"
                placeholder={user?.email}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            {needsPassword && (
              <div>
                <label htmlFor="delete-account-password" className="block font-medium text-gray-700 dark:text-gray-300 mb-1.5">
                  {t.passwordLabel}
                </label>
                <Input
                  id="delete-account-password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </div>
            )}
          </DialogBody>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={isDeleting}>
              {t.cancel}
            </Button>
            <Button
              type="submit"
              loading={isDeleting}
              disabled={!canSubmit}
              className="bg-red-600 hover:bg-red-700 focus:ring-red-500 dark:bg-red-600 dark:hover:bg-red-500"
            >
              {isDeleting ? t.deleting : t.confirm}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
