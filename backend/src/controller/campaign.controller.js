const { engagementFilter } = require("./engagement.controller");
const Campaign = require("../models/campaign.model");
const CampaignRecipient = require("../models/campaignRecipient.model");
const ContactList = require("../models/contactList.model");
const CampaignEvent = require("../models/campaignEvent.model");
const Suppression = require("../models/suppression.model");
const { handlers, HttpError, normalizeEmail, required } = require("../middleware/request");
const { Parser } = require("json2csv");
const mongoose = require("mongoose");
const ListMembership = require("../models/listMembership.model");
const Contact = require("../models/contact.model");
const { checkCampaignConfig, resolveSender, complianceConfig, validateTemplateCompliance } = require("./mail.controller");

// Campaign endpoints, recipient reports, and CSV exports.
async function sendCampaign(req, res) {
  const campaign = await createCampaign(req);
  res.json({
    message:
      campaign.status === "scheduled"
        ? `Campaign scheduled for ${campaign.scheduleTime.toISOString()}`
        : `Campaign ${campaign.name} queued for sending`,
    campaignId: campaign._id,
    status: campaign.status,
  });
}

// Duplicate is a read-only draft. Submitting the ordinary create form makes fresh recipients/tokens.
async function duplicateCampaign(req, res) {
  const campaign = await findCampaign(req.auth.workspaceId, req.query.emailId);
  const base = campaign.name.slice(0, 130) + "_copy";
  const existing = await Campaign.find({ workspaceId: req.auth.workspaceId, name: { $regex: "^" + require("../middleware/request").escapeRegex(base) } }).select("name").lean();
  const names = new Set(existing.map(row => row.name));
  let name = base, count = 2;
  while (names.has(name)) name = base + "_" + count++;
  const list = await ContactList.findOne({ _id: campaign.listId, workspaceId: req.auth.workspaceId }).lean();
  const Template = require("../models/template.model");
  let templateId = "";
  if (campaign.templateId) {
    const template = await Template.findOne({ _id: campaign.templateId, workspaceId: req.auth.workspaceId }).select("_id").lean();
    templateId = template ? String(template._id) : "";
  } else {
    // Older campaigns did not store a reference. Only an unambiguous exact match is safe.
    const matches = await Template.find({ workspaceId: req.auth.workspaceId, $expr: { $and: [{ $eq: [{ $trim: { input: { $ifNull: ["$html", ""] } } }, campaign.html.trim()] }, { $eq: [{ $ifNull: ["$css", ""] }, campaign.css || ""] }] } }).select("_id").limit(2).lean();
    if (matches.length === 1) templateId = String(matches[0]._id);
  }
  res.set("Cache-Control", "no-store").json({ templateId, emailId: name, subject: campaign.subject, html: campaign.html,
    css: campaign.css || "", redirectUrl: campaign.redirectUrl || "", listName: list?.name || "",
    warning: list ? "" : "The original contact list no longer exists. Select another list before sending." });
}

async function deleteCampaign(req, res) {
  const name = required(req.body.emailId, "Campaign", 150), workspaceId = req.auth.workspaceId;
  await mongoose.connection.transaction(async session => {
    // Deleting this document competes atomically with the worker's claim/lease write.
    const campaign = await Campaign.findOneAndDelete({ workspaceId, name, status: { $nin: ["running", "needs_review"] },
      $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: null }, { leaseUntil: { $lte: new Date() } }] }, { session });
    if (!campaign) {
      if (await Campaign.exists({ workspaceId, name }).session(session))
        throw new HttpError(409, "This campaign is sending or requires delivery review. Resolve it before deleting.");
      throw new HttpError(404, "Campaign not found");
    }
    const scope = { workspaceId, campaignId: campaign._id };
    if (await CampaignRecipient.exists({ ...scope, status: { $in: ["sending", "unknown"] } }).session(session))
      throw new HttpError(409, "Some sends are unconfirmed. Resolve delivery status before deleting.");
    const sent = await CampaignRecipient.find({ ...scope, $or: [{ sendAt: { $exists: true } }, { messageId: { $exists: true } },
      { providerMessageId: { $exists: true } }, { sendAttemptId: { $exists: true } }] }).session(session).lean();
    if (sent.length) await require("../models/campaignLink.model").insertMany(sent.map(recipient => ({
      _id: recipient._id, ...scope, email: recipient.email, trackingSource: campaign.trackingSource,
      sendgridProject: campaign.sendgridProject, sendAttemptId: recipient.sendAttemptId, redirectUrl: campaign.redirectUrl || "",
    })), { session });
    await CampaignEvent.deleteMany(scope, { session });
    await CampaignRecipient.deleteMany(scope, { session });
  });
  res.json({ success: true });
}

// List only the requested page/batch. Detailed analytics and email HTML stay in report endpoints.
async function listCampaigns(req, res) {
  const integer = (value, fallback, max) => {
    if (value === undefined) return fallback;
    if (typeof value !== "string" || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 0 || Number(value) > max)
      throw new HttpError(400, "Invalid campaign pagination");
    return Number(value);
  };
  const requestedPage = integer(req.query.page, 1, 1000000), pageSize = integer(req.query.pageSize, 10, 20);
  const offset = integer(req.query.offset, 0, 10);
  if (!requestedPage || ![5, 10, 15, 20].includes(pageSize) || ![0, 10].includes(offset) || offset >= pageSize)
    throw new HttpError(400, "Invalid campaign pagination");
  if (req.query.search !== undefined && (typeof req.query.search !== "string" || req.query.search.length > 150))
    throw new HttpError(400, "Search must be at most 150 characters");
  const search = (req.query.search || "").trim(), workspaceId = req.auth.workspaceId;
  const filter = { workspaceId, ...(search ? { name: { $regex: require("../middleware/request").escapeRegex(search), $options: "i" } } : {}) };
  let anchor = req.query.anchor;
  if (anchor !== undefined && (typeof anchor !== "string" || !/^[a-f0-9]{24}$/i.test(anchor))) throw new HttpError(400, "Invalid campaign anchor");
  if (!anchor) anchor = String((await Campaign.findOne(filter).sort({ _id: -1 }).select("_id").lean())?._id || "");
  if (anchor) filter._id = { $lte: new mongoose.Types.ObjectId(anchor) };
  const total = await Campaign.countDocuments(filter);
  const page = Math.min(requestedPage, Math.max(1, Math.ceil(total / pageSize)));
  const limit = Math.min(10, pageSize - offset);
  let cursorFilter = {}, skip = (page - 1) * pageSize;
  if (offset) {
    if (!req.query.anchor || typeof req.query.after !== "string") throw new HttpError(400, "Missing campaign batch cursor");
    const [date, id] = req.query.after.split("|");
    if (!/^[a-f0-9]{24}$/i.test(id || "") || !date || !Number.isFinite(Date.parse(date))) throw new HttpError(400, "Invalid campaign batch cursor");
    cursorFilter = { $or: [{ createdAt: { $lt: new Date(date) } }, { createdAt: new Date(date), _id: { $lt: new mongoose.Types.ObjectId(id) } }] };
    skip = 0;
  }
  const campaigns = await Campaign.find({ ...filter, ...cursorFilter }).sort({ createdAt: -1, _id: -1 }).skip(skip).limit(limit)
    .select("name createdAt status totalRecipients provider trackingSource").lean();
  const ids = campaigns.map(c => c._id), scope = { workspaceId, campaignId: { $in: ids } };
  // Only historical SendGrid filtering needs original content to identify button destinations.
  const legacyIds = campaigns.filter(c => c.provider === "sendgrid" && c.trackingSource !== "first_party").map(c => c._id);
  const legacy = legacyIds.length ? await Campaign.find({ workspaceId, _id: { $in: legacyIds } }).lean() : [];
  const engagement = campaigns.map(c => ({ campaignId: c._id, ...engagementFilter(legacy.find(old => String(old._id) === String(c._id)) || c, reportView(c)) }));
  const exists = field => ({ $ne: [{ $type: "$" + field }, "missing"] });
  const sum = condition => ({ $sum: { $cond: [condition, 1, 0] } });
  const [recipients, events] = ids.length ? await Promise.all([
    CampaignRecipient.aggregate([{ $match: scope }, { $group: { _id: "$campaignId",
      sent: sum({ $or: [exists("messageId"), exists("providerMessageId"), exists("sendAt")] }),
      processed: sum({ $not: [{ $in: ["$status", ["pending", "sending"]] }] }),
      delivered: sum({ $or: [{ $eq: ["$deliveryStatus", "delivered"] }, { $and: [{ $ne: ["$provider", "sendgrid"] }, { $eq: ["$status", "delivered"] }] }] }),
      hard: sum({ $eq: ["$bounceStatus", "hard"] }), soft: sum({ $eq: ["$bounceStatus", "soft"] }) } }]),
    CampaignEvent.aggregate([{ $match: { ...scope, $or: engagement } }, { $group: { _id: { campaign: "$campaignId", type: "$type" }, total: { $sum: 1 } } }]),
  ]) : [[], []];
  const items = campaigns.map(c => {
    const counts = recipients.find(r => String(r._id) === String(c._id)) || {};
    const count = type => events.find(e => String(e._id.campaign) === String(c._id) && e._id.type === type)?.total || 0;
    return { emailId: c.name, campaignId: String(c._id), status: c.status, lastActivity: c.createdAt,
      totalRecipients: c.totalRecipients, totalSent: counts.sent || 0, deliveredCount: counts.delivered || 0,
      hardBounceCount: counts.hard || 0, softBounceCount: counts.soft || 0, totalOpens: count("open"), totalClicks: count("click"),
      progress: { sent: counts.sent || 0, processed: counts.processed || 0, total: c.totalRecipients, status: c.status } };
  });
  const last = campaigns.at(-1);
  res.set("Cache-Control", "no-store").json({ items, total, page, pageSize, anchor,
    hasMore: items.length === limit && offset + items.length < Math.min(pageSize, Math.max(0, total - (page - 1) * pageSize)),
    nextCursor: last ? last.createdAt.toISOString() + "|" + last._id : null });
}

async function listCampaignIds(req, res) {
  res.json(
    (
      await Campaign.find({ workspaceId: req.auth.workspaceId })
        .sort({ createdAt: 1 })
        .select("name")
        .lean()
    ).map((c) => c.name)
  );
}

async function listContactLists(req, res) {
  res.json(
    (await ContactList.find({ workspaceId: req.auth.workspaceId }).select("name").lean()).map(
      (l) => l.name
    )
  );
}

const analyticsStreams = new Set();

function closeAnalyticsStreams() {
  for (const response of analyticsStreams) response.end();
}

async function streamCampaignAnalytics(req, res, initialCampaign) {
  const { resolveSession } = require("../middleware/auth");
  const crypto = require("crypto");
  const authorization = req.get("Authorization");
  const workspaceId = String(req.auth.workspaceId);
  const name = initialCampaign.name;
  let closed = false, busy = false, backpressure = false, previous = "";
  res.set({ "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-store, no-transform", "X-Accel-Buffering": "no", "Connection": "keep-alive" });
  res.setTimeout(0);
  res.flushHeaders();
  analyticsStreams.add(res);
  const send = async () => {
    if (closed || busy || backpressure) return;
    busy = true;
    try {
      const session = await resolveSession(authorization);
      if (String(session.auth.workspaceId) !== workspaceId) throw new HttpError(401, "Session is no longer valid");
      const campaign = await findCampaign(req.auth.workspaceId, name);
      const view = reportView(campaign, req.query.view);
      const [report, rows] = await Promise.all([summary(campaign, view), details(campaign, view)]);
      if (closed) return;
      const body = JSON.stringify({ summary: report, details: rows });
      const revision = crypto.createHash("sha256").update(body).digest("hex");
      if (revision !== previous) {
        previous = revision;
        backpressure = !res.write(`id: ${revision}\nevent: analytics\ndata: ${body}\n\n`);
      }
    } catch (error) {
      if (!closed) {
        res.write(`event: ${error.status === 401 ? "auth-expired" : "reconnect"}\ndata: {}\n\n`);
        res.end();
      }
    } finally { busy = false; }
  };
  const timer = setInterval(send, 2000);
  const heartbeat = setInterval(() => { if (!closed && !backpressure) backpressure = !res.write(": heartbeat\n\n"); }, 15000);
  const rotate = setTimeout(() => res.end(), 5 * 60 * 1000);
  const cleanup = () => { closed = true; clearInterval(timer); clearInterval(heartbeat); clearTimeout(rotate); analyticsStreams.delete(res); };
  res.on("drain", () => { backpressure = false; });
  res.on("close", cleanup);
  send();
}

function reportView(campaign, requested) {
  if (requested !== undefined && !["all", "filtered"].includes(requested)) throw new HttpError(400, "Unknown engagement view");
  return requested || (campaign.trackingSource === "first_party" ? "all" : "filtered");
}

async function getCampaignAnalytics(req, res) {
  const campaign = await findCampaign(req.auth.workspaceId, req.query.emailId);
  const view = reportView(campaign, req.query.view);
  if (req.get("accept")?.includes("text/event-stream")) return streamCampaignAnalytics(req, res, campaign);
  const report = await summary(campaign, view);
  // Email source is requested only for the report preview, never for the campaign list.
  if (req.query.includeContent === "true") { report.html = campaign.html; report.css = campaign.css; }
  res.set("Cache-Control", "no-store").json(report);
}

async function getCampaignDetails(req, res) {
  const campaign = await findCampaign(req.auth.workspaceId, req.query.emailId);
  res.set("Cache-Control", "no-store").json(await details(campaign, reportView(campaign, req.query.view)));
}

async function getCampaignProgress(req, res) {
  let campaign = await findCampaign(req.auth.workspaceId, req.query.emailId);
  if (!req.get("accept")?.includes("text/event-stream"))
    return res.json(await progress(campaign));
  res.set({
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    "X-Accel-Buffering": "no",
  });
  res.flushHeaders();
  let busy = false,
    closed = false;
  const send = async () => {
    if (busy || closed) return;
    busy = true;
    try {
      campaign = await findCampaign(req.auth.workspaceId, req.query.emailId);
      const data = await progress(campaign);
      if (!closed) res.write(`data: ${JSON.stringify(data)}\n\n`);
    } catch {
      if (!closed) res.end();
    } finally {
      busy = false;
    }
  };
  const interval = setInterval(send, 2000);
  req.on("close", () => {
    closed = true;
    clearInterval(interval);
  });
  send();
}

async function markBounce(req, res) {
  if (req.auth.role !== "owner") throw new HttpError(403, "Workspace owner access required");
  const campaign = await findCampaign(req.auth.workspaceId, req.body.emailId);
  if (campaign.provider === "sendgrid")
    throw new HttpError(400, "SendGrid delivery statuses are managed by signed webhook events");
  const email = normalizeEmail(req.body.recipientId || req.body.email || req.body.recipient);
  const status = req.body.bounceStatus || req.body.status || "hard";
  if (!["hard", "soft", "no"].includes(status)) throw new HttpError(400, "Invalid bounce status");
  const recipient = await CampaignRecipient.findOneAndUpdate(
    { workspaceId: req.auth.workspaceId, campaignId: campaign._id, email },
    { $set: { bounceStatus: status, status: status === "no" ? "delivered" : "bounced" } },
    { new: true }
  );
  if (!recipient) throw new HttpError(404, "Recipient not found");
  if (status === "hard")
    await Suppression.updateOne(
      { workspaceId: req.auth.workspaceId, email, reason: "hard_bounce" },
      {
        $setOnInsert: {
          workspaceId: req.auth.workspaceId,
          email,
          reason: "hard_bounce",
          campaignId: campaign._id,
        },
      },
      { upsert: true }
    );
  await CampaignEvent.create({
    workspaceId: req.auth.workspaceId,
    campaignId: campaign._id,
    recipientId: recipient._id,
    type: status === "no" ? "delivery" : "bounce",
  });
  res.json({ success: true });
}

const REPORT_FIELDS = ["Campaign", "Email", "Delivery status", "Bounced", "Unsubscribed", "Sent at", "Last activity",
    "Open count", "Click count", "Last opened", "Last clicked", "IP", "City", "Region", "Country", "Device", "Browser", "OS", "Processed at", "Clicked URL"];

function campaignReportRecords(campaign, rows) {
  const value = input => input === undefined || input === null || (typeof input === "string" && (!input.trim() || /^(?:n\/?a|unknown|\?)$/i.test(input.trim()))) ? "NA" : input;
  const timestamp = input => input instanceof Date ? input.getTime() : Date.parse(input);
  const date = input => input && Number.isFinite(timestamp(input)) ? new Date(input).toISOString() : "NA";
  const labels = { pending:"Pending", queued:"Queued", scheduled:"Scheduled", running:"Sending", sending:"Sending", completed:"Completed",
    needs_review:"Needs review", accepted:"Accepted", processed:"Processed", deferred:"Deferred", blocked:"Temporarily blocked",
    blocked_permanent:"Permanent message block", dropped:"Dropped", hard_bounce:"Hard bounce", bounce_unclassified:"Bounce (unclassified)",
    delivered:"Delivered", bounced:"Bounced", failed:"Failed", skipped:"Skipped" };

  const records = rows.map(row => {
    const delivery = value(row.deliveryStatus || row.status), bounce = value(row.bounceStatus);
    const latest = [row.sendAt, row.processedAt, row.lastDeliveryEventAt, row.lastOpen, row.lastClick, row.lastEngagementAt]
      .filter(input => input && Number.isFinite(timestamp(input))).sort((a,b) => timestamp(b) - timestamp(a))[0];
    const record = {
      Campaign: campaign.name, Email: value(row.recipientId || row.recipient),
      "Delivery status": labels[delivery] || delivery,
      Bounced: bounce === "NA" ? "NA" : String(bounce).charAt(0).toUpperCase() + String(bounce).slice(1),
      Unsubscribed: row.unsubscribe === true ? "Yes" : row.unsubscribe === false ? "No" : "NA",
      "Sent at": date(row.sendAt), "Last activity": date(latest),
      "Open count": value(row.totalOpen), "Click count": value(row.totalClick),
      "Last opened": date(row.lastOpen), "Last clicked": date(row.lastClick), IP: value(row.ip), City: value(row.city),
      Region: value(row.region), Country: value(row.country), Device: value(row.device), Browser: value(row.browser), OS: value(row.os),
      "Processed at": date(row.processedAt), "Clicked URL": value(row.clickedUrl),
    };
    return record;
  });
  return records;
}

// Generate to an owned temporary file first: failures never produce a partial workbook.
async function exportBulkReport(req, res) {
  const input = req.body.emailIds;
  if (!Array.isArray(input) || !input.length || input.length > 500)
    throw new HttpError(400, "Select between 1 and 500 campaigns to export");
  const names = input.map(name => required(name, "Campaign name", 150));
  if (new Set(names).size !== names.length) throw new HttpError(400, "Select each campaign only once");
  const workspaceId = req.auth.workspaceId;
  const campaigns = await Campaign.find({ workspaceId, name: { $in: names } }).select("_id workspaceId name provider trackingSource").lean();
  if (campaigns.length !== names.length) throw new HttpError(404, "A selected campaign was deleted or is not accessible. Refresh and select again.");
  const ordered = names.map(name => campaigns.find(campaign => campaign.name === name));
  const counts = await CampaignRecipient.aggregate([
    { $match: { workspaceId: ordered[0].workspaceId, campaignId: { $in: ordered.map(campaign => campaign._id) } } },
    { $group: { _id: "$campaignId", total: { $sum: 1 } } },
  ]);
  const emptyNames = ordered.filter(campaign => !counts.some(item => String(item._id) === String(campaign._id) && item.total > 0)).map(campaign => campaign.name);
  // Four metadata rows, optional empty-campaign notes, then one common header.
  const headerRow = 5 + emptyNames.length;
  const estimatedRows = headerRow + counts.reduce((sum, item) => sum + item.total, 0);
  if (estimatedRows > 1048576) throw new HttpError(400, "The selected reports exceed Excel's single-sheet row limit. Export fewer campaigns.");
  const exporter = await require("../models/user.model").findOne({ _id: req.auth.userId, workspaceId, active: true }).select("firstName lastName email").lean();
  if (!exporter) throw new HttpError(401, "Session is no longer valid");
  const exporterName = [exporter.firstName, exporter.lastName].filter(Boolean).join(" ").trim() || exporter.email;
  const fs = require("fs/promises"), os = require("os"), path = require("path"), ExcelJS = require("exceljs");
  const exportedAt = new Date(), directory = await fs.mkdtemp(path.join(os.tmpdir(), "trueblaster-bulk-export-"));
  const file = path.join(directory, "reports.xlsx");
  let workbook, complete = false, cancelled = false, fileError;
  const onClose = () => { cancelled = true; };
  res.on("close", onClose);
  const check = () => { if (cancelled || res.destroyed) throw new Error("Export cancelled"); if (fileError) throw fileError; };
  try {
    workbook = new ExcelJS.stream.xlsx.WorkbookWriter({ filename: file, useStyles: true, useSharedStrings: false, zip: { zlib: { level: 3 } } });
    workbook.stream.on("error", error => { fileError = error; });
    workbook.creator = exporterName; workbook.created = exportedAt;
    const sheet = workbook.addWorksheet("Campaign reports", { views: [{ state: "frozen", ySplit: headerRow }] });
    const widths = [34,36,26,16,16,27,27,16,16,27,27,42,24,24,18,18,24,20,27,60];
    sheet.columns = REPORT_FIELDS.map((key,index) => ({ key, width: widths[index], style: { alignment: { vertical: "top", wrapText: true } } }));
    const title = sheet.addRow(["TrueBlastr campaign reports"]); title.font = { bold: true, size: 16 }; title.height = 25;
    sheet.mergeCells(1, 1, 1, REPORT_FIELDS.length); title.commit();
    sheet.addRow(["Exported by", exporterName]).commit();
    sheet.addRow(["Account email", exporter.email]).commit();
    sheet.addRow(["Exported at (UTC)", exportedAt.toISOString()]).commit();
    // Keep empty selections visible above the table without inserting fake recipient rows.
    for (const name of emptyNames) { const note = sheet.addRow(["No recipient records", name]); note.height = 60; note.commit(); }
    const header = sheet.addRow(REPORT_FIELDS); header.font = { bold: true }; header.height = 30;
    header.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1F4EE" } }; header.commit();
    let rowCount = headerRow;
    const add = values => { if (++rowCount > 1048576) throw new HttpError(400, "The reports exceed Excel's row limit. Export fewer campaigns."); return sheet.addRow(values); };
    for (let index = 0; index < ordered.length; index++) {
      check();
      const campaign = ordered[index], view = reportView(campaign);
      if (!(await Campaign.exists({ _id: campaign._id, workspaceId }))) throw new HttpError(409, "A selected campaign was deleted during export. Refresh and try again.");
      // Legacy provider reports need their template to classify historical clicks.
      // Load it one campaign at a time instead of retaining every selected HTML document.
      const source = campaign.provider === "sendgrid" && campaign.trackingSource !== "first_party"
        ? await Campaign.findOne({ _id: campaign._id, workspaceId }).lean() : campaign;
      if (!source) throw new HttpError(409, "A selected campaign was deleted during export. Refresh and try again.");
      const records = campaignReportRecords(campaign, await details(source, view));
      check();
      for (let number = 0; number < records.length; number++) {
        // Plain string cell values are never interpreted as Excel formulas.
        const values = REPORT_FIELDS.map(field => records[number][field]);
        const row = add(values); row.height = Math.min(120,Math.max(30,...values.map((value,column) => Math.ceil(String(value).length / widths[column]) * 15))); row.commit();
        if (number % 250 === 0) { await new Promise(resolve => setImmediate(resolve)); check(); }
      }
    }
    if (await Campaign.countDocuments({ workspaceId, _id: { $in: ordered.map(campaign => campaign._id) } }) !== ordered.length)
      throw new HttpError(409, "A selected campaign was deleted during export. Refresh and try again.");
    sheet.autoFilter = { from: { row: headerRow, column: 1 }, to: { row: rowCount, column: REPORT_FIELDS.length } };
    check(); sheet.commit(); await workbook.commit(); complete = true; check();
    res.set("Cache-Control", "no-store");
    const name = "trueblastr_reports_" + exportedAt.toISOString().replace(/[^0-9TZ]/g, "") + ".xlsx";
    await new Promise((resolve,reject) => res.download(file,name,error => error ? reject(error) : resolve()));
  } catch (error) {
    if (!res.destroyed) throw error;
  } finally {
    res.removeListener("close",onClose);
    if (!complete && workbook) {
      workbook.zip?.abort();
      if (!workbook.stream.closed) await new Promise(resolve => { workbook.stream.once("close",resolve); workbook.stream.destroy(); });
    }
    const resolved = path.resolve(directory);
    if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith("trueblaster-bulk-export-")) throw new Error("Unexpected export cleanup path");
    await fs.rm(resolved,{ recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

async function exportCampaignCsv(req, res) {
  const campaign = await findCampaign(req.auth.workspaceId, req.query.emailId);
  const rows = await details(campaign, reportView(campaign, req.query.view));
  const safe = input => typeof input === "string" && /^[=+\-@\t\r\n]/.test(input) ? "'" + input : input;
  const records = campaignReportRecords(campaign,rows).map(record => Object.fromEntries(Object.entries(record).map(([key,value]) => [key,safe(value)])));
  res.type("text/csv").attachment(campaign.name.replace(/[^a-z0-9_-]/gi,"_") + "_data.csv").send(new Parser({ fields: REPORT_FIELDS }).parse(records));
}

// Validate and snapshot a new queued or scheduled campaign.
// Campaign names are unique within a workspace, so every lookup includes its owner.
async function findCampaign(workspaceId, name) {
  const doc = await Campaign.findOne({ workspaceId, name: required(name, "emailId", 150) });
  if (!doc) throw new HttpError(404, "Campaign not found");
  return doc;
}

async function createCampaign(req) {
  checkCampaignConfig(req.workspace);
  const workspaceId = req.auth.workspaceId;
  const name = required(req.body.emailId, "Campaign name", 150);
  const subject = required(req.body.subject, "Subject", 998);
  required(req.body.body, "Email body", 1000000);
  const html = req.body.body; // Validate without trimming or rewriting the original template.
  const listName = required(req.body.listName, "List name", 150);
  const compliance = complianceConfig(req.workspace);
  validateTemplateCompliance(html, String(req.body.style || ""), compliance);
  const senderEmail = resolveSender(req.workspace);
  const group = process.env.SENDGRID_UNSUBSCRIBE_GROUP_ID;
  let redirectUrl = "";
  if (req.body.redirectUrl) {
    let url;
    try {
      url = new URL(req.body.redirectUrl);
    } catch {
      throw new HttpError(400, "Invalid redirect URL");
    }
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password)
      throw new HttpError(400, "Redirect URL must use HTTP(S)");
    redirectUrl = url.toString();
  }
  let scheduleTime = new Date();
  if (req.body.scheduleTime) {
    scheduleTime = new Date(req.body.scheduleTime);
    if (!Number.isFinite(scheduleTime.getTime())) throw new HttpError(400, "Invalid schedule time");
  }
  let campaign;
  // Snapshot content and recipients atomically; later list edits must not change this campaign.
  await mongoose.connection.transaction(async (session) => {
    const list = await ContactList.findOne({ workspaceId, name: listName }).session(session);
    if (!list) throw new HttpError(404, "Contact list not found");
    let templateId;
    if (req.body.templateId) {
      if (typeof req.body.templateId !== "string" || !/^[a-f\d]{24}$/i.test(req.body.templateId)) throw new HttpError(400, "Invalid email template");
      const template = await require("../models/template.model").findOne({ _id: req.body.templateId, workspaceId }).select("_id").session(session);
      if (!template) throw new HttpError(404, "Email template no longer exists. Select another template.");
      templateId = template._id;
    }
    const links = await ListMembership.find({ workspaceId, listId: list._id })
      .session(session)
      .lean();
    const contacts = await Contact.find({
      workspaceId,
      _id: { $in: links.map((link) => link.contactId) },
    })
      .session(session)
      .lean();
    if (!contacts.length) throw new HttpError(400, "Contact list is empty");
    require("../config/local-safety").assertRecipients(contacts);
    if (contacts.length > 20000)
      throw new HttpError(400, "Use a list of at most 20,000 contacts per campaign");
    [campaign] = await Campaign.create(
      [
        {
          workspaceId,
          createdBy: req.auth.userId,
          name,
          subject,
          templateId,
          html,
          css: String(req.body.style || ""),
          listId: list._id,
          listName,
          senderEmail,
          testMode: require("../config/local-safety").testMode(),
          testRunId: require("../config/local-safety").testMode() ? process.env.SENDGRID_TEST_RUN_ID || "" : "",
          provider: "sendgrid",
          trackingSource: "first_party",
          sendgridProject: process.env.SENDGRID_PROJECT_ID,
          senderName: process.env.FROM_NAME || "TrueBlastr",
          replyTo: normalizeEmail(process.env.REPLY_TO_EMAIL || senderEmail),
          compliance,
          unsubscribeGroupId: group ? Number(group) : undefined,
          redirectUrl,
          scheduleTime,
          status: scheduleTime > new Date() ? "scheduled" : "queued",
          totalRecipients: contacts.length,
        },
      ],
      { session }
    );
    const suppressions = await Suppression.find({
      workspaceId,
      email: { $in: contacts.map((c) => c.email) },
    })
      .session(session)
      .lean();
    const blocked = new Map(suppressions.map((s) => [s.email, s.reason]));
    await CampaignRecipient.insertMany(
      contacts.map((c) => ({
        workspaceId,
        campaignId: campaign._id,
        contactId: c._id,
        email: c.email,
        firstName: c.firstName,
        lastName: c.lastName,
        companyName: c.companyName,
        contactNo: c.contactNo,
        jobTitle: c.jobTitle,
        linkedin: c.linkedin,
        customFields: c.customFields,
        status: blocked.has(c.email) ? "skipped" : "pending",
        skipReason: blocked.get(c.email) || "",
        bounceStatus: blocked.has(c.email) ? "dnd" : "NA",
        unsubscribe: blocked.get(c.email) === "unsubscribed",
      })),
      { session }
    );
  });
  return campaign;
}

// Aggregate campaign statistics and recipient delivery outcomes.
// Derive dashboard totals from the stored recipients belonging to this campaign.
async function summary(campaign, view = reportView(campaign)) {
  const scope = { workspaceId: campaign.workspaceId, campaignId: campaign._id };
  const engagementMatch = engagementFilter(campaign, view);
  const [totalSent, hardBounceCount, softBounceCount, events, unsubscribed] = await Promise.all([
    CampaignRecipient.countDocuments({ ...scope, $or: [{ messageId: { $exists: true } }, { providerMessageId: { $exists: true } }, { sendAt: { $exists: true } }] }),
    CampaignRecipient.countDocuments({ ...scope, bounceStatus: "hard" }),
    CampaignRecipient.countDocuments({ ...scope, bounceStatus: "soft" }),
    CampaignEvent.aggregate([
      { $match: { ...scope, ...engagementMatch } },
      { $group: { _id: { type: "$type", recipient: "$recipientId" }, count: { $sum: 1 } } },
      { $group: { _id: "$_id.type", unique: { $sum: 1 }, total: { $sum: "$count" } } },
    ]),
    CampaignRecipient.countDocuments({ ...scope, unsubscribe: true }),
  ]);
  const [attemptedCount, deliveredCount, deferredCount, droppedCount, spamReportCount, blockedCount, everDeferredCount, everSoftBounceCount, machineOpenCount] = await Promise.all([
    CampaignRecipient.countDocuments({ ...scope, attemptedAt: { $exists: true }, status: { $ne: "skipped" } }),
    CampaignRecipient.countDocuments({ ...scope, $or: [{ deliveryStatus: "delivered" }, { provider: { $ne: "sendgrid" }, status: "delivered" }] }),
    CampaignRecipient.countDocuments({ ...scope, deliveryStatus: "deferred" }),
    CampaignRecipient.countDocuments({ ...scope, deliveryStatus: "dropped" }),
    CampaignRecipient.countDocuments({ ...scope, complaint: true }),
    CampaignRecipient.countDocuments({ ...scope, deliveryStatus: "blocked" }),
    CampaignRecipient.countDocuments({ ...scope, deferredAt: { $exists: true } }),
    CampaignRecipient.countDocuments({ ...scope, softBounceAt: { $exists: true } }),
    CampaignEvent.countDocuments({ ...scope, type: "open", machineOpen: true }),
  ]);
  const [processedCount, permanentBlockCount, unclassifiedBounceCount] = await Promise.all([
    CampaignRecipient.countDocuments({ ...scope, processedAt: { $exists: true } }),
    CampaignRecipient.countDocuments({ ...scope, deliveryStatus: "blocked_permanent" }),
    CampaignRecipient.countDocuments({ ...scope, deliveryStatus: "bounce_unclassified" }),
  ]);
  const open = events.find((e) => e._id === "open") || {},
    click = events.find((e) => e._id === "click") || {};
  const raw = await CampaignEvent.aggregate([{ $match: { ...scope, ...engagementFilter(campaign, "all") } }, { $group: { _id: "$type", total: { $sum: 1 } } }]);
  const rawCount = type => raw.find(event => event._id === type)?.total || 0;
  const rate = (n) => (totalSent ? (n / totalSent) * 100 : 0);
  return {
    emailId: campaign.name,
    subject: campaign.subject, senderName: campaign.senderName, senderEmail: campaign.senderEmail, replyTo: campaign.replyTo,
    listName: campaign.listName, createdAt: campaign.createdAt,
    scheduleTime: campaign.scheduleTime, completedAt: campaign.completedAt,
    deliveryRate: rate(deliveredCount), unsubscribeRate: rate(unsubscribed),
    totalSent,
    campaignId: String(campaign._id), processedCount, permanentBlockCount, unclassifiedBounceCount,
    attemptedCount, acceptedCount: totalSent, deliveredCount, deferredCount, droppedCount,
    spamReportCount, blockedCount, everDeferredCount, everSoftBounceCount, machineOpenCount,
    trackingNotice: "Opens and button clicks are estimated engagement. A completed campaign means submissions finished, not that every message was delivered.",
    trackingSource: campaign.trackingSource || (campaign.provider === "sendgrid" ? "sendgrid" : "legacy"),
    reportView: view,
    engagementMethod: view === "all" ? "recorded" : "estimated",
    engagementAudit: { rawOpens: rawCount("open"), rawClicks: rawCount("click"), excludedOpens: rawCount("open") - (open.total || 0), excludedClicks: rawCount("click") - (click.total || 0) },
    uniqueOpens: open.unique || 0,
    totalOpens: open.total || 0,
    uniqueClicks: click.unique || 0,
    totalClicks: click.total || 0,
    openRate: rate(open.unique || 0),
    clickRate: rate(click.unique || 0),
    bounceRate: rate(hardBounceCount + softBounceCount),
    hardBounceCount,
    softBounceCount,
    unsubscribeCount: unsubscribed,
    lastActivity: campaign.createdAt,
    status: campaign.status,
    totalRecipients: campaign.totalRecipients,
  };
}

async function details(campaign, view = reportView(campaign)) {
  const scope = { workspaceId: campaign.workspaceId, campaignId: campaign._id };
  const engagementMatch = engagementFilter(campaign, view);
  const [recipients, counts, clicks, engagements] = await Promise.all([
    CampaignRecipient.find(scope).sort({ _id: 1 }).lean(),
    CampaignEvent.aggregate([
      { $match: { ...scope, ...engagementMatch } },
      { $group: { _id: { recipient: "$recipientId", type: "$type" }, count: { $sum: 1 }, lastAt: { $max: "$occurredAt" } } },
    ]),
    CampaignEvent.aggregate([
      { $match: { ...scope, ...engagementMatch, type: "click" } },
      { $sort: { occurredAt: -1, _id: -1 } },
      { $group: { _id: "$recipientId", last: { $first: "$$ROOT" } } },
    ]),
    CampaignEvent.aggregate([
      { $match: { ...scope, ...engagementMatch } },
      { $sort: { occurredAt: -1, _id: -1 } },
      { $group: { _id: "$recipientId", last: { $first: "$$ROOT" } } },
    ]),
  ]);
  const latestEngagement = new Map(engagements.map(e => [String(e._id), e.last]));
  const byRecipient = new Map(),
    lastClick = new Map(clicks.map((c) => [String(c._id), c.last]));
  for (const item of counts) {
    const key = String(item._id.recipient);
    if (!byRecipient.has(key)) byRecipient.set(key, {});
    byRecipient.get(key)[item._id.type] = item.count;
    byRecipient.get(key)[item._id.type + "At"] = item.lastAt;
  }
  return recipients.map((r) => {
    const counts = byRecipient.get(String(r._id)) || {},
      click = lastClick.get(String(r._id)) || {},
      engagement = latestEngagement.get(String(r._id)) || {};
    return {
      emailId: campaign.name,
      recipient: r.email,
      campaignId: String(campaign._id),
      // Contact identity/location comes only from the latest click in the selected view.
      ip: click.ip || "NA", city: click.city || "NA", region: click.region || "NA",
      country: click.country || "NA", device: click.device || "NA",
      browser: click.browser || "NA", os: click.os || "NA",
      organization: click.organization || "NA", asn: click.asn || "NA",
      userAgent: click.userAgent || "NA", trafficType: click.trafficType || "unknown",
      geoStatus: click.geoStatus || "not_provided", approximateLocation: true,
      lastEngagementAt: engagement.occurredAt || "NA", lastOpen: counts.openAt || "NA",
      processedAt: r.processedAt || "NA", lastDeliveryEventAt: r.lastDeliveryEventAt || "NA",
      totalOpen: counts.open || 0,
      totalClick: counts.click || 0,
      lastClick: click.occurredAt || "NA",
      sendAt: r.sendAt || "NA",
      bounceStatus: r.bounceStatus,
      unsubscribe: r.unsubscribe,
      status: r.status,
      deliveryStatus: r.deliveryStatus || r.status,
      deliveryReason: r.deliveryReason || "",
      smtpStatus: r.smtpStatus || "",
      providerMessageId: r.providerMessageId || r.messageId || "",
      clickedUrl: click.url || "",
      complaint: r.complaint || false,
      error: r.error || r.skipReason || "",
    };
  });
}

async function progress(campaign) {
  const scope = { workspaceId: campaign.workspaceId, campaignId: campaign._id };
  const [sent, processed] = await Promise.all([
    CampaignRecipient.countDocuments({ ...scope, $or: [{ messageId: { $exists: true } }, { providerMessageId: { $exists: true } }, { sendAt: { $exists: true } }] }),
    CampaignRecipient.countDocuments({ ...scope, status: { $nin: ["pending", "sending"] } }),
  ]);
  return { sent, processed, total: campaign.totalRecipients, status: campaign.status };
}

module.exports = handlers({ listCampaigns, exportBulkReport, duplicateCampaign, deleteCampaign, sendCampaign, listCampaignIds, listContactLists, getCampaignAnalytics, getCampaignDetails, getCampaignProgress, markBounce, exportCampaignCsv });

module.exports.closeAnalyticsStreams = closeAnalyticsStreams;
