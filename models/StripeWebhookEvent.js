import mongoose from 'mongoose';

const stripeWebhookEventSchema = new mongoose.Schema({
  eventId: { type: String, required: true, unique: true },
  eventType: { type: String, required: true },
  processingStatus: { type: String, enum: ['received', 'processed'], default: 'received', index: true },
  receivedAt: { type: Date, default: Date.now },
  processedAt: { type: Date },
}, { versionKey: false });

export default mongoose.models.StripeWebhookEvent || mongoose.model('StripeWebhookEvent', stripeWebhookEventSchema);