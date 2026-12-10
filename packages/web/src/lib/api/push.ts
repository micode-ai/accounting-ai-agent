import axios from 'axios';
import { API_URL } from '@/lib/config';

const getAuthHeaders = () => ({
  Authorization: `Bearer ${localStorage.getItem('token')}`,
});

export type LeadDays = 1 | 3 | 7;

export interface PushPreferences {
  enabled: boolean;
  leadDays: LeadDays;
  devices: number;
}

export interface PushSubscriptionPayload {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  userAgent?: string;
}

/** Thrown by getVapidPublicKey when the server has push disabled (HTTP 503). */
export class PushDisabledError extends Error {
  constructor() {
    super('push_disabled');
    this.name = 'PushDisabledError';
  }
}

export const getVapidPublicKey = async (): Promise<string> => {
  try {
    const response = await axios.get(`${API_URL}/api/push/vapid-public-key`, {
      headers: getAuthHeaders(),
    });
    return response.data.data.publicKey;
  } catch (err) {
    if (axios.isAxiosError(err) && err.response?.status === 503) {
      throw new PushDisabledError();
    }
    throw err;
  }
};

export const subscribePush = async (payload: PushSubscriptionPayload): Promise<void> => {
  await axios.post(`${API_URL}/api/push/subscriptions`, payload, {
    headers: getAuthHeaders(),
  });
};

export const unsubscribePush = async (endpoint: string): Promise<void> => {
  await axios.delete(`${API_URL}/api/push/subscriptions`, {
    headers: getAuthHeaders(),
    data: { endpoint },
  });
};

export const sendTestPush = async (): Promise<number> => {
  const response = await axios.post(
    `${API_URL}/api/push/test`,
    {},
    { headers: getAuthHeaders() }
  );
  return response.data.data.sent;
};

export const getPushPreferences = async (): Promise<PushPreferences> => {
  const response = await axios.get(`${API_URL}/api/push/preferences`, {
    headers: getAuthHeaders(),
  });
  return response.data.data;
};

export const updatePushPreferences = async (
  patch: Partial<Pick<PushPreferences, 'enabled' | 'leadDays'>>
): Promise<PushPreferences> => {
  const response = await axios.patch(`${API_URL}/api/push/preferences`, patch, {
    headers: getAuthHeaders(),
  });
  return response.data.data;
};
