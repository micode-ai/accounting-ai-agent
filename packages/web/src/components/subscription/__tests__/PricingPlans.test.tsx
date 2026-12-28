import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { PricingPlans } from '../PricingPlans';
import { useSubscription } from '@/hooks/useSubscription';
import { usePlayAltBilling, type UsePlayAltBillingReturn } from '@/hooks/usePlayAltBilling';
import en from '@/i18n/locales/en.json';

jest.mock('@/contexts/LocaleContext', () => ({ useLocale: () => ({ locale: 'en' }) }));
jest.mock('@/hooks/useSubscription', () => ({ useSubscription: jest.fn() }));
jest.mock('@/hooks/usePlayAltBilling', () => ({ usePlayAltBilling: jest.fn() }));
jest.mock('../PlayCheckoutReturnNotice', () => ({ PlayCheckoutReturnNotice: () => null }));
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a>,
}));
let mockSearch = '';
jest.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams(mockSearch) }));

const mockUseSubscription = useSubscription as jest.Mock;
const mockUsePlayAlt = usePlayAltBilling as jest.Mock;
const t = en.subscription;

const checkout = jest.fn();
const startCheckout = jest.fn();

function subscription(overrides: Record<string, unknown> = {}) {
  return {
    subscription: { plan: 'free' },
    plans: [{ id: 'pro', priceMonthly: 4900, priceYearly: 49000 }],
    isLoading: false,
    isCheckingOut: false,
    checkout,
    checkoutError: null,
    isPro: false,
    ...overrides,
  };
}

function playAlt(overrides: Partial<UsePlayAltBillingReturn> = {}): UsePlayAltBillingReturn {
  return {
    playApp: false,
    available: false,
    purchasesHidden: false,
    isLoading: false,
    startCheckout,
    pending: false,
    errorCode: null,
    error: null,
    ...overrides,
  };
}

const PLAY_HIDDEN = { playApp: true, purchasesHidden: true };
const PLAY_AVAILABLE = { playApp: true, available: true };

const upgradeButton = () => screen.getByRole('button', { name: t.upgradeToPro });

beforeEach(() => {
  jest.resetAllMocks();
  mockSearch = '';
  process.env.NEXT_PUBLIC_STRIPE_PRICE_PRO_MONTHLY = 'price_monthly';
  process.env.NEXT_PUBLIC_STRIPE_PRICE_PRO_YEARLY = 'price_yearly';
  mockUseSubscription.mockReturnValue(subscription());
});

describe('PricingPlans on the web', () => {
  it('shows prices and checks out through Stripe', () => {
    mockUsePlayAlt.mockReturnValue(playAlt());
    render(<PricingPlans />);
    expect(screen.getByText(/49/)).toBeInTheDocument();
    fireEvent.click(upgradeButton());
    expect(checkout).toHaveBeenCalledWith('price_monthly');
    expect(startCheckout).not.toHaveBeenCalled();
  });

  it('auto-starts checkout when coming from registration', () => {
    jest.useFakeTimers();
    mockSearch = 'autoCheckout=true&billingPeriod=yearly';
    mockUsePlayAlt.mockReturnValue(playAlt());
    render(<PricingPlans />);
    act(() => {
      jest.advanceTimersByTime(600);
    });
    expect(checkout).toHaveBeenCalledWith('price_yearly');
    jest.useRealTimers();
  });
});

describe('PricingPlans in the Play app without alternative billing', () => {
  it('keeps today’s notice: no prices and no checkout', () => {
    mockUsePlayAlt.mockReturnValue(playAlt(PLAY_HIDDEN));
    render(<PricingPlans />);
    expect(screen.getByText(t.playApp.purchasesUnavailableTitle)).toBeInTheDocument();
    expect(screen.queryByText(/49/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: t.upgradeToPro })).not.toBeInTheDocument();
  });

  it('shows a spinner (not the notice) while the billing status loads', () => {
    mockUsePlayAlt.mockReturnValue(playAlt({ ...PLAY_HIDDEN, isLoading: true }));
    render(<PricingPlans />);
    expect(screen.queryByText(t.playApp.purchasesUnavailableTitle)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: t.upgradeToPro })).not.toBeInTheDocument();
  });
});

describe('PricingPlans in the Play app with alternative billing', () => {
  it('shows the same prices as the web and checks out through the native bridge', () => {
    mockUsePlayAlt.mockReturnValue(playAlt(PLAY_AVAILABLE));
    render(<PricingPlans />);
    expect(screen.getByText(/49/)).toBeInTheDocument();
    fireEvent.click(upgradeButton());
    expect(startCheckout).toHaveBeenCalledWith('price_monthly');
    expect(checkout).not.toHaveBeenCalled();
  });

  it('uses the yearly price id when yearly is selected', () => {
    mockUsePlayAlt.mockReturnValue(playAlt(PLAY_AVAILABLE));
    render(<PricingPlans />);
    fireEvent.click(screen.getByRole('button', { name: new RegExp(t.yearly) }));
    fireEvent.click(upgradeButton());
    expect(startCheckout).toHaveBeenCalledWith('price_yearly');
  });

  it('never auto-starts checkout (the native flow needs a tap)', () => {
    jest.useFakeTimers();
    mockSearch = 'autoCheckout=true&billingPeriod=monthly';
    mockUsePlayAlt.mockReturnValue(playAlt(PLAY_AVAILABLE));
    render(<PricingPlans />);
    act(() => {
      jest.advanceTimersByTime(1000);
    });
    expect(startCheckout).not.toHaveBeenCalled();
    expect(checkout).not.toHaveBeenCalled();
    jest.useRealTimers();
  });

  it('disables the button while the intent is pending', () => {
    mockUsePlayAlt.mockReturnValue(playAlt({ ...PLAY_AVAILABLE, pending: true }));
    render(<PricingPlans />);
    expect(screen.getByRole('button', { name: new RegExp(t.processing) })).toBeDisabled();
  });

  it('shows the localized bridge error instead of the Stripe one', () => {
    const message = t.playApp.altBillingErrors.already_subscribed;
    mockUsePlayAlt.mockReturnValue(
      playAlt({ ...PLAY_AVAILABLE, errorCode: 'already_subscribed', error: message })
    );
    mockUseSubscription.mockReturnValue(subscription({ checkoutError: new Error('stripe') }));
    render(<PricingPlans />);
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(screen.queryByText(t.checkoutError)).not.toBeInTheDocument();
  });
});
