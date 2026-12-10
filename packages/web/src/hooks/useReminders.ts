'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  answerSuggestion,
  createCustomReminder,
  deleteCustomReminder,
  dismissReminderHint,
  fetchReminders,
  setReminderStatus,
  setRuleOptOut,
  updateCustomReminder,
} from '@/lib/api/reminders';
import { CustomReminderInput, CustomReminderPatch, RemindersList } from '@/types/reminders.types';

export function useReminders(locale: string = 'pl') {
  const qc = useQueryClient();
  const queryKey = ['reminders', locale];

  const { data, isLoading } = useQuery({
    queryKey,
    queryFn: () => fetchReminders(locale),
    staleTime: 60 * 1000,
    retry: 1,
  });

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['reminders'] });
    qc.invalidateQueries({ queryKey: ['tax-deadlines-upcoming'] });
  };

  const statusMutation = useMutation({
    mutationFn: ({ key, status }: { key: string; status: 'done' | 'open' }) =>
      setReminderStatus(key, status),
    onMutate: async ({ key, status }) => {
      await qc.cancelQueries({ queryKey });
      const snapshot = qc.getQueryData<RemindersList>(queryKey);
      if (snapshot) {
        qc.setQueryData<RemindersList>(queryKey, {
          ...snapshot,
          items: snapshot.items.map((i) => (i.key === key ? { ...i, status } : i)),
        });
      }
      return { snapshot };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.snapshot) qc.setQueryData(queryKey, ctx.snapshot);
    },
    onSettled: invalidate,
  });

  const confirmMutation = useMutation({
    mutationFn: (key: string) => answerSuggestion(key, 'confirm'),
    onSettled: invalidate,
  });
  const rejectMutation = useMutation({
    mutationFn: (key: string) => answerSuggestion(key, 'reject'),
    onSettled: invalidate,
  });
  const optOutMutation = useMutation({
    mutationFn: ({ ruleGroup, optedOut }: { ruleGroup: string; optedOut: boolean }) =>
      setRuleOptOut(ruleGroup, optedOut),
    onSettled: invalidate,
  });
  const hintMutation = useMutation({
    mutationFn: (key: string) => dismissReminderHint(key),
    onSettled: invalidate,
  });
  const addMutation = useMutation({
    mutationFn: (input: CustomReminderInput) => createCustomReminder(input),
    onSettled: invalidate,
  });
  const updateMutation = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: CustomReminderPatch }) =>
      updateCustomReminder(id, patch),
    onSettled: invalidate,
  });
  const deleteMutation = useMutation({
    mutationFn: (id: string) => deleteCustomReminder(id),
    onSettled: invalidate,
  });

  return {
    data,
    isLoading,
    setStatus: (key: string, status: 'done' | 'open') =>
      statusMutation.mutateAsync({ key, status }),
    confirmSuggestion: (key: string) => confirmMutation.mutateAsync(key),
    rejectSuggestion: (key: string) => rejectMutation.mutateAsync(key),
    setOptOut: (ruleGroup: string, optedOut: boolean) =>
      optOutMutation.mutateAsync({ ruleGroup, optedOut }),
    dismissHint: (key: string) => hintMutation.mutateAsync(key),
    addCustom: (input: CustomReminderInput) => addMutation.mutateAsync(input),
    updateCustom: (id: string, patch: CustomReminderPatch) =>
      updateMutation.mutateAsync({ id, patch }),
    deleteCustom: (id: string) => deleteMutation.mutateAsync(id),
  };
}
