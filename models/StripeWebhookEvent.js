import mongoose from 'mongoose';

const stripeWebhookEventSchema = new mongoose.Schema({
  eventId: { type: String, required: true, unique: true },
  eventType: { type: String, required: true },
  receivedAt: { type: Date, default: Date.now },
}, { versionKey: false });

export default mongoose.models.StripeWebhookEvent || mongoose.model('StripeWebhookEvent', stripeWebhookEventSchema);