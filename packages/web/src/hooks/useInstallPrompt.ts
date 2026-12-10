'use client';
import { useCallback, useEffect, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export type InstallOutcome = 'accepted' | 'dismissed' | 'unavailable';

function detectStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const mql = window.matchMedia?.('(display-mode: standalone)');
  return Boolean(mql?.matches) || (navigator as { standalone?: boolean }).standalone === true;
}

function detectIosSafari(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  const isIos = /iPhone|iPad|iPod/.test(ua);
  const isOtherBrowser = /CriOS|FxiOS|EdgiOS|OPiOS/.test(ua);
  return isIos && !isOtherBrowser && /Safari/.test(ua);
}

// Chrome fires beforeinstallprompt once per page load, possibly before any header
// mounts and regardless of route changes, so it is stashed at module level and
// every hook instance reads/subscribes to it.
let deferredPrompt: BeforeInstallPromptEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e: Event) => {
    e.preventDefault();
    deferredPrompt = e as BeforeInstallPromptEvent;
    notify();
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    installed = true;
    notify();
  });
}

/** Test-only: clears the module-level stash. */
export function __resetInstallPromptForTests() {
  deferredPrompt = null;
  installed = false;
  listeners.clear();
}

export function useInstallPrompt() {
  const [canPrompt, setCanPrompt] = useState(false);
  // SSR-safe defaults; real values are detected after mount.
  const [isStandalone, setIsStandalone] = useState(false);
  const [isIosSafari, setIsIosSafari] = useState(false);

  useEffect(() => {
    setIsIosSafari(detectIosSafari());
    const sync = () => {
      setCanPrompt(deferredPrompt !== null);
      setIsStandalone(installed || detectStandalone());
    };
    sync();
    listeners.add(sync);
    return () => {
      listeners.delete(sync);
    };
  }, []);

  const promptInstall = useCallback(async (): Promise<InstallOutcome> => {
    const event = deferredPrompt;
    if (!event) return 'unavailable';
    // A deferred prompt can only be used once.
    deferredPrompt = null;
    notify();
    try {
      await event.prompt();
      const { outcome } = await event.userChoice;
      return outcome;
    } catch {
      return 'unavailable';
    }
  }, []);

  return { canPrompt, isIosSafari, isStandalone, promptInstall };
}
