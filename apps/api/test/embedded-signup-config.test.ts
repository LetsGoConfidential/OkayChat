import assert from 'node:assert/strict';
import test from 'node:test';
import { embeddedSignupSettings, generateRegistrationPin, isMetaId, metaErrorMessage } from '../src/embedded-signup-config.ts';

test('embedded signup is enabled only with app ID, secret and configuration ID', () => {
  const off = embeddedSignupSettings({ META_APP_ID: '123', META_APP_SECRET: '' });
  assert.equal(off.enabled, false);
  assert.deepEqual(off.missing, ['META_APP_SECRET', 'META_EMBEDDED_SIGNUP_CONFIG_ID']);
  const on = embeddedSignupSettings({ META_APP_ID: ' 123 ', META_APP_SECRET: 's', META_EMBEDDED_SIGNUP_CONFIG_ID: '456', META_SOLUTION_ID: '789' });
  assert.equal(on.enabled, true);
  assert.equal(on.appId, '123');
  assert.equal(on.solutionId, '789');
  assert.equal(on.graphApiVersion, 'v23.0');
  assert.equal(on.registerPhone, true);
});

test('phone registration can be handed to the BSP partner', () => {
  assert.equal(embeddedSignupSettings({ META_EMBEDDED_SIGNUP_REGISTER_PHONE: 'off' }).registerPhone, false);
  assert.equal(embeddedSignupSettings({ META_EMBEDDED_SIGNUP_REGISTER_PHONE: 'on' }).registerPhone, true);
});

test('accepts only numeric Meta IDs', () => {
  assert.equal(isMetaId('102290129340398'), true);
  assert.equal(isMetaId('abc'), false);
  assert.equal(isMetaId('12'), false);
  assert.equal(isMetaId(102290129340398), false);
});

test('Graph errors become safe customer messages', () => {
  assert.equal(metaErrorMessage({ error: { message: 'Invalid OAuth access token', error_user_msg: 'Please log in again' } }, 'x'), 'Please log in again');
  assert.equal(metaErrorMessage({ error: { message: 'bad code=AQB123&client_secret=shh' } }, 'x'), 'bad code=[hidden]&client_secret=[hidden]');
  assert.equal(metaErrorMessage({}, 'Meta rejected the request'), 'Meta rejected the request');
});

test('registration PIN is always six digits', () => {
  assert.equal(generateRegistrationPin(() => 42), '000042');
  assert.equal(generateRegistrationPin(() => 999999), '999999');
  assert.match(generateRegistrationPin(), /^\d{6}$/);
});
