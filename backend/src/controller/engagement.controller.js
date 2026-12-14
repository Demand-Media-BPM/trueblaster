const cheerio = require("cheerio");

const VERSION = 1;
const AUTOMATED = /bot|crawler|scanner|safelinks|proofpoint|mimecast|barracuda|headless|curl\/|wget\/|python-requests|go-http-client|facebookexternalhit|preview/i;
const IMAGE_PROXY = /googleimageproxy|ggpht\.com|googleweblight|yahoo.*proxy|Chrome\/42\.0\.2311\.135.*Edge\/12\.246/i;
const BROWSER = /(?:Chrome|Chromium|Firefox|Safari|Edg|Edge|OPR|MSIE|Trident)\//i;
const BUTTONS = 'a[data-tb-button="true"], a.email-button, a[role="button"], [data-tb-block="button"] a';

function normalizedUrl(value) {
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    url.hash = "";
    return url.href;
  } catch { return null; }
}

// Use the same rendered destinations as the outgoing copy, including overrides and personalisation.
function buttonDestinations(campaign, recipient = {}) {
  const { render, complianceConfig } = require("./mail.controller");
  const $ = cheerio.load(render(campaign, recipient, true));
  const approved = complianceConfig({}, campaign).approvedUnsubscribeUrls;
  const buttons = new Set(), ordinary = new Set();
  $("a[href]").each((_, element) => {
    const link = $(element), href = link.attr("href"), url = normalizedUrl(href);
    if (!url || link.attr("data-tb-unsubscribe") !== undefined || approved.includes(href) ||
        /\/track-unsubscribe(?:\?|$)/i.test(href)) return;
    if (link.is(BUTTONS)) buttons.add(url);
    else ordinary.add(url);
  });
  // A shared destination cannot prove which of two different links was clicked.
  return { buttons, ambiguous: new Set([...buttons].filter(url => ordinary.has(url))) };
}

function classifyEngagement(event, metadata, campaign, recipient, { trustedButton = false } = {}) {
  if (!["open", "click"].includes(event.event)) return {};
  const result = (status, reason, isButtonClick = false) => ({
    engagementStatus: status, engagementReason: reason, engagementVersion: VERSION, isButtonClick,
  });
  if (event.event === "open" && event.sg_machine_open === true) return result("automated", "machine_open");
  const ua = typeof event.useragent === "string" ? event.useragent : "";
  if (AUTOMATED.test(ua) || metadata.trafficType === "automated") return result("automated", "scanner_agent");
  if (IMAGE_PROXY.test(ua) || metadata.trafficType === "privacy_proxy") return result("uncertain", "image_proxy");
  if (!BROWSER.test(ua)) return result("uncertain", "insufficient_browser_evidence");
  // A VPN/hosting flag alone does not establish automation. Never classify by IP alone.
  if (event.event === "open") return result("estimated", "browser_open");
  if (trustedButton) return result("estimated", "browser_button_click", true);
  const url = normalizedUrl(event.url), targets = buttonDestinations(campaign, recipient);
  if (!url || !targets.buttons.has(url)) return result("non_button", "not_campaign_button");
  if (targets.ambiguous.has(url)) return result("uncertain", "shared_button_destination", true);
  return result("estimated", "browser_button_click", true);
}

// Reports filter new classified events and conservatively assess historical events in-place.
// Old records are never rewritten as a side effect of viewing a report.
function engagementFilter(campaign, mode = "filtered") {
  if (campaign.trackingSource === "first_party") return {
    provider: "trueblaster", trackingSource: "first_party", type: { $in: ["open", "click"] },
    ...(mode === "all" ? {} : { engagementStatus: "estimated" }),
  };
  if (mode === "all") return { type: { $in: ["open", "click"] }, provider: { $ne: "trueblaster" } };
  if (campaign.provider !== "sendgrid") return { type: { $in: ["open", "click"] } };
  const targets = buttonDestinations(campaign);
  const urls = [...targets.buttons].filter(url => !targets.ambiguous.has(url));
  const historical = {
    engagementStatus: { $exists: false }, machineOpen: { $ne: true },
    trafficType: { $nin: ["automated", "privacy_proxy"] },
    $and: [{ userAgent: { $regex: BROWSER } }, { userAgent: { $not: AUTOMATED } }, { userAgent: { $not: IMAGE_PROXY } }],
  };
  return { $or: [
    { type: { $in: ["open", "click"] }, engagementStatus: "estimated", engagementVersion: VERSION },
    { ...historical, type: "open" },
    { ...historical, type: "click", url: { $in: urls } },
  ] };
}

// Three distinct destinations in the same one-second interval are ambiguous, not proof of a person.
// Repeated activity on the same link is intentionally unaffected.
async function flagRapidLinkActivity(Event, scope, occurredAt, session, source = { provider: "sendgrid" }) {
  const window = { $gte: new Date(occurredAt.getTime() - 1000), $lte: new Date(occurredAt.getTime() + 1000) };
  const query = { ...scope, ...source, type: "click", occurredAt: window };
  const recent = await Event.find(query).select("url").session(session).lean();
  if (new Set(recent.map(event => normalizedUrl(event.url)).filter(Boolean)).size < 3) return;
  await Event.updateMany({ ...query, engagementStatus: "estimated" }, {
    $set: { engagementStatus: "uncertain", engagementReason: "rapid_multi_link_activity" },
  }, { session });
}

module.exports = { classifyEngagement, engagementFilter, flagRapidLinkActivity, normalizedUrl };
