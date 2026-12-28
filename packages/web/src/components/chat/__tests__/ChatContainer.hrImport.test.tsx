import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const sendMessage = jest.fn();
const uploadFinancialStatement = jest.fn();
const uploadHrImport = jest.fn();

jest.mock('@/hooks/useChat', () => ({
  useChat: () => ({
    conversations: [],
    currentConversation: null,
    currentConversationId: null,
    messages: [],
    isLoading: false,
    isRecovering: false,
    isLoadingConversations: false,
    isLoadingConversation: false,
    isCreatingConversation: false,
    errorMessage: null,
    clearError: jest.fn(),
    sendMessage,
    createConversation: jest.fn(),
    selectConversation: jest.fn(),
    deleteConversation: jest.fn(),
    sharedConversations: [],
    latestTTS: null,
    clearTTS: jest.fn(),
    shareConversation: jest.fn(),
    unshareConversation: jest.fn(),
  }),
}));
jest.mock('@/lib/api/financial-statements', () => ({
  uploadFinancialStatement: (...args: unknown[]) => uploadFinancialStatement(...args),
}));
jest.mock('@/lib/api/hr-import', () => ({
  ...jest.requireActual('@/lib/api/hr-import'),
  uploadHrImport: (...args: unknown[]) => uploadHrImport(...args),
}));
jest.mock('@/contexts/LocaleContext', () => ({
  useLocale: () => ({ locale: 'pl', setLocale: jest.fn() }),
}));
jest.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));
jest.mock('@/contexts/TTSContext', () => ({
  TTSProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useAutoSpeak: () => ({ triggerAutoSpeak: jest.fn(), shouldAutoSpeak: false }),
  useTTS: () => ({ ttsEnabled: false }),
}));
jest.mock('@/hooks/useAiBudget', () => ({ useAiBudgetStatus: () => ({ data: undefined }) }));
jest.mock('@/hooks/useSubscription', () => ({
  useSubscription: () => ({ isPro: true, isLoading: false }),
}));
jest.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: jest.fn() }),
}));
jest.mock('@/lib/api/auth', () => ({ markFirstLoginComplete: jest.fn() }));
jest.mock('@/hooks/usePlayAltBilling', () => ({ usePlayAltBilling: () => ({ purchasesHidden: false }) }));
jest.mock('@/components/subscription/PlayCheckoutReturnNotice', () => ({ PlayCheckoutReturnNotice: () => null }));
jest.mock('next/link', () => ({ __esModule: true, default: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
jest.mock('@/components/ui/app-version', () => ({ AppVersion: () => null }));
jest.mock('@/components/subscription', () => ({ CurrentPlanBadge: () => null, UsageWidget: () => null }));
jest.mock('@/components/onboarding/WfirmaWelcomeModal', () => ({ WfirmaWelcomeModal: () => null }));
jest.mock('@/components/reminders/ReminderList', () => ({ ReminderList: () => null }));
jest.mock('@/components/organization/OrganizationPanel', () => ({ OrganizationPanel: () => null }));
jest.mock('../ConversationList', () => ({ ConversationList: () => null }));
jest.mock('../MessageList', () => ({ MessageList: () => null }));
jest.mock('../ChatHeader', () => ({ ChatHeader: () => null }));
jest.mock('../SharePrivateDataDialog', () => ({ SharePrivateDataDialog: () => null }));
jest.mock('../AIMemoryPanel', () => ({ AIMemoryPanel: () => null }));
jest.mock('../PromptShortcutsPanel', () => ({ PromptShortcutsPanel: () => null }));

import { ChatContainer } from '../ChatContainer';

const choose = (name: string, type: string) => {
  const file = new File(['x'], name, { type });
  fireEvent.change(screen.getByTestId('statement-file-input'), { target: { files: [file] } });
  return file;
};
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const axiosError = (status: number, error: string) => ({ isAxiosError: true, response: { status, data: { error } } });

describe('ChatContainer wFirma HR import', () => {
  beforeEach(() => {
    sendMessage.mockReset().mockResolvedValue(undefined);
    uploadHrImport.mockReset();
    uploadFinancialStatement.mockReset();
  });

  test('an xlsx goes to the HR import first and sends the auto message', async () => {
    uploadHrImport.mockResolvedValue({ importId: 'imp-1', kind: 'payroll', status: 'applied' });
    render(<ChatContainer />);
    const file = choose('Tabela_13122026.xlsx', XLSX);
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(uploadHrImport).toHaveBeenCalledWith(file, 'pl');
    expect(uploadFinancialStatement).not.toHaveBeenCalled();
    expect(sendMessage.mock.calls[0][0]).toBe('Wgrałem plik z wFirma (listy płac). Pokaż, co się zaimportowało i co czeka na potwierdzenie.');
  });

  test('a csv goes to the HR import', async () => {
    uploadHrImport.mockResolvedValue({ importId: 'imp-1', kind: 'employees', status: 'applied' });
    render(<ChatContainer />);
    choose('pracownicy.csv', 'text/csv');
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(sendMessage.mock.calls[0][0]).toContain('pracownicy');
  });

  test('falls back to the statement upload when the xlsx is not an HR file', async () => {
    uploadHrImport.mockRejectedValue(axiosError(422, 'not_hr_file'));
    uploadFinancialStatement.mockResolvedValue({ kind: 'interim', periodFrom: '2026-01-01', periodTo: '2026-12-12', fiscalYear: 2026 });
    render(<ChatContainer />);
    choose('rzis.xlsx', XLSX);
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(uploadFinancialStatement).toHaveBeenCalled();
    expect(sendMessage.mock.calls[0][0]).toContain('RZiS');
  });

  test('a member sees the admin-only message and nothing is sent', async () => {
    uploadHrImport.mockRejectedValue(axiosError(403, 'hr_admin_only'));
    render(<ChatContainer />);
    choose('Tabela.xlsx', XLSX);
    expect(await screen.findByText(/administrator/i)).toBeInTheDocument();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(uploadFinancialStatement).not.toHaveBeenCalled();
  });

  test('another HR error shows the error banner', async () => {
    uploadHrImport.mockRejectedValue(axiosError(500, 'import_failed'));
    render(<ChatContainer />);
    choose('Tabela.xlsx', XLSX);
    expect(await screen.findByText(/wFirma/)).toBeInTheDocument();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  test('the statement input also accepts csv', () => {
    render(<ChatContainer />);
    expect(screen.getByTestId('statement-file-input').getAttribute('accept')).toContain('.csv');
  });
});
