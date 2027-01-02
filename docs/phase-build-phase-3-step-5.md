# Phase 3, Step 5: plans and billing (Stripe, test mode)

## What this step adds

- **Two plans**, defined in one table (`packages/shared/src/plans.ts`):

  |                                  | Free | Pro  |
  | -------------------------------- | ---- | ---- |
  | Projects (archived count)        | 3    | 50   |
  | Members (open invitations count) | 5    | 50   |
  | Tasks per project                | 100  | 5000 |

- **Enforcement on the server**: creating a project or task, inviting someone, and accepting an invitation check the plan. Over the limit the API answers **402** with code `PLAN_LIMIT` and a message that says what to do. The hard safety limits (50 projects, 5000 tasks) still answer 409: no plan lifts them.
- **Downgrades never delete anything.** A workspace over the Free limits keeps everything and can read and edit; it just cannot add more.
- **Billing page** at `/w/<slug>/billing`: owners and admins see plan, usage and limits; only the owner can **Upgrade to Pro** (Stripe Checkout) or **Manage billing** (Stripe Customer Portal). Card details are only ever typed on Stripe's pages.
- **Webhook** `POST /api/webhooks/stripe`: Stripe tells us about payments. Checked with Stripe's signature over the exact bytes, so it needs no login and sits before the JSON parser. Events are applied once (processed ids are remembered 30 days), out-of-order and stale events are ignored, and a failure answers 500 so Stripe retries.
- The workspace's `plan` follows the subscription: active, trialing and past due mean Pro; anything else means Free. A plan change is announced live, so an open billing page updates itself.

## Files

New: `billing/` in the API (provider interface, Stripe adapter, store, models, service, routes, webhook route and tests), `test/memory-billing-store.ts`, `test/billing-store-contract.ts`, `test/fake-billing-provider.ts`, `packages/shared/src/plans.ts`, `apps/web/src/pages/BillingPage.tsx`, `apps/e2e/tests/billing.spec.ts`.

Changed: workspace store (`findById`, `setPlan`), project/task/invitation services, `app.ts`, `index.ts`, env config, limiters (`billingSessions`), shared permissions (`billing.view` owner+admin, `billing.manage` owner), error codes (`PLAN_LIMIT`, `UNAVAILABLE`).

In tests, new workspaces start on **Pro** (so the many tests that make lots of projects are not stopped); tests about plans ask for `startPlan: 'free'`. The demo e2e server starts on Free.

## Payment providers

The app talks to one `BillingProvider` interface, with two adapters. **Set up only one.**

|                         | Stripe                                      | Razorpay                                                                                               |
| ----------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Who can open an account | Not new businesses in India (invite-only)   | India                                                                                                  |
| Paying                  | Stripe Checkout page                        | Razorpay's hosted subscription page (INR)                                                              |
| Managing                | Stripe's customer portal ("Manage billing") | No portal: **Cancel subscription** button in our own billing page (ends at the end of the paid period) |
| Webhook                 | `POST /api/webhooks/stripe`                 | `POST /api/webhooks/razorpay`                                                                          |

With none of the settings, every workspace stays on Free, the billing page says payments are not set up, and the webhook routes answer 503.

### Razorpay setup (test mode, India)

Keep every key in `apps/api/.env` only. Never commit them or paste them in chat.

1. Sign up at razorpay.com and stay in **Test mode** (toggle in the dashboard). Subscriptions may need to be enabled for your account first; if you cannot see a Subscriptions menu, enable it from the dashboard or ask Razorpay support.
2. **Subscriptions > Plans > Create plan**: name "TaskHive Pro", billing frequency monthly, a test amount in INR. Copy the plan id (`plan_...`) into `RAZORPAY_PLAN_PRO`.
3. **Account & Settings > API keys > Generate test key**: copy the key id (`rzp_test_...`) into `RAZORPAY_KEY_ID` and the key secret into `RAZORPAY_KEY_SECRET`.
4. Razorpay can only call a public HTTPS address (ports 80 or 443), not `localhost`. Start a tunnel to your API, for example `ngrok http 4000`, and note its `https://....ngrok-free.app` address.
5. **Account & Settings > Webhooks > Add new webhook** (in Test mode):
   - URL: `https://<your tunnel>/api/webhooks/razorpay`
   - Secret: a long random string you choose. Put the same string in `RAZORPAY_WEBHOOK_SECRET`.
   - Events: all the `subscription.*` ones (authenticated, activated, charged, pending, halted, cancelled, completed, paused, resumed, updated).
   - In test mode Razorpay asks for an OTP: the default is `754081`.
6. Restart the API. Set all four values or none: a half-set configuration refuses to start.
7. As the workspace owner open **Plan and billing > Upgrade to Pro**. Pay on Razorpay's page with one of the test cards on Razorpay's "test card details" page. Razorpay's page does not send you back to the app, so open the billing page again (an already open page refreshes itself when the webhook arrives).
8. Try **Cancel subscription**: the page then says "Cancelled. Pro stays until ...".

### Stripe setup (outside India)

Create a Stripe account in test mode, a recurring product (copy the `price_...` id into `STRIPE_PRICE_PRO`), copy the secret key (`sk_test_...`) into `STRIPE_SECRET_KEY`, activate the Customer Portal, and run `stripe listen --forward-to localhost:4000/api/webhooks/stripe` to get `STRIPE_WEBHOOK_SECRET` (`whsec_...`). Test card `4242 4242 4242 4242`.

### What is and is not verified

No network is available where this was built, so neither provider is called in tests: the Stripe adapter uses Stripe's own offline signature helper, the Razorpay adapter checks signatures computed with the documented rule (HMAC-SHA256 of the raw body, hex) against a stand-in network, and the rest uses a fake provider. Razorpay's cancel response is the least certain part (it decides whether the page shows "Cancelled. Pro stays until ..."); if that line does not appear after cancelling, the webhook `subscription.cancelled` still downgrades the plan when the period ends.

## How it was tested

No network is available where this was built, so Stripe is never called in tests. The adapter is tested with Stripe's own offline signature helper (genuine, forged, tampered, replayed, missing); the rest uses a fake provider. Covered: duplicates, old events arriving late, events before checkout, resubscribing after cancelling, unknown workspaces, plan changes announced live, failures retried, roles on every endpoint, each limit on Free and Pro, downgrade keeps data, and a billing store contract run against memory (and MongoDB with `TEST_MONGODB_URI`).

**Please try once with real test keys**, since the real network calls could not be run here.
