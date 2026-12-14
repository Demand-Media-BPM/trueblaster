const mongoose = require("mongoose");
const axios = require("axios");
const uaParser = require("ua-parser-js");
const Campaign = require("../models/campaign.model");
const CampaignRecipient = require("../models/campaignRecipient.model");
const CampaignEvent = require("../models/campaignEvent.model");
const Suppression = require("../models/suppression.model");
const { verify } = require("../middleware/auth");
const { HttpError, handlers } = require("../middleware/request");

// Reuse one bounded, cached IPinfo implementation for provider and first-party engagement.
const geoCache = new Map();
const geoPending = new Map();
const { isIP } = require("net");
function publicIp(value) {
  let ip = String(value || "").replace(/^::ffff:/i, "");
  const family = isIP(ip);
  if (!family) return "";
  if (family === 4) {
    const [a, b, c] = ip.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && (b === 168 || (b === 0 && [0, 2].includes(c)))) ||
      (a === 198 && ([18, 19].includes(b) || (b === 51 && c === 100))) || (a === 203 && b === 0 && c === 113)) return "";
  } else if (/^(?:fc|fd|fe[89ab]|ff|2001:db8:)/i.test(ip) || /^::(?:1)?$/.test(ip)) return "";
  return ip;
}

function parseAgent(userAgent, machineOpen = false) {
  const ua = typeof userAgent === "string" ? userAgent.slice(0, 1000) : "";
  const parsed = uaParser(ua);
  return {
    userAgent: ua,
    device: parsed.device.type || (parsed.os.name && parsed.browser.name ? "desktop" : ""),
    browser: parsed.browser.name || "", os: parsed.os.name || "",
    trafficType: machineOpen ? "privacy_proxy" : /bot|crawler|scanner|safelinks|proofpoint|mimecast|barracuda/i.test(ua) ? "automated" : "unknown",
  };
}

async function enrichIp(rawIp, transport = axios) {
  if (!rawIp) return { geoStatus: "not_provided" };
  const ip = publicIp(rawIp);
  if (!ip) return { geoStatus: "non_public" };
  if (!process.env.IPINFO_TOKEN) return { geoStatus: "disabled" };
  const cached = geoCache.get(ip);
  if (cached?.until > Date.now()) return cached.value;
  if (geoPending.has(ip)) return geoPending.get(ip);
  const promise = (async () => {
    let value, ttl;
    const str = v => typeof v === "string" ? v.slice(0, 250) : "";
    try {
      const response = await transport.get(`https://ipinfo.io/${encodeURIComponent(ip)}/json`, {
        headers: { Authorization: `Bearer ${process.env.IPINFO_TOKEN}` }, timeout: 2000, maxRedirects: 0,
      });
      const data = response.data || {};
      const organization = str(data.org || data.company?.name || data.asn?.name || data.as_name);
      value = { city: str(data.city), region: str(data.region), country: str(data.country || data.country_code),
        organization, asn: str(typeof data.asn === "string" ? data.asn : data.asn?.asn) || organization.match(/^AS\d+/)?.[0] || "",
        networkProxy: ["proxy", "vpn", "tor", "relay", "hosting"].some(key => data.privacy?.[key] === true),
        geoStatus: "available", geoEnrichedAt: new Date(),
      };
      ttl = Math.max(60, Math.min(Number(process.env.IPINFO_CACHE_TTL_SECONDS) || 3600, 86400)) * 1000;
    } catch (error) {
      value = { geoStatus: error.response?.status === 429 ? "rate_limited" : "unavailable" };
      ttl = 60000;
    }
    if (geoCache.size >= 1000) geoCache.delete(geoCache.keys().next().value);
    geoCache.set(ip, { until: Date.now() + ttl, value });
    return value;
  })();
  geoPending.set(ip, promise);
  try { return await promise; } finally { geoPending.delete(ip); }
}


async function engagementMetadata(event) {
  const timestamp = Number(event.timestamp) * 1000;
  const days = Number(process.env.TRACKING_METADATA_RETENTION_DAYS || 30);
  if (Number.isFinite(timestamp) && timestamp < Date.now() - days * 86400000)
    return { ip: "", userAgent: "", device: "", browser: "", os: "", geoStatus: "anonymized", metadataAnonymizedAt: new Date() };
  const raw = typeof event.ip === "string" ? event.ip.trim().replace(/^::ffff:/i, "") : "";
  const ip = isIP(raw) ? raw : "";
  const agent = parseAgent(event.useragent, event.sg_machine_open === true);
  const geo = await enrichIp(ip);
  return { ip, ...agent, ...geo, ...(geo.networkProxy && agent.trafficType === "unknown" ? { trafficType: "network_proxy" } : {}) };
}

async function anonymizeTrackingMetadata(now = new Date()) {
  const days = Number(process.env.TRACKING_METADATA_RETENTION_DAYS || 30);
  if (!Number.isInteger(days) || days < 1 || days > 365) throw new Error("TRACKING_METADATA_RETENTION_DAYS must be 1–365");
  const cutoff = new Date(now.getTime() - days * 86400000);
  return CampaignEvent.updateMany({ occurredAt: { $lt: cutoff }, metadataAnonymizedAt: { $exists: false } }, {
    $set: { ip: "", city: "", region: "", country: "", organization: "", asn: "", userAgent: "",
      device: "", browser: "", os: "", networkProxy: false, geoStatus: "anonymized", metadataAnonymizedAt: now },
  });
}

function startMetadataRetention() {
  const run = () => anonymizeTrackingMetadata().catch(error => console.error("Tracking metadata retention failed:", error.name));
  run();
  const timer = setInterval(run, 3600000);
  timer.unref();
  return () => clearInterval(timer);
}

// Bind each public tracking token to its action, workspace, campaign, and recipient.
async function resolveTracking(token, action) {
  let data;
  try {
    data = verify(token, "tracking");
    if (
      data.action !== action ||
      ![data.workspaceId, data.campaignId, data.recipientId].every((id) =>
        typeof id === "string" && /^[a-f0-9]{24}$/i.test(id)
      )
    )
      throw new Error();
  } catch {
    throw new HttpError(400, "Invalid tracking link");
  }
  let recipient = await CampaignRecipient.findOne({
    _id: data.recipientId,
    workspaceId: data.workspaceId,
    campaignId: data.campaignId,
  });
  let campaign =
    recipient && (await Campaign.findOne({ _id: data.campaignId, workspaceId: data.workspaceId }));
  if (!recipient || !campaign) {
    const route = await require("../models/campaignLink.model").findOne({ _id: data.recipientId, workspaceId: data.workspaceId, campaignId: data.campaignId }).lean();
    if (!route) throw new HttpError(404, "Tracking link not found");
    recipient = { _id: route._id, email: route.email, sendAttemptId: route.sendAttemptId };
    campaign = { _id: route.campaignId, workspaceId: route.workspaceId, name: "Deleted campaign", deleted: true,
      trackingSource: route.trackingSource, sendgridProject: route.sendgridProject, redirectUrl: route.redirectUrl };
  }
  if (campaign.trackingSource === "first_party" && action !== "unsubscribe") {
    if (campaign.sendgridProject !== process.env.SENDGRID_PROJECT_ID) throw new HttpError(404, "Tracking link not found for this project");
    if (data.version !== 2 || data.trackingSource !== "first_party" || !data.sendAttemptId || data.sendAttemptId !== recipient.sendAttemptId)
      throw new HttpError(400, "Tracking link does not match this send attempt");
    if (action === "click") {
      let url;
      try { url = new URL(data.destination); } catch { throw new HttpError(400, "Invalid click destination"); }
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || !/^\d+$/.test(data.linkId || ""))
        throw new HttpError(400, "Invalid click destination");
    }
  }
  return { recipient, campaign, data };
}

async function recordTracking(req, action) {
  const { recipient, campaign, data } = await resolveTracking(req.query.token, action);
  const scope = {
    workspaceId: campaign.workspaceId,
    campaignId: campaign._id,
    recipientId: recipient._id,
  };
  const type = action === "pixel" ? "open" : action;
  if (type === "unsubscribe") {
    await mongoose.connection.transaction(async (session) => {
      const active = await Campaign.updateOne({ _id: campaign._id, workspaceId: campaign.workspaceId }, { $inc: { eventRevision: 1 } }, { session });
      await Suppression.updateOne(
        { workspaceId: campaign.workspaceId, email: recipient.email, reason: "unsubscribed" },
        {
          $setOnInsert: {
            workspaceId: campaign.workspaceId,
            email: recipient.email,
            firstName: recipient.firstName,
            lastName: recipient.lastName,
            companyName: recipient.companyName,
            reason: "unsubscribed",
            campaignId: campaign._id,
            campaignName: campaign.name,
          },
        },
        { upsert: true, session }
      );
      if (!active.matchedCount) return;
      await CampaignRecipient.updateOne(
        { _id: recipient._id, workspaceId: campaign.workspaceId, campaignId: campaign._id },
        { $set: { unsubscribe: true } },
        { session }
      );
      await CampaignEvent.updateOne(
        { workspaceId: campaign.workspaceId, dedupeKey: `unsubscribe:${recipient._id}` },
        { $setOnInsert: { ...scope, type, occurredAt: new Date() } },
        { upsert: true, session }
      );
    });
    return { campaign, recipient };
  }
  if (campaign.deleted) return { campaign, recipient, destination: data.destination };
  if (campaign.trackingSource === "first_party") return recordFirstPartyRequest(req, campaign, recipient, data);
  if (campaign.provider === "sendgrid") return { campaign, recipient };
  const userAgent = req.get("user-agent") || "";
  if (/bot|crawler|preview|headless/i.test(userAgent)) return { campaign, recipient };
  const metadata = await engagementMetadata({ ip: req.ip, useragent: userAgent, timestamp: Date.now() / 1000 });
  // One tracked request per recipient/action per five-second window limits scanner refresh duplicates.
  const dedupeKey = `${type}:${recipient._id}:${Math.floor(Date.now() / 5000)}`;
  await mongoose.connection.transaction(async session => {
    const active = await Campaign.updateOne({ _id: campaign._id, workspaceId: campaign.workspaceId }, { $inc: { eventRevision: 1 } }, { session });
    if (!active.matchedCount) return;
  await CampaignEvent.updateOne(
    { workspaceId: campaign.workspaceId, dedupeKey },
    {
      $setOnInsert: {
        ...scope,
        type,
        occurredAt: new Date(),
        ...metadata,
      },
    },
    { upsert: true, session }
  );
  });
  return { campaign, recipient };
}

// Persist each observed request before replying; enrichment is leased from these same events.
async function recordFirstPartyRequest(req, campaign, recipient, data) {
  const crypto = require("crypto");
  const action = data.action, occurredAt = new Date();
  const scope = { workspaceId: campaign.workspaceId, campaignId: campaign._id, recipientId: recipient._id };
  const userAgent = req.get("user-agent") || "";
  const ip = isIP(String(req.ip || "").replace(/^::ffff:/i, "")) ? String(req.ip).replace(/^::ffff:/i, "") : "";
  const metadata = { ip, ...parseAgent(userAgent), geoStatus: "pending" };
  const event = { event: action === "pixel" ? "open" : "click", useragent: userAgent, url: data.destination };
  const { classifyEngagement, flagRapidLinkActivity } = require("./engagement.controller");
  const classification = classifyEngagement(event, metadata, campaign, recipient, { trustedButton: action === "click" });
  await mongoose.connection.transaction(async session => {
    const active = await Campaign.updateOne({ _id: campaign._id, workspaceId: campaign.workspaceId }, { $inc: { eventRevision: 1 } }, { session });
    if (!active.matchedCount) return;
  await CampaignEvent.create([{ ...scope, type: event.event, occurredAt, ...metadata, ...classification,
    dedupeKey: "firstparty:" + crypto.randomUUID(), provider: "trueblaster", trackingSource: "first_party",
    sendgridProject: campaign.sendgridProject, sendAttemptId: data.sendAttemptId, url: data.destination || "", linkId: data.linkId,
    enrichmentStatus: "pending", enrichmentAttempts: 0,
  }], { session });
  // No event is discarded. A burst changes only the optional filtered view.
  if (action === "click") await flagRapidLinkActivity(CampaignEvent, scope, occurredAt, session, { provider: "trueblaster", trackingSource: "first_party" })
    .catch(error => console.error("Tracking burst check failed:", error.name));
  });
  return { campaign, recipient, destination: data.destination };
}

async function enrichFirstPartyEvents(limit = 10) {
  const project = process.env.SENDGRID_PROJECT_ID || "";
  if (!/^[\w-]{1,80}$/.test(project) || (process.env.NODE_ENV === "development" && !/-(?:local|test)$/.test(project))) return 0;
  let processed = 0;
  for (let index = 0; index < limit; index++) {
    const now = new Date();
    const event = await CampaignEvent.findOneAndUpdate({ provider: "trueblaster", trackingSource: "first_party",
      sendgridProject: process.env.SENDGRID_PROJECT_ID,
      $or: [{ enrichmentStatus: "pending" }, { enrichmentStatus: "processing", enrichmentLeaseUntil: { $lt: now } }],
    }, { $set: { enrichmentStatus: "processing", enrichmentLeaseUntil: new Date(Date.now() + 30000) }, $inc: { enrichmentAttempts: 1 } }, { new: true, sort: { occurredAt: 1 } }).lean();
    if (!event) break;
    try {
      const days = Number(process.env.TRACKING_METADATA_RETENTION_DAYS || 30);
      const expired = event.occurredAt < new Date(Date.now() - days * 86400000);
      const geo = expired || event.metadataAnonymizedAt ? { geoStatus: "anonymized" } : await enrichIp(event.ip);
      const filter = { _id: event._id, enrichmentStatus: "processing", enrichmentLeaseUntil: event.enrichmentLeaseUntil };
      if (!expired && !event.metadataAnonymizedAt) filter.metadataAnonymizedAt = { $exists: false };
      await CampaignEvent.updateOne(filter, { $set: { ...geo, enrichmentStatus: "complete" }, $unset: { enrichmentLeaseUntil: 1 } });
      // Retention can race an in-flight lookup; release the job without restoring erased metadata.
      await CampaignEvent.updateOne({ _id: event._id, enrichmentStatus: "processing", enrichmentLeaseUntil: event.enrichmentLeaseUntil, metadataAnonymizedAt: { $exists: true } },
        { $set: { enrichmentStatus: "complete" }, $unset: { enrichmentLeaseUntil: 1 } });
      processed++;
    } catch {
      await CampaignEvent.updateOne({ _id: event._id, enrichmentLeaseUntil: event.enrichmentLeaseUntil }, { $set: { enrichmentStatus: "pending" }, $unset: { enrichmentLeaseUntil: 1 } }).catch(() => {});
      break;
    }
  }
  return processed;
}

function startTrackingEnrichment() {
  let running = null, stopped = false;
  const tick = () => {
    if (!stopped && !running) running = enrichFirstPartyEvents().catch(error => console.error("Tracking enrichment failed:", error.name)).finally(() => { running = null; });
  };
  const timer = setInterval(tick, 1000); timer.unref(); tick();
  return async () => { stopped = true; clearInterval(timer); await running; };
}

// Public endpoints require signed recipient links.
async function trackPixel(req, res) {
  if (req.method === "HEAD") await resolveTracking(req.query.token, "pixel");
  else await recordTracking(req, "pixel");
  const pixel = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64");
  res
    .set({ "Content-Type": "image/gif", "Cache-Control": "private, no-cache, no-store, must-revalidate, max-age=0", "Pragma": "no-cache", "Expires": "0", "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff" })
    .send(pixel);
}

async function trackClick(req, res) {
  const { campaign, destination } = req.method === "HEAD" ? await resolveTracking(req.query.token, "click").then(result => ({ ...result, destination: result.data.destination })) : await recordTracking(req, "click");
  res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  if (destination) res.redirect(302, destination);
  else if (campaign.redirectUrl) res.redirect(campaign.redirectUrl);
  else res.send("Thank you for your interest.");
}

async function trackUnsubscribe(req, res) {
  const { campaign } = await resolveTracking(req.query.token, "unsubscribe");
  res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; form-action 'self'; frame-ancestors 'none'" });
  if (req.method === "POST") {
    if (req.body?.confirm !== "unsubscribe" && req.body?.["List-Unsubscribe"] !== "One-Click")
      throw new HttpError(400, "Confirm unsubscribe or use the one-click unsubscribe form");
    await recordTracking(req, "unsubscribe");
    return res.type("html").send("<!doctype html><title>Unsubscribed</title><h1>You have been unsubscribed.</h1><p>You will no longer receive marketing emails from this workspace.</p>");
  }
  const { htmlEscape } = require("./mail.controller");
  const action = "/api/campaign/track-unsubscribe?token=" + encodeURIComponent(req.query.token);
  res.type("html").send(`<!doctype html><meta name="viewport" content="width=device-width"><title>Unsubscribe</title><h1>Unsubscribe from marketing emails</h1><p>Confirm that you want to stop receiving marketing emails from this workspace (campaign: ${htmlEscape(campaign.name)}).</p><form method="post" action="${htmlEscape(action)}"><button name="confirm" value="unsubscribe">Confirm unsubscribe</button></form>`);
}

module.exports = { enrichFirstPartyEvents, startTrackingEnrichment, publicIp, enrichIp, parseAgent, engagementMetadata, anonymizeTrackingMetadata, startMetadataRetention, ...handlers({ trackPixel, trackClick, trackUnsubscribe }), resolveTracking, recordTracking };
