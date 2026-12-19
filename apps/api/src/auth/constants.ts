// How long each kind of credential stays valid
export const ACCESS_TOKEN_TTL_SECONDS = 15 * 60; // 15 minutes
export const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days
export const EMAIL_VERIFICATION_TTL_SECONDS = 24 * 60 * 60; // 24 hours
export const PASSWORD_RESET_TTL_SECONDS = 60 * 60; // 1 hour

export const ACCESS_COOKIE = 'th_access';
export const REFRESH_COOKIE = 'th_refresh';

// The refresh cookie is only sent to the auth endpoints, never to ordinary API calls
export const REFRESH_COOKIE_PATH = '/api/auth';
