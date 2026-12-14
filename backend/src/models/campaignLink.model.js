const mongoose = require("mongoose");

// Minimal routing only: no campaign content, analytics, names, IP or device data.
const schema = new mongoose.Schema({
  workspaceId: { type: mongoose.Schema.Types.ObjectId, required: true },
  campaignId: { type: mongoose.Schema.Types.ObjectId, required: true },
  email: { type: String, required: true },
  trackingSource: String,
  sendgridProject: String,
  sendAttemptId: String,
  redirectUrl: String,
}, { collection: "campaign_link_routes", versionKey: false });
schema.index({ workspaceId: 1, campaignId: 1 });
module.exports = mongoose.model("CampaignLink", schema);
