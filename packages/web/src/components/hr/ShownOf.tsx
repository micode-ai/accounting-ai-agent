'use client';

import React from 'react';
import { useHrT, fill } from './i18n';

/** "Showing N of total" when the server has more rows than one page. */
export function ShownOf({ shown, total }: { shown: number; total: number }) {
  const { t } = useHrT();
  if (total <= shown) return null;
  return <p className="text-xs text-gray-500">{fill(t.shownOf, { shown, total })}</p>;
}
