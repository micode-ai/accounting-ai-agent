import { render } from '@testing-library/react';
import { ServiceWorkerRegistrar, registerServiceWorker } from '../ServiceWorkerRegistrar';

const env = process.env as Record<string, string | undefined>;
const originalEnv = env.NODE_ENV;

function setServiceWorker(register?: jest.Mock) {
  Object.defineProperty(navigator, 'serviceWorker', {
    value: register ? { register } : undefined,
    configurable: true,
  });
}

afterEach(() => {
  env.NODE_ENV = originalEnv;
  // jsdom has no serviceWorker; remove whatever a test defined
  delete (navigator as unknown as Record<string, unknown>).serviceWorker;
});

describe('registerServiceWorker', () => {
  it('registers /sw.js with scope "/" when NODE_ENV=production', async () => {
    env.NODE_ENV = 'production';
    const reg = { scope: '/' };
    const register = jest.fn().mockResolvedValue(reg);
    setServiceWorker(register);

    await expect(registerServiceWorker()).resolves.toBe(reg);
    expect(register).toHaveBeenCalledWith('/sw.js', { scope: '/' });
  });

  it('does nothing when serviceWorker is unsupported', async () => {
    env.NODE_ENV = 'production';
    await expect(registerServiceWorker()).resolves.toBeNull();
  });

  it('does nothing when NODE_ENV is not production', async () => {
    env.NODE_ENV = 'test';
    const register = jest.fn();
    setServiceWorker(register);

    await expect(registerServiceWorker()).resolves.toBeNull();
    expect(register).not.toHaveBeenCalled();
  });

  it('returns null when registration fails', async () => {
    env.NODE_ENV = 'production';
    setServiceWorker(jest.fn().mockRejectedValue(new Error('boom')));
    await expect(registerServiceWorker()).resolves.toBeNull();
  });
});

describe('<ServiceWorkerRegistrar />', () => {
  it('registers on mount and renders nothing', () => {
    env.NODE_ENV = 'production';
    const register = jest.fn().mockResolvedValue({});
    setServiceWorker(register);

    const { container } = render(<ServiceWorkerRegistrar />);
    expect(container).toBeEmptyDOMElement();
    expect(register).toHaveBeenCalledWith('/sw.js', { scope: '/' });
  });
});
