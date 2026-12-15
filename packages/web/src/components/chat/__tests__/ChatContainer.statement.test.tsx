import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const sendMessage = jest.fn();
const uploadFinancialStatement = jest.fn();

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

const chooseXml = () => {
  const file = new File(['<x/>'], 's.xml', { type: 'text/xml' });
  fireEvent.change(screen.getByTestId('statement-file-input'), { target: { files: [file] } });
  return file;
};

describe('ChatContainer financial statement upload', () => {
  beforeEach(() => {
    sendMessage.mockResolvedValue(undefined);
  });

  test('sends the localized auto message with the fiscal year after upload', async () => {
    uploadFinancialStatement.mockResolvedValue({ fiscalYear: 2025 });
    render(<ChatContainer />);
    const file = chooseXml();
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(uploadFinancialStatement).toHaveBeenCalledWith(file, 'pl');
    expect(sendMessage.mock.calls[0][0]).toBe(
      'Wgrałem sprawozdanie finansowe za 2025. Wyjaśnij, jak zamknął się rok.'
    );
  });

  test('annual auto message unchanged for kind annual', async () => {
    uploadFinancialStatement.mockResolvedValue({ kind: 'annual', fiscalYear: 2025, periodTo: '2025-12-31' });
    render(<ChatContainer />);
    chooseXml();
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(sendMessage.mock.calls[0][0]).toBe(
      'Wgrałem sprawozdanie finansowe za 2025. Wyjaśnij, jak zamknął się rok.'
    );
  });

  test('sends the year-to-date interim auto message when the period starts on 1 January', async () => {
    uploadFinancialStatement.mockResolvedValue({
      kind: 'interim',
      periodFrom: '2026-01-01',
      periodTo: '2026-12-12',
      fiscalYear: 2026,
    });
    render(<ChatContainer />);
    chooseXml();
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(sendMessage.mock.calls[0][0]).toBe(
      'Wgrałem RZiS śródroczny na 12.12.2026. Jaki mam wynik od początku roku?'
    );
  });

  test('sends the period interim auto message when the period does not start on 1 January', async () => {
    uploadFinancialStatement.mockResolvedValue({
      kind: 'interim',
      periodFrom: '2026-11-01',
      periodTo: '2026-11-30',
      fiscalYear: 2026,
    });
    render(<ChatContainer />);
    chooseXml();
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(sendMessage.mock.calls[0][0]).toBe(
      'Wgrałem RZiS śródroczny za okres 01.11.2026 – 30.11.2026. Omów wynik.'
    );
  });

  test('statement input accepts xml and xlsx', () => {
    render(<ChatContainer />);
    const accept = screen.getByTestId('statement-file-input').getAttribute('accept') ?? '';
    expect(accept).toContain('.xml');
    expect(accept).toContain('.xlsx');
  });

  test('shows the server message and does not send when the upload fails', async () => {
    uploadFinancialStatement.mockRejectedValue({
      isAxiosError: true,
      response: { data: { message: 'Nieobsługiwany format' } },
    });
    render(<ChatContainer />);
    chooseXml();
    expect(await screen.findByText('Nieobsługiwany format')).toBeInTheDocument();
    expect(sendMessage).not.toHaveBeenCalled();
  });
});
