const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(value: string): string {
  return value.trim();
}

export type EmailChangeValidationResult =
  | { valid: true; normalized: string }
  | { valid: false; error: string };

export function validateEmailChange(
  currentEmail: string,
  nextEmail: string
): EmailChangeValidationResult {
  const normalized = normalizeEmail(nextEmail);
  if (!normalized) {
    return { valid: false, error: 'Please enter a new email address.' };
  }
  if (!EMAIL_PATTERN.test(normalized)) {
    return { valid: false, error: 'Please enter a valid email address.' };
  }
  if (currentEmail.trim().toLowerCase() === normalized.toLowerCase()) {
    return {
      valid: false,
      error: 'Please enter an email address different from your current one.',
    };
  }
  return { valid: true, normalized };
}

export function getPendingEmail(
  user: { email?: string | null; new_email?: string | null } | null | undefined
): string | null {
  const pending = user?.new_email?.trim();
  if (!pending) return null;
  const current = user?.email?.trim().toLowerCase() ?? '';
  if (pending.toLowerCase() === current) return null;
  return pending;
}

export interface EmailChangeRedirectNotice {
  tone: 'info' | 'error';
  message: string;
}

export function parseEmailChangeRedirectNotice(
  search: string,
  hash: string
): EmailChangeRedirectNotice | null {
  const searchParams = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const hashQuery = hash.includes('?')
    ? hash.slice(hash.indexOf('?') + 1)
    : hash.startsWith('#')
      ? hash.slice(1)
      : hash;
  const hashParams = new URLSearchParams(hashQuery);

  const errorCode = searchParams.get('error_code') ?? hashParams.get('error_code') ?? '';
  const errorDesc = (
    searchParams.get('error_description') ??
    hashParams.get('error_description') ??
    searchParams.get('error') ??
    hashParams.get('error') ??
    ''
  ).toLowerCase();

  if (errorCode || errorDesc) {
    if (errorDesc.includes('expired') || errorDesc.includes('invalid') || errorCode === 'otp_expired') {
      return {
        tone: 'error',
        message: 'That email confirmation link is invalid or has expired. Submit a new request below.',
      };
    }
    return {
      tone: 'error',
      message: 'We could not complete your email confirmation link. Please try requesting the change again.',
    };
  }

  const message = (searchParams.get('message') ?? hashParams.get('message') ?? '').toLowerCase();
  if (message.includes('confirmation link accepted') && message.includes('other email')) {
    return {
      tone: 'info',
      message:
        'First confirmation link accepted. Please also open the confirmation link sent to your other email address to finish updating your account.',
    };
  }

  return null;
}
