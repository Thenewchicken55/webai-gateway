import test from 'node:test';
import assert from 'node:assert/strict';
import { loginPageState } from '../src/browser/browser.js';
import { providers, resolveProvider } from '../src/providers.js';

const copilot = providers.copilot;
const signedIn = {
  url: 'https://copilot.com/',
  title: 'Microsoft Copilot',
  inputVisible: true,
  loggedInVisible: true,
  loggedOutVisible: false,
};

test('copilot targets the current copilot.com host', () => {
  const provider = resolveProvider('copilot');
  assert.equal(provider.url, 'https://copilot.com/');
  assert.ok(provider.hostSuffixes.includes('copilot.com'));
  // Keep accepting the old host while Microsoft's 301 settles.
  assert.ok(provider.hostSuffixes.includes('copilot.microsoft.com'));
});

test('copilot recognises its new sign-in wall', () => {
  const provider = resolveProvider('copilot');
  assert.ok(
    provider.loginUrlPatterns.some((pattern) =>
      new RegExp(pattern, 'i').test('https://copilot.com/login?es=UnauthClick'),
    ),
  );
  assert.ok(
    provider.selectors.loggedOut.some((selector) => selector.includes('/login')),
    'loggedOut should match the copilot.com login link',
  );
});

test('a signed-in profile is accepted', () => {
  assert.equal(loginPageState(copilot, signedIn), 'ok');
  // Either proof is enough: a stale composer selector must not block a session.
  assert.equal(loginPageState(copilot, { ...signedIn, inputVisible: false }), 'ok');
  assert.equal(loginPageState(copilot, { ...signedIn, loggedInVisible: false }), 'ok');
});

test('sign-in pages are rejected even if a composer-looking element exists', () => {
  assert.equal(
    loginPageState(copilot, {
      ...signedIn,
      url: 'https://copilot.com/login?es=UnauthClick',
      title: 'Microsoft Copilot | Sign in',
    }),
    'login-wall',
  );
  assert.equal(
    loginPageState(copilot, { ...signedIn, url: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize' }),
    'login-wall',
  );
  assert.equal(
    loginPageState(copilot, { ...signedIn, inputVisible: false, loggedInVisible: false, loggedOutVisible: true }),
    'login-wall',
  );
  assert.equal(
    loginPageState(copilot, { ...signedIn, loggedInVisible: false, title: 'Sign in to Copilot' }),
    'login-wall',
  );
});

test('a page with neither proof is pending, not success', () => {
  assert.equal(loginPageState(copilot, { ...signedIn, inputVisible: false, loggedInVisible: false }), 'pending');
  // The legacy host still classifies by page content, not by host alone.
  assert.equal(
    loginPageState(copilot, {
      ...signedIn,
      url: 'https://copilot.microsoft.com/',
      inputVisible: false,
      loggedInVisible: false,
    }),
    'pending',
  );
});
