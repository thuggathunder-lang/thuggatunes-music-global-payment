import mongoose from 'mongoose';

const transactionSchema = new mongoose.Schema({
  provider: { type: String, required: true, index: true },
  amountMinor: { type: Number, required: true, min: 1 },
  currency: { type: String, required: true, uppercase: true, minlength: 3, maxlength: 3 },
  paymentIntentId: { type: String, required: true },
  orderReference: { type: String, required: true, maxlength: 120 },
  status: { type: String, required: true, index: true },
  lastProviderEventId: { type: String },
  providerUpdatedAt: { type: Date },
  createdAt: { type: Date, default: Date.now },
}, { timestamps: true });

transactionSchema.index({ provider: 1, paymentIntentId: 1 }, { unique: true });
transactionSchema.index({ orderReference: 1, createdAt: -1 });

export default mongoose.models.Transaction || mongoose.model('Transaction', transactionSchema);