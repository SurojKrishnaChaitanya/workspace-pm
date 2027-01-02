const SSO_MESSAGES: Record<string, string> = {
  cancelled: 'Google sign-in was cancelled.',
  email_not_verified: 'Google says that email address is not verified, so we cannot use it.',
  unverified_account:
    'An account with this email exists but its email was never verified. Log in with your password and verify it first, then try Google again.',
  unavailable: 'Google sign-in is not available right now.',
  failed: 'Google sign-in did not work. Please try again.',
};

/** The sentence for the ?sso_error= code the server put in the address (unknown codes get the generic one) */
export const ssoErrorMessage = (code: string | null) =>
  code ? (SSO_MESSAGES[code] ?? SSO_MESSAGES['failed']) : null;
