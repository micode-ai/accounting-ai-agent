import React from 'react';
import { render, screen } from '@testing-library/react';
import { MessageBubble } from '../MessageBubble';
import type { ChatMessage } from '@/hooks/useChat';

jest.mock('@/components/ui/markdown', () => ({ MarkdownRenderer: ({ content }: { content: string }) => <div>{content}</div> }));
jest.mock('../TTSButton', () => ({ TTSButton: () => null }));
jest.mock('../ChatPayslips', () => ({
  ChatPayslips: ({ attachments, locale }: { attachments: unknown[]; locale: string }) => (
    <div data-testid="payslips" data-count={attachments.length} data-locale={locale} />
  ),
}));

const tools = { companyInfo: '', contractors: '', financials: '', invoices: '', createContractor: '', updateContractor: '', deleteContractor: '' };
const receiptContext = { currentUserId: 'u1', conversationId: 'c1', locale: 'ru' as const, translations: {} as never };
const payslips = [{ kind: 'record' as const, recordId: 'r1', period: '2026-11' }];
const msg = (role: 'user' | 'assistant', metadata?: ChatMessage['metadata']): ChatMessage =>
  ({ id: 'm', role, content: 'c', timestamp: '2026-12-15T10:00:00Z', metadata });
const renderBubble = (m: ChatMessage) =>
  render(<MessageBubble message={m} translations={{ toolsUsed: 'T' }} toolsTranslations={tools} ttsTranslations={{ play: 'p', stop: 's' }} receiptContext={receiptContext} />);

describe('MessageBubble payslips', () => {
  it('renders the payslip buttons under an assistant answer, in the chat language', () => {
    renderBubble(msg('assistant', { payslips }));
    expect(screen.getByTestId('payslips')).toHaveAttribute('data-count', '1');
    expect(screen.getByTestId('payslips')).toHaveAttribute('data-locale', 'ru');
  });

  it('nothing without attachments or on a user message', () => {
    renderBubble(msg('assistant'));
    renderBubble(msg('user', { payslips }));
    expect(screen.queryByTestId('payslips')).toBeNull();
  });
});
