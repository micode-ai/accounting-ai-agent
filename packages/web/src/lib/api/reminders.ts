import { apiClient } from './api-client';
import { API_ENDPOINTS } from './endpoints';
import {
  CustomReminderInput,
  CustomReminderPatch,
  RemindersList,
} from '@/types/reminders.types';

const R = API_ENDPOINTS.REMINDERS;

export function fetchReminders(locale: string, from?: string, to?: string): Promise<RemindersList> {
  const params = new URLSearchParams({ locale });
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  return apiClient.get<RemindersList>(`${R.LIST}?${params.toString()}`);
}

export const setReminderStatus = (key: string, status: 'done' | 'open') =>
  apiClient.put<unknown>(R.ITEM_STATUS(key), { status });

export const answerSuggestion = (key: string, action: 'confirm' | 'reject') =>
  apiClient.post<unknown>(R.ITEM_SUGGESTION(key), { action });

export const setRuleOptOut = (ruleGroup: string, optedOut: boolean) =>
  apiClient.put<unknown>(R.RULE_OPT_OUT(ruleGroup), { optedOut });

export const dismissReminderHint = (hintKey: string) =>
  apiClient.post<unknown>(R.HINT_DISMISS(hintKey));

export const createCustomReminder = (input: CustomReminderInput) =>
  apiClient.post<unknown>(R.CUSTOM, input);

export const updateCustomReminder = (id: string, patch: CustomReminderPatch) =>
  apiClient.patch<unknown>(R.CUSTOM_ITEM(id), patch);

export const deleteCustomReminder = (id: string) => apiClient.delete<unknown>(R.CUSTOM_ITEM(id));
