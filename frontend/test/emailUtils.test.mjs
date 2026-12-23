import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  getPendingEmail,
  normalizeEmail,
  parseEmailChangeRedirectNotice,
  validateEmailChange,
} from '../src/utils/emailUtils.ts';

test('normalizeEmail trims whitespace', () => {
  assert.equal(normalizeEmail('  owner@example.com  '), 'owner@example.com');
});

test('validateEmailChange rejects empty, malformed, and unchanged addresses', () => {
  assert.deepEqual(validateEmailChange('owner@example.com', '   '), {
    valid: false,
    error: 'Please enter a new email address.',
  });
  assert.deepEqual(validateEmailChange('owner@example.com', 'not-an-email'), {
    valid: false,
    error: 'Please enter a valid email address.',
  });
  assert.deepEqual(validateEmailChange('owner@example.com', '  OWNER@example.com '), {
    valid: false,
    error: 'Please enter an email address different from your current one.',
  });
  assert.deepEqual(validateEmailChange('owner@example.com', '  next@example.com '), {
    valid: true,
    normalized: 'next@example.com',
  });
});

test('getPendingEmail returns pending address only when different from verified email', () => {
  assert.equal(getPendingEmail(null), null);
  assert.equal(getPendingEmail({ email: 'owner@example.com', new_email: null }), null);
  assert.equal(getPendingEmail({ email: 'owner@example.com', new_email: '   ' }), null);
  assert.equal(getPendingEmail({ email: 'owner@example.com', new_email: 'OWNER@example.com' }), null);
  assert.equal(
    getPendingEmail({ email: 'owner@example.com', new_email: '  new@example.com ' }),
    'new@example.com'
  );
});

test('parseEmailChangeRedirectNotice recognizes Supabase two-step confirmation and errors safely', () => {
  const firstStep = parseEmailChangeRedirectNotice(
    '?message=Confirmation+link+accepted.+Please+proceed+to+confirm+link+sent+to+the+other+email',
    '#account-email'
  );
  assert.equal(firstStep?.tone, 'info');
  assert.match(firstStep?.message ?? '', /other email address/i);

  const expired = parseEmailChangeRedirectNotice('', '#error=access_denied&error_code=otp_expired');
  assert.equal(expired?.tone, 'error');
  assert.match(expired?.message ?? '', /invalid or has expired/i);

  // Unrelated / spoofed messages are ignored.
  assert.equal(parseEmailChangeRedirectNotice('?message=Fake+phishing+text', ''), null);
  assert.equal(parseEmailChangeRedirectNotice('', '#account-email'), null);
});
