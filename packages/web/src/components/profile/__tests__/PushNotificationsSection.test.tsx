import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { PushNotificationsSection } from '../PushNotificationsSection';
import { usePushNotifications } from '@/hooks/usePushNotifications';
import en from '@/i18n/locales/en.json';

jest.mock('@/hooks/usePushNotifications', () => ({ usePushNotifications: jest.fn() }));
const mockHook = usePushNotifications as jest.Mock;

function hookState(overrides: Record<string, unknown>) {
  return {
    status: 'off',
    enable: jest.fn().mockResolvedValue(undefined),
    disable: jest.fn().mockResolvedValue(undefined),
    sendTest: jest.fn().mockResolvedValue(undefined),
    updatePrefs: jest.fn().mockResolvedValue(undefined),
    prefs: { enabled: true, leadDays: 3, devices: 1 },
    ...overrides,
  };
}

describe('PushNotificationsSection', () => {
  it('renders the install hint for needs-install', () => {
    mockHook.mockReturnValue(hookState({ status: 'needs-install' }));
    render(<PushNotificationsSection translations={en.push} />);
    expect(screen.getByText(en.push.needsInstall)).toBeInTheDocument();
    expect(screen.queryByText(en.push.enable)).not.toBeInTheDocument();
  });

  it('renders an enable button when off and calls enable', async () => {
    const state = hookState({ status: 'off' });
    mockHook.mockReturnValue(state);
    render(<PushNotificationsSection translations={en.push} />);
    fireEvent.click(screen.getByText(en.push.enable));
    await waitFor(() => expect(state.enable).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByText(en.push.enable).closest('button')).not.toBeDisabled());
  });

  it('renders a lead-days select with 1/3/7 when on and updates prefs', async () => {
    const state = hookState({ status: 'on' });
    mockHook.mockReturnValue(state);
    render(<PushNotificationsSection translations={en.push} />);
    const select = screen.getByLabelText(en.push.leadDaysLabel) as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.value)).toEqual(['1', '3', '7']);
    expect(select.value).toBe('3');
    fireEvent.change(select, { target: { value: '7' } });
    await waitFor(() => expect(state.updatePrefs).toHaveBeenCalledWith({ leadDays: 7 }));
    await waitFor(() => expect(select).not.toBeDisabled());
  });

  it('toggles reminders via updatePrefs({ enabled: false })', async () => {
    const state = hookState({ status: 'on' });
    mockHook.mockReturnValue(state);
    render(<PushNotificationsSection translations={en.push} />);
    const box = screen.getByLabelText(en.push.remindersLabel) as HTMLInputElement;
    expect(box.checked).toBe(true);
    fireEvent.click(box);
    await waitFor(() => expect(state.updatePrefs).toHaveBeenCalledWith({ enabled: false }));
    await waitFor(() => expect(box).not.toBeDisabled());
  });

  it('shows the no-device text when the test reaches nobody', async () => {
    mockHook.mockReturnValue(hookState({ status: 'on', sendTest: jest.fn().mockResolvedValue('none') }));
    render(<PushNotificationsSection translations={en.push} />);
    fireEvent.click(screen.getByText(en.push.sendTest));
    expect(await screen.findByText(en.push.testNone)).toBeInTheDocument();
  });

  it('shows the rate-limit text on 429', async () => {
    mockHook.mockReturnValue(hookState({ status: 'on', sendTest: jest.fn().mockResolvedValue('rate-limited') }));
    render(<PushNotificationsSection translations={en.push} />);
    fireEvent.click(screen.getByText(en.push.sendTest));
    expect(await screen.findByText(en.push.testRateLimited)).toBeInTheDocument();
  });

  it('renders no hint while loading', () => {
    mockHook.mockReturnValue(hookState({ status: 'loading' }));
    render(<PushNotificationsSection translations={en.push} />);
    expect(screen.queryByText(en.push.unsupported)).not.toBeInTheDocument();
  });
});
