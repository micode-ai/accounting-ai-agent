import { render, screen } from '@testing-library/react';
import { GooglePlayBadge, GooglePlayTrademark } from '../GooglePlayBadge';
import { HeroSection } from '../HeroSection';
import { CTASection } from '../CTASection';
import { LandingFooter } from '../LandingFooter';
import { PLAY_STORE_URL } from '@/lib/app-links';

let mockLocale: 'pl' | 'en' | 'ru' = 'pl';
jest.mock('@/contexts/LocaleContext', () => ({
  useLocale: () => ({ locale: mockLocale, setLocale: jest.fn() }),
}));

function playBadges(container: HTMLElement) {
  return container.querySelectorAll(`a[href="${PLAY_STORE_URL}"]`);
}

beforeEach(() => {
  mockLocale = 'pl';
  sessionStorage.clear();
  window.history.replaceState({}, '', '/');
});

describe('GooglePlayBadge', () => {
  it.each([
    ['pl', 'Pobierz z Google Play'],
    ['en', 'Get it on Google Play'],
    ['ru', 'Скачать из Google Play'],
  ] as const)('shows the official %s badge linking to the Play listing', (locale, alt) => {
    mockLocale = locale;
    render(<GooglePlayBadge />);
    const img = screen.getByRole('img', { name: alt });
    expect(img).toHaveAttribute('src', `/badges/google-play/${locale}.png`);
    expect(img).toHaveAttribute('width', '165');
    expect(img).toHaveAttribute('height', '64');
    const link = img.closest('a')!;
    expect(link).toHaveAttribute('href', PLAY_STORE_URL);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
  });

  it('renders the caption above the badge', () => {
    render(<GooglePlayBadge caption="Aplikacja na Androida" />);
    expect(screen.getByText('Aplikacja na Androida')).toBeInTheDocument();
  });

  it('renders nothing inside the Play app (TWA launch URL)', () => {
    window.history.replaceState({}, '', '/?source=twa');
    const { container } = render(
      <>
        <GooglePlayBadge caption="Aplikacja na Androida" />
        <GooglePlayTrademark />
      </>,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('stays hidden after navigating away within the Play app session', () => {
    sessionStorage.setItem('eka:play-app', '1');
    const { container } = render(<GooglePlayBadge />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('landing placements', () => {
  it('shows the badge in the hero, the final CTA and the footer', () => {
    const hero = render(<HeroSection />);
    expect(playBadges(hero.container)).toHaveLength(1);
    const cta = render(<CTASection />);
    expect(playBadges(cta.container)).toHaveLength(1);
    const footer = render(<LandingFooter />);
    expect(playBadges(footer.container)).toHaveLength(1);
  });

  it('carries the Google trademark attribution in the footer', () => {
    render(<LandingFooter />);
    expect(
      screen.getByText('Google Play i logo Google Play są znakami towarowymi Google LLC.'),
    ).toBeInTheDocument();
  });

  it('shows no Play promo anywhere on the landing inside the Play app', () => {
    sessionStorage.setItem('eka:play-app', '1');
    const { container } = render(
      <>
        <HeroSection />
        <CTASection />
        <LandingFooter />
      </>,
    );
    expect(playBadges(container)).toHaveLength(0);
    expect(screen.queryByText(/znakami towarowymi Google LLC/)).toBeNull();
    expect(screen.queryByText(/na Androida/)).toBeNull();
  });
});
