# Phase 3, Step 6: Continue with Google (OpenID Connect)

## What this adds

A **Continue with Google** button on the login and signup pages. It appears only when the server has Google set up; without the two settings nothing changes.

### How a sign-in goes

1. The button is a plain link to `/api/auth/sso/google/start`. The server makes fresh secrets for this attempt (a CSRF `state`, a replay `nonce` and a PKCE verifier), keeps them in a short-lived (10 minutes) signed, `httpOnly`, `SameSite=Lax` cookie, and redirects to Google.
2. Google sends the browser back to `/api/auth/sso/google/callback?code=...&state=...`.
3. The server checks the `state` against the cookie (a wrong or missing one is refused: that is the CSRF guard), swaps the code for an id token at Google (with the client secret and the PKCE verifier), and verifies the token: signature against Google's published keys (RS256 only), issuer, audience (our client id), expiry and nonce.
4. The person is signed in with the same cookies as a password login and sent to the app. Any failure sends them to `/login?sso_error=<code>` with a plain message. The destination is fixed, never taken from the request, so it cannot be used as an open redirect, and nothing from Google is shown or logged.

### Who gets which account

- A Google account that signed in before: the same user (matched by Google's stable id, never by email, so a changed email changes nothing).
- Otherwise, an existing account with the **same email**: linked **only if Google says the email is verified and that account's email is verified too**. An unverified account is refused, because someone could have registered the address with a password they know and would keep access after the real owner signed in with Google.
- Otherwise a new account, already verified. It has a random password nobody knows; the person can set one with "Forgot your password?".

## Setting it up (free)

1. Google Cloud Console: create a project, then **APIs and Services > OAuth consent screen** (External, test mode is fine, add your own address as a test user).
2. **Credentials > Create credentials > OAuth client ID > Web application**.
3. Authorised redirect URI: `http://localhost:5173/api/auth/sso/google/callback` (the web address, because the browser reaches the API through the web app's `/api` proxy; in production use `https://<your site>/api/auth/sso/google/callback`, which must match `CLIENT_URL`).
4. Put the client id and secret in `apps/api/.env` only (never in the repo or in chat):
   ```
   GOOGLE_CLIENT_ID=...apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=...
   ```
   Set both or neither. Restart the API.
5. Open the login page: the button appears. Try it with a new Google account, then with one whose email already has a verified password account (it links) and one that has an unverified account (it is refused with an explanation).

## Notes

- Where the person was heading (`?next=`) is not kept across the Google round trip: they land on the workspace list.
- Signing in with Google does not sign out other sessions, and logging out of TaskHive does not log out of Google.
- Other providers (Microsoft, Okta) would be another adapter next to `createGoogleProvider` using the same flow; per-company SSO (each workspace owner connecting their own identity provider, SAML) is not part of this step.

## How it was tested

Google cannot be reached from where this was built, so tests use a locally signed id token and stand-in endpoints. Covered: the sign-in address, the code exchange request, and refusal of wrong audience, issuer, expiry, nonce, missing nonce or email, a key Google does not publish, a non-RS256 token, `alg: none`, a refusing token endpoint (nothing leaked); the secrets cookie (tampered, expired, foreign, an access token used as one); the full flow through a fake provider (new person, returning person, changed email, linking, refusing unverified accounts and unverified Google emails, forged or missing state and cookie, replay, cancel, only redirecting into our own app, password login impossible for Google-created accounts); the identity store contract in memory and with MongoDB; and the web button and error messages.

**Please try once with your real Google client**: that part could not run here.
