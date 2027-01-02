import { useEffect, useState } from 'react';
import { authApi } from '../api/endpoints';

/**
 * "Continue with Google", shown only when this server has it set up. It is a plain link, not a
 * fetch: the whole sign-in is browser redirects to Google and back, finishing on our own site.
 */
export function GoogleButton() {
  const [available, setAvailable] = useState(false);

  useEffect(() => {
    let cancelled = false;
    authApi
      .providers()
      .then((providers) => {
        if (!cancelled) setAvailable(providers.google);
      })
      .catch(() => undefined); // no button is a fine fallback
    return () => {
      cancelled = true;
    };
  }, []);

  if (!available) return null;
  return (
    <>
      <a className="button button-outline" href="/api/auth/sso/google/start">
        Continue with Google
      </a>
      <p className="aside">or use your email</p>
    </>
  );
}
