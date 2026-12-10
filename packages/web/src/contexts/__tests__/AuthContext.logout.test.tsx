import React from 'react';
import { renderHook, act, waitFor } from '@testing-library/react';
import axios from 'axios';
import { AuthProvider, useAuth } from '../AuthContext';
import { unsubscribeCurrentDeviceOnLogout } from '@/lib/push-device';

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('@/lib/queryClient', () => ({ clearQueryCache: jest.fn() }));
jest.mock('@/lib/push-device', () => ({ unsubscribeCurrentDeviceOnLogout: jest.fn() }));
jest.mock('axios', () => {
  const instance = {
    get: jest.fn(),
    post: jest.fn(),
    interceptors: { response: { use: jest.fn(() => 1), eject: jest.fn() } },
  };
  return { __esModule: true, default: instance, ...instance };
});

const mockedAxios = axios as unknown as { get: jest.Mock; post: jest.Mock };
const cleanup = unsubscribeCurrentDeviceOnLogout as jest.Mock;
const wrapper = ({ children }: { children: React.ReactNode }) => <AuthProvider>{children}</AuthProvider>;

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.setItem('token', 'tok');
  localStorage.setItem('refreshToken', 'ref');
  mockedAxios.get.mockResolvedValue({ data: { success: true, data: { id: 'u1', email: 'a@b.c' } } });
  mockedAxios.post.mockResolvedValue({ data: { success: true } });
});

describe('AuthContext logout', () => {
  it('unsubscribes this device from push before invalidating the session and clearing the token', async () => {
    const order: string[] = [];
    cleanup.mockImplementation(async () => {
      order.push(`push-cleanup token=${localStorage.getItem('token')}`);
    });
    mockedAxios.post.mockImplementation(async (url: string) => {
      order.push(url.endsWith('/api/auth/logout') ? 'auth-logout' : url);
      return { data: { success: true } };
    });
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));

    await act(async () => {
      await result.current.logout();
    });

    expect(order).toEqual(['push-cleanup token=tok', 'auth-logout']);
    expect(localStorage.getItem('token')).toBeNull();
    expect(mockPush).toHaveBeenCalledWith('/login');
  });

  it('skips push cleanup when there is no session token', async () => {
    localStorage.removeItem('token');
    const { result } = renderHook(() => useAuth(), { wrapper });
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    await act(async () => {
      await result.current.logout();
    });
    expect(cleanup).not.toHaveBeenCalled();
    expect(mockPush).toHaveBeenCalledWith('/login');
  });
});
