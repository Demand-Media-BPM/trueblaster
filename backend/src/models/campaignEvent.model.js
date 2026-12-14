const mongoose = require("mongoose");

// CampaignEvent documents retain their existing collection and indexes.
const campaignEventSchema = new mongoose.Schema(
  {
    workspaceId: { type: mongoose.Schema.Types.ObjectId, ref: "Workspace", required: true },
    campaignId: { type: mongoose.Schema.Types.ObjectId, ref: "Campaign", required: true },
    recipientId: { type: mongoose.Schema.Types.ObjectId, ref: "CampaignRecipient", required: true },
    type: {
      type: String,
      enum: ["open", "click", "unsubscribe", "delivery", "bounce", "complaint", "processed", "deferred", "dropped", "resubscribe"],
      required: true,
    },
    occurredAt: { type: Date, default: Date.now },
    dedupeKey: String,
    provider: String,
    trackingSource: String,
    sendgridProject: String,
    linkId: String,
    enrichmentStatus: { type: String, enum: ["pending", "processing", "complete"] },
    enrichmentLeaseUntil: Date,
    enrichmentAttempts: Number,
    providerEvent: String,
    providerEventId: String,
    messageId: String,
    sendAttemptId: String,
    classification: String,
    reason: String,
    response: String,
    smtpStatus: String,
    bounceClassification: String,
    url: String,
    userAgent: String,
    machineOpen: Boolean,
    engagementStatus: { type: String, enum: ["estimated", "automated", "uncertain", "non_button"] },
    engagementReason: String,
    engagementVersion: Number,
    isButtonClick: Boolean,
    organization: String,
    asn: String,
    networkProxy: Boolean,
    trafficType: String,
    geoStatus: String,
    geoEnrichedAt: Date,
    metadataAnonymizedAt: Date,
    attempt: String,
    asmGroupId: Number,
    ip: { type: String, default: "" },
    city: { type: String, default: "" },
    region: { type: String, default: "" },
    country: { type: String, default: "" },
    device: { type: String, default: "" },
    browser: { type: String, default: "" },
    os: { type: String, default: "" },
  },
  { timestamps: true, collection: "campaign_events" }
);

// Durable enrichment claims stay bounded to this project and pending work.
campaignEventSchema.index({ sendgridProject: 1, enrichmentStatus: 1, occurredAt: 1, enrichmentLeaseUntil: 1 },
  { partialFilterExpression: { provider: "trueblaster", trackingSource: "first_party" } });
campaignEventSchema.index({ occurredAt: 1, metadataAnonymizedAt: 1 });
campaignEventSchema.index({ workspaceId: 1, campaignId: 1, recipientId: 1, type: 1 });
campaignEventSchema.index({ workspaceId: 1, campaignId: 1, occurredAt: -1 });
campaignEventSchema.index({ workspaceId: 1, dedupeKey: 1 }, { unique: true, partialFilterExpression: { dedupeKey: { $type: "string" } } });

module.exports = mongoose.model("CampaignEvent", campaignEventSchema);
