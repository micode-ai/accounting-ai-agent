import React from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import axios, { AxiosError, AxiosHeaders } from 'axios';
import { useChat, findRecoveredReply, isConnectionDrop, ChatMessage } from '../useChat';

const CONV_ID = 'conv-1';

const msg = (role: ChatMessage['role'], content: string): ChatMessage => ({
  id: `${role}-${content}`,
  role,
  content,
  timestamp: '2026-12-10T18:04:17.280Z',
});

const dropError = () =>
  new AxiosError('Network Error', 'ERR_NETWORK', { headers: new AxiosHeaders() });

const serverError = () => {
  const config = { headers: new AxiosHeaders() };
  return new AxiosError('Request failed', 'ERR_BAD_RESPONSE', config, undefined, {
    status: 500,
    statusText: 'Internal Server Error',
    headers: {},
    config,
    data: { message: 'AI provider failed' },
  });
};

const wrapper = ({ children }: { children: React.ReactNode }) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
};

describe('findRecoveredReply', () => {
  const before = [msg('user', 'hi'), msg('assistant', 'hello')];

  it('finds the saved question followed by an answer after the baseline', () => {
    const after = [...before, msg('user', 'Какие есть напоминания'), msg('assistant', 'Найдено')];
    expect(findRecoveredReply(after, 2, 'Какие есть напоминания')).toBe(true);
  });

  it('waits while only the question is saved', () => {
    const after = [...before, msg('user', 'Какие есть напоминания')];
    expect(findRecoveredReply(after, 2, 'Какие есть напоминания')).toBe(false);
  });

  it('ignores an identical older question before the baseline', () => {
    const history = [msg('user', 'same'), msg('assistant', 'old answer')];
    expect(findRecoveredReply(history, 2, 'same')).toBe(false);
  });
});

describe('isConnectionDrop', () => {
  it('is true only when no HTTP response arrived', () => {
    expect(isConnectionDrop(dropError())).toBe(true);
    expect(isConnectionDrop(serverError())).toBe(false);
    expect(isConnectionDrop(new Error('x'))).toBe(false);
  });
});

describe('useChat send after a dropped connection', () => {
  const history = [msg('user', 'hi'), msg('assistant', 'hello')];
  let getSpy: jest.SpyInstance;
  let postSpy: jest.SpyInstance;

  const mockGet = (conversationMessages: () => ChatMessage[]) => {
    getSpy.mockImplementation(async (url: string) => {
      if (url.endsWith(`/conversations/${CONV_ID}`)) {
        return { data: { data: { id: CONV_ID, userId: 'u', title: 't', messages: conversationMessages(), createdAt: '', updatedAt: '' } } };
      }
      if (url.endsWith('/conversations')) {
        return { data: { data: [{ id: CONV_ID, title: 't', messageCount: 2, createdAt: '', updatedAt: '' }] } };
      }
      return { data: { data: [] } };
    });
  };

  beforeEach(() => {
    getSpy = jest.spyOn(axios, 'get');
    postSpy = jest.spyOn(axios, 'post');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('keeps the message, shows no error and picks up the server-saved reply', async () => {
    let serverMessages = history;
    mockGet(() => serverMessages);
    postSpy.mockRejectedValue(dropError());

    const { result } = renderHook(() => useChat(), { wrapper });
    await waitFor(() => expect(result.current.currentConversationId).toBe(CONV_ID));
    await waitFor(() => expect(result.current.messages).toHaveLength(2));

    await act(async () => {
      await result.current.sendMessage('Какие есть напоминания');
    });

    await waitFor(() => expect(result.current.isRecovering).toBe(true));
    expect(result.current.errorMessage).toBeNull();
    expect(result.current.isLoading).toBe(true);
    expect(result.current.messages.at(-1)?.content).toBe('Какие есть напоминания');

    // The server finished the dropped request and saved both messages
    serverMessages = [...history, msg('user', 'Какие есть напоминания'), msg('assistant', 'Найдено')];
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await waitFor(() => expect(result.current.isRecovering).toBe(false));
    expect(result.current.errorMessage).toBeNull();
    expect(result.current.messages.map((m) => m.content)).toEqual([
      'hi',
      'hello',
      'Какие есть напоминания',
      'Найдено',
    ]);
    expect(postSpy).toHaveBeenCalledTimes(1);
  });

  it('still reports server errors immediately', async () => {
    mockGet(() => history);
    postSpy.mockRejectedValue(serverError());

    const { result } = renderHook(() => useChat(), { wrapper });
    await waitFor(() => expect(result.current.messages).toHaveLength(2));

    await act(async () => {
      await result.current.sendMessage('test');
    });

    await waitFor(() => expect(result.current.errorMessage).toBe('AI provider failed'));
    expect(result.current.isRecovering).toBe(false);
    expect(result.current.messages).toHaveLength(2);
  });
});

describe('useChat reminders refresh', () => {
  const history = [msg('user', 'hi'), msg('assistant', 'hello')];
  const setup = (reminders: boolean) => {
    jest.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith(`/conversations/${CONV_ID}`)) {
        return { data: { data: { id: CONV_ID, userId: 'u', title: 't', messages: history, createdAt: '', updatedAt: '' } } };
      }
      if (url.endsWith('/conversations')) {
        return { data: { data: [{ id: CONV_ID, title: 't', messageCount: 2, createdAt: '', updatedAt: '' }] } };
      }
      return { data: { data: [] } };
    });
    jest.spyOn(axios, 'post').mockResolvedValue({
      data: { data: { userMessage: msg('user', 'q'), assistantMessage: { ...msg('assistant', 'a'), metadata: reminders ? { reminders: true } : {} } } },
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const spy = jest.spyOn(qc, 'invalidateQueries');
    const w = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    return { spy, w };
  };
  afterEach(() => jest.restoreAllMocks());

  it('invalidates reminders and tax deadlines after a reminder answer', async () => {
    const { spy, w } = setup(true);
    const { result } = renderHook(() => useChat(), { wrapper: w });
    await waitFor(() => expect(result.current.messages).toHaveLength(2));
    await act(async () => { await result.current.sendMessage('q'); });
    await waitFor(() => expect(spy).toHaveBeenCalledWith({ queryKey: ['reminders'] }));
    expect(spy).toHaveBeenCalledWith({ queryKey: ['tax-deadlines-upcoming'] });
  });

  it('does not invalidate them for other answers', async () => {
    const { spy, w } = setup(false);
    const { result } = renderHook(() => useChat(), { wrapper: w });
    await waitFor(() => expect(result.current.messages).toHaveLength(2));
    await act(async () => { await result.current.sendMessage('q'); });
    await waitFor(() => expect(spy).toHaveBeenCalledWith({ queryKey: ['subscription-usage'] }));
    expect(spy).not.toHaveBeenCalledWith({ queryKey: ['reminders'] });
  });
});
