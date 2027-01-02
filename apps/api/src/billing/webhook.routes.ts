import express, { Router } from 'express';
import type { BillingService } from './service.js';

/**
 * POST /api/webhooks/stripe and /api/webhooks/razorpay. The provider's signature covers the EXACT bytes it sent, so this
 * route reads the body raw (a Buffer) and must be mounted BEFORE express.json(). It has no login
 * (the provider is not a user): the signature is the only credential. It sits outside the
 * per-IP API limiter on purpose: refusing the provider would only make it retry.
 */
export function createWebhookRouter(billing: BillingService) {
  const router = Router();

  const handle =
    (header: string): express.RequestHandler =>
    async (req, res) => {
      const signature = req.header(header);
      // Not a raw body (wrong content type): nothing to verify
      const body: unknown = req.body;
      if (!Buffer.isBuffer(body)) {
        res.status(400).json({ error: { code: 'BAD_REQUEST', message: 'Invalid webhook' } });
        return;
      }
      const result = await billing.handleWebhook(body, signature);
      res.status(200).json({ received: true, result });
    };

  const raw = express.raw({ type: 'application/json', limit: '1mb' });
  router.post('/stripe', raw, handle('stripe-signature'));
  router.post('/razorpay', raw, handle('x-razorpay-signature'));

  return router;
}
