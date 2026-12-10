import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReceiptActions } from '../ReceiptActions';
import { MessageBubble } from '../MessageBubble';
import * as ocr from '@/lib/api/ocr';

jest.mock('@/lib/api/ocr', () => ({
  ...jest.requireActual('@/lib/api/ocr'),
  addReceiptExpense: jest.fn(),
  cancelReceipt: jest.fn(),
}));

jest.mock('@/components/ui/markdown', () => ({
  MarkdownRenderer: ({ content }: { content: string }) => <div>{content}</div>,
}));
jest.mock('../TTSButton', () => ({ TTSButton: () => null }));

const t = { addExpense: 'Add as expense', cancel: 'Cancel', expired: 'Receipt expired', error: 'Generic error' };
const addMock = ocr.addReceiptExpense as jest.Mock;
const cancelMock = ocr.cancelReceipt as jest.Mock;

const httpError = (status: number, data: unknown = {}) =>
  Object.assign(new Error('http'), { isAxiosError: true, response: { status, data } });

function renderWithClient(ui: React.ReactElement) {
  const client = new QueryClient();
  const spy = jest.spyOn(client, 'invalidateQueries');
  return { spy, ...render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>) };
}

const actions = (
  <ReceiptActions ocrId="o1" messageId="m1" conversationId="c1" locale="en" translations={t} />
);

beforeEach(() => jest.clearAllMocks());

describe('ReceiptActions', () => {
  test('disables both buttons after first click (no double submit)', async () => {
    addMock.mockReturnValue(new Promise(() => {}));
    renderWithClient(actions);
    const add = screen.getByRole('button', { name: t.addExpense });
    fireEvent.click(add);
    fireEvent.click(add);
    expect(addMock).toHaveBeenCalledTimes(1);
    expect(addMock).toHaveBeenCalledWith('o1', { conversationId: 'c1', messageId: 'm1', locale: 'en' });
    expect(add).toBeDisabled();
    expect(screen.getByRole('button', { name: t.cancel })).toBeDisabled();
  });

  test('refreshes the conversation after success', async () => {
    cancelMock.mockResolvedValue(undefined);
    const { spy } = renderWithClient(actions);
    fireEvent.click(screen.getByRole('button', { name: t.cancel }));
    await waitFor(() => expect(spy).toHaveBeenCalledWith({ queryKey: ['conversation', 'c1'] }));
  });

  test('shows expired text on 404', async () => {
    addMock.mockRejectedValue(httpError(404, { error: 'expired' }));
    renderWithClient(actions);
    fireEvent.click(screen.getByRole('button', { name: t.addExpense }));
    expect(await screen.findByText(t.expired)).toBeInTheDocument();
  });

  test('409 is benign: refetches without showing an error', async () => {
    addMock.mockRejectedValue(httpError(409, { error: 'not_pending' }));
    const { spy } = renderWithClient(actions);
    fireEvent.click(screen.getByRole('button', { name: t.addExpense }));
    await waitFor(() => expect(spy).toHaveBeenCalled());
    expect(screen.queryByText(t.error)).not.toBeInTheDocument();
  });

  test('shows the API localized message and re-enables buttons on other errors', async () => {
    addMock.mockRejectedValue(httpError(502, { message: 'wFirma niedostępna' }));
    renderWithClient(actions);
    fireEvent.click(screen.getByRole('button', { name: t.addExpense }));
    expect(await screen.findByText('wFirma niedostępna')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: t.addExpense })).not.toBeDisabled();
  });
});

describe('MessageBubble receipt card', () => {
  const message = (ownerId: string) => ({
    id: 'm1',
    role: 'assistant' as const,
    content: 'Receipt card',
    timestamp: new Date().toISOString(),
    metadata: { receipt: { ocrId: 'o1', ownerId, status: 'pending' as const } },
  });
  const bubble = (ownerId: string, currentUserId: string) => (
    <MessageBubble
      message={message(ownerId)}
      translations={{ toolsUsed: 'Used:' }}
      toolsTranslations={{} as never}
      ttsTranslations={{ play: 'p', stop: 's' }}
      receiptContext={{ currentUserId, conversationId: 'c1', locale: 'en', translations: t }}
    />
  );

  test('shows actions for the owner', () => {
    renderWithClient(bubble('u1', 'u1'));
    expect(screen.getByRole('button', { name: t.addExpense })).toBeInTheDocument();
  });

  test('hides actions for a different ownerId', () => {
    renderWithClient(bubble('u1', 'u2'));
    expect(screen.queryByRole('button', { name: t.addExpense })).not.toBeInTheDocument();
  });
});
