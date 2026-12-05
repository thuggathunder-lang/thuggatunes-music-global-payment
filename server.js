import express from 'express';
import mongoose from 'mongoose';
import dotenv from 'dotenv';
import cors from 'cors';
import paymentRoutes from './paymentRoutes.js';
import stripeRoutes, { handleStripeWebhook } from './stripeRoutes.js';
import { fileURLToPath } from 'url';
import path from 'path';
import logger from './lib/logger.js';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 5050;

app.use(helmet());
const allowedOrigins = (process.env.CORS_ORIGINS || process.env.CORS_ORIGIN || '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);
app.use(cors({
  origin(origin, callback) {
    if (!origin || process.env.NODE_ENV !== 'production' || allowedOrigins.includes(origin)) {
      return callback(null, true);
    }
    return callback(new Error('Origin not allowed by CORS'));
  },
}));
app.use(rateLimit({ windowMs: 60 * 1000, max: 100 }));

// Stripe signatures are calculated over the exact raw request body.
// This route must be registered before express.json().
app.post(
  '/api/payments/stripe/webhook',
  express.raw({ type: 'application/json', limit: '1mb' }),
  handleStripeWebhook,
);

app.use(express.json({ limit: process.env.REQUEST_BODY_LIMIT || '100kb' }));
app.use('/api/payments', paymentRoutes);
app.use('/api/payments/stripe', stripeRoutes);

app.get('/health', (req, res) => {
  const dbConnected = mongoose.connection.readyState === 1;
  res.status(200).json({ status: 'ok', dbConnected });
});

app.get('/ready', (req, res) => {
  const dbConnected = mongoose.connection.readyState === 1;
  const stripeConfigured = Boolean(process.env.STRIPE_SECRET_KEY);
  const webhookConfigured = Boolean(process.env.STRIPE_WEBHOOK_SECRET);
  const ready = dbConnected && stripeConfigured && webhookConfigured;
  res.status(ready ? 200 : 503).json({
    status: ready ? 'ready' : 'not_ready',
    checks: { database: dbConnected, stripe: stripeConfigured, stripeWebhook: webhookConfigured },
  });
});

process.on('uncaughtException', (err) => {
  logger.error('ERROR: uncaughtException %o', err && err.stack ? err.stack : err);
});
process.on('unhandledRejection', (reason) => {
  logger.error('ERROR: unhandledRejection %o', reason && reason.stack ? reason.stack : reason);
});

let _serverInstance = null;

export async function gracefulShutdown(code = 0, exitAfter = false, timeoutMs = 10000) {
  logger.info('INFO: gracefulShutdown initiated, code=%d, exitAfter=%s', code, exitAfter);
  const killTimer = setTimeout(() => {
    logger.warn('WARN: gracefulShutdown timeout reached, forcing exit');
    if (exitAfter && process.env.ALLOW_PROCESS_EXIT === '1') process.exit(code);
    process.exitCode = code;
  }, timeoutMs);
  try {
    if (_serverInstance?.close) {
      await new Promise((resolve, reject) => {
        _serverInstance.close((err) => (err ? reject(err) : resolve()));
      });
      _serverInstance = null;
    }
    if (mongoose.disconnect) await mongoose.disconnect();
  } catch (err) {
    logger.error('ERROR during gracefulShutdown: %o', err && err.stack ? err.stack : err);
  } finally {
    clearTimeout(killTimer);
    if (exitAfter) {
      if (process.env.ALLOW_PROCESS_EXIT === '1') process.exit(code);
      process.exitCode = code;
    }
  }
}

export function safeExit(code = 0) {
  if (process.env.ALLOW_PROCESS_EXIT === '1') process.exit(code);
  process.exitCode = code;
}

export async function startServer(port = PORT) {
  if (process.env.MONGO_URI) {
    await mongoose.connect(process.env.MONGO_URI);
    logger.info('MongoDB connected');
  } else if (process.env.NODE_ENV === 'production') {
    throw new Error('MONGO_URI is required in production');
  } else {
    logger.warn('MONGO_URI not set — database-backed payment operations are unavailable');
  }

  return new Promise((resolve, reject) => {
    const server = app.listen(port, () => {
      logger.info('Server running on port %d', port);
      _serverInstance = server;
      resolve(server);
    });
    server.on('error', (err) => reject(err));
  });
}

const __filename = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  startServer().catch((err) => {
    logger.error('Server startup failed: %o', err);
    process.exitCode = 1;
  });
  if (process.env.ENABLE_SHUTDOWN_SIGNALS === '1') {
    process.on('SIGINT', () => gracefulShutdown(0, true));
    process.on('SIGTERM', () => gracefulShutdown(0, true));
  }
}

export default app;