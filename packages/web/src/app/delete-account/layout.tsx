import { Metadata } from 'next';
import { buildPageMetadata, type Locale, type PageMeta } from '@/lib/seo';
import { getRequestLocale } from '@/lib/locale.server';

const META: Record<Locale, PageMeta> = {
  pl: {
    title: 'Usunięcie konta',
    description: 'Jak usunąć konto w eKsięgowy AI (aplikacja internetowa i Android): w aplikacji lub e-mailem, co usuwamy i co zachowujemy.',
  },
  en: {
    title: 'Delete your account',
    description: 'How to delete your eKsięgowy AI account (web and Android): in the app or by email, what is deleted and what is kept.',
  },
  ru: {
    title: 'Удаление аккаунта',
    description: 'Как удалить аккаунт eKsięgowy AI (веб и Android): в приложении или по e-mail, что удаляется и что сохраняется.',
  },
};

export async function generateMetadata(): Promise<Metadata> {
  const locale = await getRequestLocale();
  return buildPageMetadata(META, '/delete-account', locale);
}

export default function DeleteAccountLayout({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}
