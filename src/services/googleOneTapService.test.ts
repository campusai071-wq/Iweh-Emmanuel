import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: vi.fn(() => false),
  },
}));

vi.mock('./firebaseConfig', () => ({
  auth: { currentUser: null },
  GOOGLE_CLIENT_ID: 'test-client-id.apps.googleusercontent.com',
}));

vi.mock('./userService', () => ({
  initializeUserProfile: vi.fn(),
  trackReferral: vi.fn(),
}));

vi.mock('./analytics', () => ({
  trackSignUp: vi.fn(),
}));

import {
  initGoogleOneTap,
  cancelGoogleOneTap,
  isIdentityCredentialsAllowed,
  resetGoogleOneTapForTesting,
} from './googleOneTapService';

describe('googleOneTapService FedCM & Permissions Policy guard', () => {
  const initializeMock = vi.fn();
  const promptMock = vi.fn();
  const cancelMock = vi.fn();
  const originalTop = Object.getOwnPropertyDescriptor(window, 'top');
  const originalSelf = Object.getOwnPropertyDescriptor(window, 'self');

  beforeEach(() => {
    resetGoogleOneTapForTesting();
    initializeMock.mockReset();
    promptMock.mockReset();
    cancelMock.mockReset();

    window.google = {
      accounts: {
        id: {
          initialize: initializeMock,
          prompt: promptMock,
          cancel: cancelMock,
        },
      },
    };

    delete (document as any).permissionsPolicy;
    delete (document as any).featurePolicy;
  });

  afterEach(() => {
    cancelGoogleOneTap();
    delete window.google;
    delete (document as any).permissionsPolicy;
    delete (document as any).featurePolicy;
    if (originalTop) Object.defineProperty(window, 'top', originalTop);
    if (originalSelf) Object.defineProperty(window, 'self', originalSelf);
  });

  it('skips GIS FedCM initialization when featurePolicy disables identity-credentials-get', () => {
    Object.defineProperty(document, 'featurePolicy', {
      configurable: true,
      value: {
        allowsFeature: vi.fn((feature: string) => feature !== 'identity-credentials-get'),
      },
    });

    expect(isIdentityCredentialsAllowed()).toBe(false);
    initGoogleOneTap();

    expect(initializeMock).not.toHaveBeenCalled();
    expect(promptMock).not.toHaveBeenCalled();
  });

  it('skips GIS FedCM initialization when permissionsPolicy disables identity-credentials-get', () => {
    Object.defineProperty(document, 'permissionsPolicy', {
      configurable: true,
      value: {
        allowsFeature: vi.fn(() => false),
      },
    });

    expect(isIdentityCredentialsAllowed()).toBe(false);
    initGoogleOneTap();

    expect(initializeMock).not.toHaveBeenCalled();
    expect(promptMock).not.toHaveBeenCalled();
  });

  it('skips GIS FedCM initialization inside an iframe when permissionsPolicy API is absent', () => {
    Object.defineProperty(window, 'top', {
      configurable: true,
      value: {} as Window,
    });

    expect(isIdentityCredentialsAllowed()).toBe(false);
    initGoogleOneTap();

    expect(initializeMock).not.toHaveBeenCalled();
    expect(promptMock).not.toHaveBeenCalled();
  });

  it('initializes GIS FedCM One Tap cleanly when identity-credentials-get is allowed', () => {
    Object.defineProperty(document, 'permissionsPolicy', {
      configurable: true,
      value: {
        allowsFeature: vi.fn((feature: string) => feature === 'identity-credentials-get'),
      },
    });

    expect(isIdentityCredentialsAllowed()).toBe(true);
    initGoogleOneTap({ context: 'signin' });

    expect(initializeMock).toHaveBeenCalledTimes(1);
    expect(initializeMock).toHaveBeenCalledWith(
      expect.objectContaining({
        client_id: 'test-client-id.apps.googleusercontent.com',
        use_fedcm_for_prompt: true,
      })
    );
    expect(promptMock).toHaveBeenCalledTimes(1);

    // Subsequent calls reuse existing initialization without duplicate initialize()
    initGoogleOneTap({ context: 'signup' });
    expect(initializeMock).toHaveBeenCalledTimes(1);
    expect(promptMock).toHaveBeenCalledTimes(2);
  });
});
