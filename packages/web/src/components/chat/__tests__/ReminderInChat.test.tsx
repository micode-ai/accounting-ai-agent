import React from 'react';
import { render, screen } from '@testing-library/react';
import { MessageList } from '../MessageList';
import { MessageBubble } from '../MessageBubble';
import type { ChatMessage } from '@/hooks/useChat';

jest.mock('@/components/ui/markdown', () => ({
  MarkdownRenderer: ({ content }: { content: string }) => <div>{content}</div>,
}));
jest.mock('../TTSButton', () => ({ TTSButton: () => null }));
jest.mock('@/components/reminders/ReminderList', () => ({
  ReminderList: ({ locale, compact, onAsk }: { locale: string; compact?: boolean; onAsk?: unknown }) => (
    <div data-testid="reminder-list" data-locale={locale} data-compact={String(!!compact)} data-ask={String(!!onAsk)} />
  ),
}));

const msg = (id: string, role: 'user' | 'assistant', metadata?: ChatMessage['metadata']): ChatMessage => ({
  id, role, content: `content-${id}`, timestamp: '2026-12-11T10:00:00Z', metadata,
});

const tools = {
  companyInfo: '', contractors: '', financials: '', invoices: '', createContractor: '', updateContractor: '', deleteContractor: '',
};
const tts = { play: 'p', stop: 's' };
const receiptContext = { currentUserId: 'u1', conversationId: 'c1', locale: 'pl' as const, translations: {} as never };

beforeAll(() => {
  window.HTMLElement.prototype.scrollIntoView = jest.fn();
});

describe('MessageBubble reminders', () => {
  it('renders the compact reminder list when showReminders is set on an assistant message', () => {
    render(
      <MessageBubble
        message={msg('a', 'assistant', { reminders: true })}
        translations={{ toolsUsed: 'Tools' }}
        toolsTranslations={tools}
        ttsTranslations={tts}
        receiptContext={receiptContext}
        showReminders
      />,
    );
    const list = screen.getByTestId('reminder-list');
    expect(list).toHaveAttribute('data-locale', 'pl');
    expect(list).toHaveAttribute('data-compact', 'true');
    expect(list).toHaveAttribute('data-ask', 'false');
  });

  it('does not render it without showReminders', () => {
    render(
      <MessageBubble
        message={msg('a', 'assistant', { reminders: true })}
        translations={{ toolsUsed: 'Tools' }}
        toolsTranslations={tools}
        ttsTranslations={tts}
        receiptContext={receiptContext}
      />,
    );
    expect(screen.queryByTestId('reminder-list')).not.toBeInTheDocument();
  });
});

describe('MessageList reminders', () => {
  const baseProps = {
    isLoading: false,
    isLoadingConversation: false,
    translations: { emptyTitle: '', emptyDescription: '', thinking: '', toolsUsed: '' },
    toolsTranslations: tools,
    suggestionsTranslations: { vatRates: '', companyData: '', ipBox: '', zusPayment: '', unpaidInvoices: '', taxDeadlines: '' },
    ttsTranslations: tts,
    receiptContext,
  };

  it('shows the list only under the last reminders-flagged assistant message', () => {
    const messages = [
      msg('u1', 'user'),
      msg('a1', 'assistant', { reminders: true }),
      msg('u2', 'user'),
      msg('a2', 'assistant', { reminders: true }),
      msg('u3', 'user'),
      msg('a3', 'assistant'),
    ];
    render(<MessageList {...baseProps} messages={messages} />);
    const lists = screen.getAllByTestId('reminder-list');
    expect(lists).toHaveLength(1);
    expect(screen.getByText('content-a2').closest('.max-w-\\[85\\%\\]')).toContainElement(lists[0]);
  });

  it('shows no list when no message is flagged', () => {
    render(<MessageList {...baseProps} messages={[msg('u1', 'user'), msg('a1', 'assistant')]} />);
    expect(screen.queryByTestId('reminder-list')).not.toBeInTheDocument();
  });
});
