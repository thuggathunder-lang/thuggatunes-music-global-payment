# Stripe integration (Thuggatunes Global Payment)

Stripe is an existing provider in this service. This branch adds a server-side PaymentIntent flow and signed webhook processing; it does not replace existing Stripe credentials or activate live payments.

## Configuration

Set these variables in the payment service's secret manager (never commit real values):

- `STRIPE_SECRET_KEY`: existing Stripe test key for staging; live key only after a separately approved production release.
- `STRIPE_WEBHOOK_SECRET`: signing secret for the webhook endpoint registered in Stripe.
- `THUGGAOS_PAYMENT_API_KEY`: long random shared secret used only by the ThuggaOS backend when calling this payment service.
- `MONGO_URI`: required for transaction and webhook-event persistence.

The `.env.example` contains placeholders only. Do not paste keys into GitHub, ThuggaOS browser code, logs, or AI prompts.

## Create a PaymentIntent

Endpoint: `POST /api/payments/stripe/intent`

Headers:
- `Authorization: Bearer <THUGGAOS_PAYMENT_API_KEY>`
- `Idempotency-Key: <unique-order-attempt-key>`
- `Content-Type: application/json`

Body:
```json
{
  "amount": 250000,
  "currency": "ngn",
  "orderReference": "ORDER-2026-0001"
}
```

Amount is an integer in the currency's minor unit (for example, NGN kobo or USD cents). The trusted ThuggaOS backend must derive the amount from its authoritative order/price record; never accept an arbitrary amount directly from an unauthenticated browser. Stripe's returned client secret is delivered only to the authenticated backend caller so it can pass it to the intended checkout client.

## Webhook

Register `POST /api/payments/stripe/webhook` in Stripe and configure its signing secret as `STRIPE_WEBHOOK_SECRET`. Subscribe at minimum to:
- `payment_intent.succeeded`
- `payment_intent.payment_failed`
- `payment_intent.canceled`
- `payment_intent.processing`

The route verifies Stripe's signature over the raw request body, persists event IDs for deduplication, updates the matching transaction, and leaves events retryable when the transaction record is not yet available. A browser redirect is never proof of payment.

## Health

- `GET /health` is a liveness endpoint.
- `GET /ready` returns 503 until MongoDB, Stripe credentials, and webhook signing configuration are present.

## Important limitations before production

This implementation is a first secure Stripe service slice, not a complete payment platform. It still needs automated tests, a proper order/pricing lookup contract, currency exponent handling (not all currencies use two decimal places), refunds/disputes/settlements/reconciliation, role-scoped user authentication, and staging verification against Stripe test mode. Do not enable live mode or payout execution based only on this branch.
