const mongoose = require("mongoose");

const testRecipientSchema = new mongoose.Schema({
  workspaceId: { type: mongoose.Schema.Types.ObjectId, ref: "Workspace", required: true },
  firstName: { type: String, required: true, trim: true, maxlength: 100 },
  lastName: { type: String, required: true, trim: true, maxlength: 100 },
  email: { type: String, required: true, lowercase: true, trim: true, maxlength: 254 },
}, { timestamps: true, collection: "test_recipients" });

testRecipientSchema.index({ workspaceId: 1, email: 1 }, { unique: true });
module.exports = mongoose.model("TestRecipient", testRecipientSchema);
