# Phase 3: Enterprise features

Phase 2 made the product work. Phase 3 makes it dependable for companies: email that arrives, slow work done off to the side, a record of who did what, live boards and plans with limits.

Decisions: Brevo for email, a MongoDB-backed job queue (no Redis for jobs), steps in this order: 1 jobs and email, 2 Redis for rate limiting and caching, 3 audit log, 4 live updates, 5 plans and billing, 6 optional SSO.

## Step 1: Background jobs and real email

**Built:**

- **A job queue stored in MongoDB** (`apps/api/src/jobs/`). A job is pending, running or dead. A worker claims one with a single atomic update, so two workers can never get the same job. A running job has a lock; if a worker crashes, the lock runs out and another worker takes over.
- **Retries with growing waits:** 30 seconds, 2 minutes, 8 minutes, 32 minutes, then an hour at most, up to 5 tries. A failure that can never succeed (a rejected sender, a bad key) is not retried. A job that keeps killing its worker is abandoned instead of looping forever. Dead jobs stay for 7 days for inspection, then MongoDB deletes them.
- **A queued mailer:** the services still call `mailer.send(...)`, but it now only files the email as a job and returns. A slow or broken email provider can no longer slow down or break a signup or an invitation. The worker delivers afterwards.
- **Brevo mailer** (`auth/brevo-mailer.ts`) using Brevo's HTTP API, with errors sorted into "try again later" and "never going to work". The key, the address and the email text never appear in an error message.
- **The worker runs inside the API process** by default, and also as its own process (`npm run worker -w @app/api`, with `RUN_WORKER=false` for the API). It stops cleanly on shutdown and waits for a job that is mid-send.
- **Settings:** `BREVO_API_KEY`, `MAIL_FROM_EMAIL`, `MAIL_FROM_NAME`, `RUN_WORKER`. Without a Brevo key, emails are printed in the terminal as before. A key without a sender address is refused with a clear message at startup.

**Safety decisions:**

- Email links are credentials, so the worker never logs a job's payload, and a test proves it.
- The queue holds an email's text only until it is sent. A finished job is deleted, not kept.
- The `Job` model is a deliberate global model (a worker has no workspace in scope) and is listed in `GLOBAL_MODELS` with its reason.

**Verification:** a contract test file (13 tests) runs the same rules against the in-memory queue and against real MongoDB (with `TEST_MONGODB_URI`); worker tests (retry timing, permanent failures, hanging handlers, crashed workers, a flaky database); Brevo tests with a fake HTTP layer; and route tests showing signup and invitations still work while the provider is down, and the email arrives after it recovers. Seven rules were broken on purpose (logging the payload, retrying permanent failures, no crash guard, no timeout, accepting a stale completion, retrying client errors, sending inside the request) and each time a test failed.

**Not proven in the build environment:** the MongoDB queue ran only against its contract on the in-memory twin there. The real-database run is yours (or CI's), and a real Brevo send needs your account.

**Setting up Brevo:** create a free account; under SMTP & API > API Keys make a key; under Senders, Domains & Dedicated IPs add and verify your sender address (Brevo emails you a link). Put the key and that address in `.env`.
