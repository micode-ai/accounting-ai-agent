import { HrAdminOnlyError, HrLinkError, HrWfirmaRecordError } from '../../hr/hr-access';
import { getHRTranslations, Locale } from '../../../i18n';

/** Localized answer for HR access errors (member writing organization data, linking problems); null otherwise. */
export function hrAccessErrorText(error: unknown, locale: Locale): string | null {
  const t = getHRTranslations(locale);
  if (error instanceof HrAdminOnlyError) return t.adminOnly;
  if (error instanceof HrWfirmaRecordError) return t.wfirmaRecord;
  if (error instanceof HrLinkError) return error.code === 'hr_link_taken' ? t.linkTaken : t.linkInvalid;
  return null;
}
