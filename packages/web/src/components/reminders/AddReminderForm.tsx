'use client';

import { useId, useState } from 'react';
import type { CustomReminderPatch } from '@/types/reminders.types';

export interface ReminderFormInitial {
  title: string;
  note?: string;
  date: string;
  repeat?: 'none' | 'monthly';
}

interface AddReminderFormProps {
  t: Record<string, string>;
  initial?: ReminderFormInitial;
  /** Add mode always sends title + date; edit mode sends `date` only when it was changed */
  onSubmit: (input: CustomReminderPatch) => Promise<unknown>;
  onCancel: () => void;
}

const inputCls =
  'w-full min-w-0 px-2 py-1 text-xs rounded border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100';

export function AddReminderForm({ t, initial, onSubmit, onCancel }: AddReminderFormProps) {
  const isEdit = !!initial;
  const uid = useId();
  const ids = { title: `${uid}-title`, date: `${uid}-date`, note: `${uid}-note` };
  const [title, setTitle] = useState(initial?.title ?? '');
  const [date, setDate] = useState(initial?.date ?? '');
  const [note, setNote] = useState(initial?.note ?? '');
  const [repeat, setRepeat] = useState(initial?.repeat === 'monthly');
  const [errors, setErrors] = useState<{ title?: string; date?: string; form?: string }>({});
  const [pending, setPending] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = title.trim();
    const next: typeof errors = {};
    if (!trimmed) next.title = t.errorTitleRequired;
    else if (trimmed.length > 120) next.title = t.errorTitleLong;
    if (!date) next.date = t.errorDateRequired;
    setErrors(next);
    if (next.title || next.date) return;

    const trimmedNote = note.trim();
    const input: CustomReminderPatch = { title: trimmed };
    // Editing an occurrence of a monthly reminder must not move its anchor: send the date only if changed
    if (!isEdit || date !== initial.date) input.date = date;
    if (isEdit) {
      input.note = trimmedNote;
      input.repeat = repeat ? 'monthly' : 'none';
    } else {
      if (trimmedNote) input.note = trimmedNote;
      if (repeat) input.repeat = 'monthly';
    }
    setPending(true);
    try {
      await onSubmit(input);
    } catch {
      setErrors({ form: t.errorGeneric });
      setPending(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} noValidate className="space-y-1.5 p-2 rounded-lg bg-gray-50 dark:bg-gray-700/50">
      <div>
        <label className="block text-xs text-gray-600 dark:text-gray-300" htmlFor={ids.title}>
          {t.fieldTitle}
        </label>
        <input
          id={ids.title}
          className={inputCls}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          maxLength={200}
        />
        {errors.title && <p className="text-xs text-red-600 dark:text-red-400">{errors.title}</p>}
      </div>
      <div>
        <label className="block text-xs text-gray-600 dark:text-gray-300" htmlFor={ids.date}>
          {t.fieldDate}
        </label>
        <input
          id={ids.date}
          type="date"
          className={inputCls}
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
        {errors.date && <p className="text-xs text-red-600 dark:text-red-400">{errors.date}</p>}
      </div>
      <div>
        <label className="block text-xs text-gray-600 dark:text-gray-300" htmlFor={ids.note}>
          {t.fieldNote}
        </label>
        <input id={ids.note} className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} />
      </div>
      <label className="flex items-center gap-1.5 text-xs text-gray-700 dark:text-gray-300">
        <input type="checkbox" checked={repeat} onChange={(e) => setRepeat(e.target.checked)} />
        {t.fieldRepeat}
      </label>
      {errors.form && <p className="text-xs text-red-600 dark:text-red-400">{errors.form}</p>}
      <div className="flex flex-wrap gap-1.5">
        <button
          type="submit"
          disabled={pending}
          className="px-2.5 py-1 text-xs rounded bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
        >
          {t.save}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="px-2.5 py-1 text-xs rounded border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300"
        >
          {t.cancel}
        </button>
      </div>
    </form>
  );
}
