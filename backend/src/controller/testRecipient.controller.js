const mongoose = require("mongoose");
const TestRecipient = require("../models/testRecipient.model");
const Workspace = require("../models/workspace.model");
const { handlers, HttpError, required, normalizeEmail } = require("../middleware/request");
const MAX_TEST_USERS = 20;
const identity = value => {
  if (typeof value !== "string" || !/^[a-f\d]{24}$/i.test(value)) throw new HttpError(400, "Invalid test user");
  return value;
};
const fields = body => ({ firstName: required(body.firstName, "First name", 100), lastName: required(body.lastName, "Last name", 100), email: normalizeEmail(body.email) });

// Serialize list mutations on the owning workspace. This also enforces the cap and
// duplicate checks on shared databases where automatic index creation is disabled.
async function mutate(workspaceId, operation) {
  let result;
  await mongoose.connection.transaction(async session => {
    const lock = await Workspace.updateOne({ _id: workspaceId }, { $inc: { testListRevision: 1 } }, { session });
    if (!lock.matchedCount) throw new HttpError(404, "Workspace not found");
    result = await operation(session);
  });
  return result;
}
async function list(req, res) {
  const users = await TestRecipient.find({ workspaceId: req.auth.workspaceId }).sort({ firstName: 1, email: 1 }).lean();
  res.set("Cache-Control", "no-store").json(users);
}
async function create(req, res) {
  const data = fields(req.body), workspaceId = req.auth.workspaceId;
  const user = await mutate(workspaceId, async session => {
    if (await TestRecipient.exists({ workspaceId, email: data.email }).session(session)) throw new HttpError(409, "This email is already in your test list");
    if (await TestRecipient.countDocuments({ workspaceId }).session(session) >= MAX_TEST_USERS) throw new HttpError(400, "Your test list can contain at most 20 users");
    return (await TestRecipient.create([{ workspaceId, ...data }], { session }))[0];
  });
  res.status(201).json(user);
}
async function update(req, res) {
  const _id = identity(req.params.id), data = fields(req.body), workspaceId = req.auth.workspaceId;
  const user = await mutate(workspaceId, async session => {
    if (await TestRecipient.exists({ workspaceId, email: data.email, _id: { $ne: _id } }).session(session)) throw new HttpError(409, "This email is already in your test list");
    const saved = await TestRecipient.findOneAndUpdate({ _id, workspaceId }, { $set: data }, { session, new: true, runValidators: true });
    if (!saved) throw new HttpError(404, "Test user not found");
    return saved;
  });
  res.json(user);
}
async function remove(req, res) {
  const _id = identity(req.params.id), workspaceId = req.auth.workspaceId;
  await mutate(workspaceId, async session => {
    const result = await TestRecipient.deleteOne({ _id, workspaceId }, { session });
    if (!result.deletedCount) throw new HttpError(404, "Test user not found");
  });
  res.json({ success: true });
}
module.exports = handlers({ list, create, update, remove });
