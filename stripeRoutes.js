import express from 'express';
import Stripe from 'stripe';
import mongoose from 'mongoose';
import { timingSafeEqual } from 'node:crypto';
import Transaction from './models/Transaction.js';
import StripeWebhookEvent from './models/StripeWebhookEvent.js';
import logger from './lib/logger.js';

const router = express.Router();

function getStripe() {
  if (!process.env.STRIPE_SECRET_KEY) {
    const error = new Error('Stripe is not configured');
    error.status = 503;
    throw error;
  }
  return new Stripe(process.env.STRIPE_SECRET_KEY);
}

function requireServiceKey(req, res, next) {
  const configured = process.env.THUGGAOS_PAYMENT_API_KEY;
  const supplied = req.get('authorization')?.replace(/^Bearer\s+/i, '');
  if (!configured || !supplied) return res.status(401).json({ error: 'Unauthorized' });
  const expectedBuffer = Buffer.from(configured);
  const suppliedBuffer = Buffer.from(supplied);
  if (expectedBuffer.length !== suppliedBuffer.length || !timingSafeEqual(expectedBuffer, suppliedBuffer)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  return next();
}

router.post('/intent', requireServiceKey, async (req, res) => {
  try {
    if (mongoose.connection.readyState !== 1) return res.status(503).json({ error: 'Payment database unavailable' });
    const { amount, currency, orderReference } = req.body || {};
    const normalizedCurrency = typeof currency === 'string' ? currency.toLowerCase() : '';
    const idempotencyKey = req.get('idempotency-key');
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 99_999_999_999) {
      return res.status(400).json({ error: 'amount must be a positive integer in the currency minor unit' });
    }
    if (!/^[a-z]{3}$/.test(normalizedCurrency)) return res.status(400).json({ error: 'currency must be a three-letter ISO currency code' });
    if (typeof orderReference !== 'string' || !orderReference.trim() || orderReference.length > 120) {
      return res.status(400).json({ error: 'orderReference is required (max 120 characters)' });
    }
    if (!idempotencyKey || idempotencyKey.length < 8 || idempotencyKey.length > 255) {
      return res.status(400).json({ error: 'A valid Idempotency-Key header is required' });
    }

    const stripe = getStripe();
    const intent = await stripe.paymentIntents.create({
      amount,
      currency: normalizedCurrency,
      automatic_payment_methods: { enabled: true },
      metadata: { orderReference: orderReference.trim() },
    }, { idempotencyKey });

    await Transaction.findOneAndUpdate(
      { provider: 'stripe', paymentIntentId: intent.id },
      {
        $setOnInsert: {
          provider: 'stripe',
          amountMinor: amount,
          currency: normalizedCurrency.toUpperCase(),
          paymentIntentId: intent.id,
          orderReference: orderReference.trim(),
          status: intent.status || 'requires_payment_method',
        },
      },
      { upsert: true, new: true, runValidators: true },
    );

    return res.status(201).json({
      id: intent.id,
      clientSecret: intent.client_secret,
      status: intent.status,
      amount: intent.amount,
      currency: intent.currency,
      orderReference: orderReference.trim(),
    });
  } catch (error) {
    logger.error('Stripe intent creation failed: %s', error.message);
    return res.status(error.status || 502).json({ error: error.status ? error.message : 'Payment initiation failed' });
  }
});

export async function handleStripeWebhook(req, res) {
  let event;
  try {
    if (!Buffer.isBuffer(req.body)) return res.status(400).json({ error: 'Expected raw webhook body' });
    if (mongoose.connection.readyState !== 1) return res.status(503).json({ error: 'Payment database unavailable' });
    if (!process.env.STRIPE_WEBHOOK_SECRET) return res.status(503).json({ error: 'Stripe webhook is not configured' });
    event = getStripe().webhooks.constructEvent(req.body, req.get('stripe-signature'), process.env.STRIPE_WEBHOOK_SECRET);
  } catch (error) {
    logger.warn('Stripe webhook rejected: %s', error.message);
    return res.status(400).json({ error: 'Invalid webhook signature or payload' });
  }

  try {
    let eventRecord = await StripeWebhookEvent.findOne({ eventId: event.id });
    if (eventRecord?.processingStatus === 'processed') {
      return res.status(200).json({ received: true, duplicate: true });
    }
    if (!eventRecord) {
      try {
        eventRecord = await StripeWebhookEvent.create({
          eventId: event.id,
          eventType: event.type,
          processingStatus: 'received',
        });
      } catch (error) {
        if (error?.code !== 11000) throw error;
        eventRecord = await StripeWebhookEvent.findOne({ eventId: event.id });
        if (eventRecord?.processingStatus === 'processed') {
          return res.status(200).json({ received: true, duplicate: true });
        }
      }
    }

    if (event.type.startsWith('payment_intent.')) {
      const intent = event.data.object;
      const statusByEvent = {
        'payment_intent.succeeded': 'succeeded',
        'payment_intent.payment_failed': 'failed',
        'payment_intent.canceled': 'cancelled',
        'payment_intent.processing': 'processing',
      };
      const status = statusByEvent[event.type];
      if (status) {
        const transaction = await Transaction.findOneAndUpdate(
          { provider: 'stripe', paymentIntentId: intent.id },
          { $set: { status, lastProviderEventId: event.id, providerUpdatedAt: new Date(event.created * 1000) } },
          { new: true },
        );
        // Leave the event retryable if the intent record has not been persisted yet.
        if (!transaction) return res.status(503).json({ error: 'Transaction not yet available; retry webhook' });
      }
    }

    await StripeWebhookEvent.updateOne(
      { eventId: event.id },
      { $set: { processingStatus: 'processed', processedAt: new Date() } },
    );
    return res.status(200).json({ received: true });
  } catch (error) {
    logger.error('Stripe webhook processing failed: %s', error.message);
    return res.status(500).json({ error: 'Webhook processing failed' });
  }
}

export default router;