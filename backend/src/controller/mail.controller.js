const axios = require("axios");
const juice = require("juice");
const { sign, verify } = require("../middleware/auth");
const { HttpError, normalizeEmail, required, asyncHandler } = require("../middleware/request");

function checkMailConfig({ preview = false } = {}) {
  if (!preview) require("../config/local-safety").testSettings();
  if (!process.env.SENDGRID_API_KEY || !/^[\w-]{1,80}$/.test(process.env.SENDGRID_PROJECT_ID || ""))
    throw new HttpError(503, "Configure SENDGRID_API_KEY and SENDGRID_PROJECT_ID before sending");
  let url;
  try { url = new URL(process.env.PUBLIC_API_URL || ""); } catch {
    throw new HttpError(503, "PUBLIC_API_URL must be configured before sending");
  }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new HttpError(503, "PUBLIC_API_URL must be an HTTP(S) backend URL");
  if (process.env.NODE_ENV === "production" && url.protocol !== "https:")
    throw new HttpError(503, "PUBLIC_API_URL must use HTTPS in production");
  resolveSender();
}

// Only explicitly allowed, authenticated senders may use this integration.
function resolveSender(workspace = {}) {
  const configured = process.env.FROM_EMAIL || "";
  const email = normalizeEmail(workspace.senderEmail || configured);
  const allowed = (process.env.SENDGRID_ALLOWED_SENDERS || configured).split(",").map(v => v.trim().toLowerCase());
  if (!allowed.includes(email)) throw new HttpError(503, "Workspace sender is not allowed for this SendGrid integration");
  return configured.toLowerCase() === email ? configured : email;
}

function checkCampaignConfig(workspace) {
  checkMailConfig();
  if (workspace) resolveSender(workspace);
  require("./sendgrid.controller").verificationKeys();
  const group = process.env.SENDGRID_UNSUBSCRIBE_GROUP_ID;
  if (group && (!/^\d+$/.test(group) || Number(group) < 1 || !Number.isSafeInteger(Number(group))))
    throw new HttpError(503, "SENDGRID_UNSUBSCRIBE_GROUP_ID must be a positive integer");
  normalizeEmail(process.env.REPLY_TO_EMAIL || process.env.FROM_EMAIL);
}

function htmlEscape(value) {
  return String(value || "").replace(/[&<>"']/g,
    char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

function trackingUrl(campaign, recipient, action, options = {}) {
  const payload = { workspaceId: String(campaign.workspaceId), campaignId: String(campaign._id), recipientId: String(recipient._id), action };
  if (campaign.trackingSource === "first_party" && action !== "unsubscribe") {
    if (!/^[a-f0-9-]{36}$/i.test(recipient.sendAttemptId || "")) throw new HttpError(503, "Tracking requires a persisted send attempt");
    Object.assign(payload, { version: 2, trackingSource: "first_party", sendAttemptId: recipient.sendAttemptId });
    if (action === "click") {
      let destination;
      try { destination = new URL(options.destination); } catch { throw new HttpError(400, "Invalid button destination"); }
      if (!["http:", "https:"].includes(destination.protocol) || destination.username || destination.password)
        throw new HttpError(400, "Button destination must use HTTP(S)");
      Object.assign(payload, { destination: destination.href, linkId: options.linkId });
    }
  }
  const token = sign(payload, "tracking");
  if (token.length > 4096) throw new HttpError(400, "Button destination is too long for a tracking link");
  return process.env.PUBLIC_API_URL.replace(/\/$/, "") + "/api/campaign/track-" + action + "?token=" + encodeURIComponent(token);
}

// These values are administrator-controlled. Campaign request fields cannot approve an address or URL.
function configuredList(value, name) {
  if (value === undefined || value === "") return [];
  let values = value;
  if (typeof value === "string") {
    try { values = JSON.parse(value); } catch {
      throw new HttpError(503, `${name} must be a JSON array of approved values`);
    }
  }
  if (!Array.isArray(values) || values.length > 100 || values.some(item => typeof item !== "string"))
    throw new HttpError(503, `${name} must contain at most 100 approved strings`);
  return values.map(item => item.trim()).filter(Boolean);
}

function usablePostalAddress(value) {
  return typeof value === "string" && value.trim().length >= 10 && value.length <= 2000 && /[\p{L}]/u.test(value) && !/[<>{}]/.test(value) &&
    !/{{|<%|\b(?:placeholder|tbd|todo)\b|your\s+(?:(?:company|postal|mailing|street)\s+)?address|address\s+here|(?:automated\s+)?test\s+address|^n\/?a$/i.test(value);
}

function complianceConfig(workspace = {}, campaign = {}) {
  let source;
  if (campaign.compliance) source = campaign.compliance;
  else if (workspace.compliance) source = workspace.compliance;
  else if (campaign.postalAddress) source = { companyName: campaign.companyName, postalAddress: campaign.postalAddress };
  else source = {
    companyName: process.env.COMPANY_NAME,
    postalAddress: process.env.COMPANY_POSTAL_ADDRESS,
    approvedPostalAddresses: process.env.COMPLIANCE_APPROVED_POSTAL_ADDRESSES,
    approvedUnsubscribeUrls: process.env.COMPLIANCE_APPROVED_UNSUBSCRIBE_URLS,
  };
  return {
    companyName: typeof source.companyName === "string" ? source.companyName.trim() : "",
    postalAddress: typeof source.postalAddress === "string" ? source.postalAddress.trim() : "",
    approvedPostalAddresses: configuredList(source.approvedPostalAddresses, "Approved postal addresses"),
    approvedUnsubscribeUrls: configuredList(source.approvedUnsubscribeUrls, "Approved unsubscribe URLs"),
  };
}

function emailDocument(source, css = "") {
  const head = `<meta charset="UTF-8">${css ? `<style>${css}</style>` : ""}`;
  if (/<html\b/i.test(source)) {
    if (!css) return source;
    if (/<\/head\s*>/i.test(source)) return source.replace(/<\/head\s*>/i, close => `<style>${css}</style>${close}`);
    return source.replace(/<html\b[^>]*>/i, open => `${open}<head>${head}</head>`);
  }
  if (/<body\b/i.test(source)) return `<!doctype html><html><head>${head}</head>${source}</html>`;
  return `<!doctype html><html><head>${head}</head><body>${source}</body></html>`;
}

function appendToEmail(document, suffix) {
  if (!suffix) return document;
  if (/<\/body\s*>/i.test(document)) return document.replace(/<\/body\s*>/i, close => suffix + close);
  if (/<\/html\s*>/i.test(document)) return document.replace(/<\/html\s*>/i, close => suffix + close);
  return document + suffix;
}

function normalizedText(value) {
  return ` ${String(value).normalize("NFKC").toLowerCase().match(/[\p{L}\p{N}]+/gu)?.join(" ") || ""} `;
}

function visibleDocument(document) {
  const $ = require("cheerio").load(document);
  const hidesSubtree = style => /(?:display\s*:\s*none|opacity\s*:\s*0(?:\.0+)?(?:\s|;|!|$))/i.test(style || "");
  $("html,body").each((_, element) => {
    if ($(element).attr("hidden") !== undefined || hidesSubtree($(element).attr("style")))
      throw new HttpError(422, "Email template hides its message body. Make the email body visible before sending.");
  });
  $("head,script,style,template,noscript,iframe,object,svg,[hidden],[aria-hidden='true']").remove();
  $("*").each((_, element) => {
    if (hidesSubtree($(element).attr("style"))) $(element).remove();
  });
  const inherited = (element, property) => {
    for (let parent = element; parent && parent.type !== "root"; parent = parent.parent) {
      const value = String($(parent).css(property) || "").replace(/\s*!important/gi, "").trim();
      if (value && !/^(?:inherit|unset)$/i.test(value)) return value;
    }
    return "";
  };
  // A zero-font container can have visible children with their own font size (common in emails).
  // Check inherited text visibility rather than discarding the entire container and its valid footer.
  $("body").find("*").addBack().contents().each((_, node) => {
    if (node.type !== "text") return;
    const size = inherited(node.parent, "font-size");
    const visibility = inherited(node.parent, "visibility");
    if ((size && Number.parseFloat(size) === 0) || /^(?:hidden|collapse)$/i.test(visibility)) $(node).remove();
  });
  $("br").replaceWith(" ");
  $("p,div,address,td,li,tr,section,footer,h1,h2,h3").append(" ");
  return $;
}

function nativeUnsubscribeToken(token, config, campaign) {
  if (campaign?.provider !== "sendgrid" || !Number.isSafeInteger(campaign.unsubscribeGroupId) || campaign.unsubscribeGroupId < 1)
    return false;
  if (["<%asm_group_unsubscribe_raw_url%>", "<%asm_group_unsubscribe_url%>", "<%asm_preferences_raw_url%>"].includes(token)) return true;
  // A global account opt-out can affect other projects, so require explicit central approval.
  return ["<%asm_global_unsubscribe_raw_url%>", "<%asm_global_unsubscribe_url%>"].includes(token) && config.approvedUnsubscribeUrls.includes(token);
}

function trustedUnsubscribeLink(href, config, campaign, recipient) {
  if (typeof href !== "string") return false;
  if (["<%asm_group_unsubscribe_raw_url%>", "<%asm_global_unsubscribe_raw_url%>", "<%asm_preferences_raw_url%>"].includes(href))
    return nativeUnsubscribeToken(href, config, campaign);
  try {
    const url = new URL(href);
    if (url.username || url.password) return false;
    if (campaign && recipient) {
      const own = new URL(trackingUrl(campaign, recipient, "unsubscribe"));
      if (url.origin === own.origin && url.pathname === own.pathname) {
        const token = verify(url.searchParams.get("token"), "tracking");
        return token.action === "unsubscribe" && token.workspaceId === String(campaign.workspaceId) &&
          token.campaignId === String(campaign._id) && token.recipientId === String(recipient._id);
      }
    }
    // External endpoints are accepted only after an administrator verifies the opt-out flow and suppression sync.
    const mailtoAllowed = url.protocol === "mailto:" && Boolean(normalizeEmail(decodeURIComponent(url.pathname)));
    const protocolAllowed = url.protocol === "https:" || mailtoAllowed ||
      (process.env.NODE_ENV !== "production" && url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname));
    return protocolAllowed && config.approvedUnsubscribeUrls.includes(href);
  } catch { return false; }
}

function inspectCompliance(document, config, campaign, recipient) {
  // Full ASM tags become links at SendGrid. Mark only literal tags in the inspection copy;
  // escaped examples, comments and hidden tags must not count as a working visible link.
  const markers = [];
  let inspectionCopy = document;
  for (const token of ["<%asm_group_unsubscribe_url%>", "<%asm_global_unsubscribe_url%>"]) {
    if (nativeUnsubscribeToken(token, config, campaign)) {
      const marker = require("crypto").randomUUID();
      inspectionCopy = inspectionCopy.split(token).join(marker);
      markers.push(marker);
    }
  }
  const $ = visibleDocument(inspectionCopy);
  const text = normalizedText($("body").text());
  const approved = [config.postalAddress, ...config.approvedPostalAddresses].filter(usablePostalAddress);
  const hasAddress = approved.some(address => text.includes(normalizedText(address)));
  if (!hasAddress && !usablePostalAddress(config.postalAddress))
    throw new HttpError(503, "Sender postal address cannot be established for this template. Ask an administrator to configure workspace compliance or COMPANY_POSTAL_ADDRESS, or approve the template's existing address.");
  const hasUnsubscribe = markers.some(marker => $("body").text().includes(marker)) || $("a[href]").toArray().some(element => {
    const link = $(element);
    const label = link.text().trim() || link.find("img[alt]").attr("alt");
    return Boolean(label) && trustedUnsubscribeLink(link.attr("href"), config, campaign, recipient);
  });
  return { hasAddress, hasUnsubscribe };
}

function validateTemplateCompliance(html, css, config) {
  // Inlining occurs on an inspection copy only; the stored HTML and CSS are untouched.
  return inspectCompliance(juice(emailDocument(html, css), { removeStyleTags: false }), config);
}

function complianceFooter(document, config, campaign, recipient, unsubscribeUrl, preview = false) {
  const inspection = inspectCompliance(document, config, campaign, recipient);
  const hasAddress = inspection.hasAddress;
  const $ = preview ? require("cheerio").load(document) : null;
  const hasUnsubscribe = inspection.hasUnsubscribe || (preview && $("a").toArray().some(el => /unsubscribe/i.test($(el).text()) || $(el).attr("data-tb-unsubscribe") !== undefined));
  if (hasAddress && hasUnsubscribe) return "";
  const company = /{{|<%|\bplaceholder\b|your\s+company|^(?:company name|tbd|n\/?a)$/i.test(config.companyName) ? "" : config.companyName;
  const visible = "display:block!important;visibility:visible!important;opacity:1!important;font-size:12px!important";
  const style = `${visible};margin:16px 0 0;padding:8px 0;font-family:Arial,sans-serif;font-size:12px;line-height:1.5;color:#666;text-align:center`;
  const address = hasAddress ? "" : `<div style="${visible}">${company ? `${htmlEscape(company)} &middot; ` : ""}${htmlEscape(config.postalAddress)}</div>`;
  const link = hasUnsubscribe ? "" : `<div style="${visible}"><a href="${htmlEscape(unsubscribeUrl)}" clicktracking="off" style="${visible};color:#666;text-decoration:underline">Unsubscribe</a></div>`;
  return `<div data-trueblaster-compliance="footer" style="${style}">${address}${link}</div>`;
}

// A campaign destination overrides button links only in the outgoing copy.
function applyButtonDestination(body, campaign, recipient, unsubscribeUrl) {
  if (!campaign.redirectUrl || campaign.provider !== "sendgrid") return body;
  let destination;
  try { destination = new URL(campaign.redirectUrl); } catch {
    throw new HttpError(400, "Invalid redirect URL");
  }
  if (!["http:", "https:"].includes(destination.protocol) || destination.username || destination.password)
    throw new HttpError(400, "Redirect URL must use HTTP(S)");
  const $ = require("cheerio").load(body);
  const config = complianceConfig({}, campaign);
  let changed = false;
  $('a[data-tb-button="true"], a.email-button, a[role="button"], [data-tb-block="button"] a').each((_, element) => {
    const link = $(element);
    const href = link.attr("href") || "";
    if (link.attr("data-tb-unsubscribe") !== undefined || href === unsubscribeUrl ||
        /<%asm_[^%]*(?:unsubscribe|preferences)[^%]*%>/.test(href) ||
        trustedUnsubscribeLink(href, config, campaign, recipient)) return;
    link.attr("href", destination.href);
    changed = true;
  });
  return changed ? $.html() : body;
}

// Wrap only campaign buttons. Signed destinations cannot be replaced by a query parameter.
function firstPartyDocument(document, campaign, recipient, unsubscribeUrl) {
  const $ = require("cheerio").load(document);
  const config = complianceConfig({}, campaign);
  const origin = new URL(process.env.PUBLIC_API_URL).origin;
  $("img").each((_, element) => {
    const image = $(element);
    let ownPixel = image.attr("data-tb-tracking-pixel") !== undefined;
    try { const url = new URL(image.attr("src")); ownPixel ||= url.origin === origin && url.pathname === "/api/campaign/track-pixel"; } catch {}
    if (ownPixel) image.remove();
  });
  $('a[data-tb-button="true"], a.email-button, a[role="button"], [data-tb-block="button"] a').each((index, element) => {
    const link = $(element), href = link.attr("href") || "";
    if (link.attr("data-tb-unsubscribe") !== undefined || href === unsubscribeUrl || trustedUnsubscribeLink(href, config, campaign, recipient)) return;
    let destination;
    try { destination = new URL(href); } catch { return; }
    if (!["http:", "https:"].includes(destination.protocol) || destination.username || destination.password) return;
    link.attr("href", trackingUrl(campaign, recipient, "click", { destination: destination.href, linkId: String(index) }));
    link.attr("clicktracking", "off");
  });
  const pixel = `<img data-tb-tracking-pixel="true" src="${htmlEscape(trackingUrl(campaign, recipient, "pixel"))}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0;max-width:1px;max-height:1px" />`;
  return appendToEmail($.html(), pixel);
}

function render(campaign, recipient, test = false) {
  const sendgrid = campaign.provider === "sendgrid";
  const links = {
    pixel: test || sendgrid ? "" : trackingUrl(campaign, recipient, "pixel"),
    click: test || sendgrid ? campaign.redirectUrl || "#" : trackingUrl(campaign, recipient, "click"),
    unsubscribe: test ? "#" : trackingUrl(campaign, recipient, "unsubscribe"),
  };
  const custom = recipient.customFields instanceof Map ? Object.fromEntries(recipient.customFields) : recipient.customFields || {};
  const replacements = {
    ...Object.fromEntries(Object.entries(custom).filter(([key]) => /^[a-zA-Z]\w*$/.test(key)).map(([key, value]) => [key, htmlEscape(value)])),
    firstName: htmlEscape(recipient.firstName), lastName: htmlEscape(recipient.lastName),
    email: htmlEscape(recipient.previewEmail || recipient.email), companyName: htmlEscape(recipient.companyName),
    trackingPixelUrl: htmlEscape(links.pixel), clickUrl: htmlEscape(links.click), unsubscribeUrl: htmlEscape(links.unsubscribe),
  };
  let source = campaign.html;
  if (test && campaign.previewOnly) source = source.replace(/<%asm_[^%]+%>/g, token => /raw_url/.test(token) ? "#" : '<a href="#" data-tb-unsubscribe="true">Unsubscribe</a>');
  // SendGrid adds the only engagement pixel for new campaigns; retain legacy routes for old emails.
  if (sendgrid) source = source.replace(/<img\b[^>]*\{\{\s*trackingPixelUrl\s*\}\}[^>]*>/gi, "");
  let body = source.replace(/{{\s*(\w+)\s*}}/g, (whole, key) => replacements[key] === undefined ? whole : replacements[key]);
  body = applyButtonDestination(body, campaign, recipient, links.unsubscribe);
  // Preserve full documents and their embedded styles; fragments receive a single document wrapper.
  let document = juice(emailDocument(body, campaign.css || ""), { removeStyleTags: false });
  if (!test) {
    const config = complianceConfig({}, campaign);
    document = appendToEmail(document, complianceFooter(document, config, campaign, recipient, links.unsubscribe));
    if (!sendgrid && !/{{\s*trackingPixelUrl\s*}}/.test(source))
      document = appendToEmail(document, `<img src="${htmlEscape(links.pixel)}" width="1" height="1" alt="" />`);
  }
  if (test && campaign.previewOnly) {
    document = appendToEmail(document, complianceFooter(document, complianceConfig({}, campaign), campaign, recipient, "#", true));
    const $ = require("cheerio").load(document);
    // Preview copies must not request existing pixels or expose live opt-out actions.
    $("img").each((_, el) => {
      const img = $(el), src = img.attr("src") || "";
      if (img.attr("data-tb-tracking-pixel") !== undefined || /track-pixel|trackingPixelUrl|\/wf\/open/i.test(src) ||
          (Number(img.attr("width")) === 1 && Number(img.attr("height")) === 1)) img.remove();
    });
    $("a").each((_, el) => {
      const link = $(el), href = link.attr("href") || "";
      if (/unsubscribe|asm_preferences|track-click/i.test(href) || /unsubscribe/i.test(link.text()) || link.attr("data-tb-unsubscribe") !== undefined || trustedUnsubscribeLink(href, complianceConfig({}, campaign))) link.attr("href", "#");
    });
    document = $.html();
  }
  if (!test && campaign.trackingSource === "first_party") document = firstPartyDocument(document, campaign, recipient, links.unsubscribe);
  return document;
}

function buildPayload(campaign, recipient, test = false) {
  const senderEmail = resolveSender({ senderEmail: campaign.senderEmail });
  if (!test && (!campaign.sendgridProject || !recipient.sendAttemptId))
    throw new HttpError(503, "Campaign must have a persisted SendGrid project and send attempt");
  const custom_args = test ? { tb_project: process.env.SENDGRID_PROJECT_ID, tb_message_kind: "test" } : {
    tb_project: campaign.sendgridProject, tb_workspace_id: String(campaign.workspaceId),
    tb_campaign_id: String(campaign._id), tb_recipient_id: String(recipient._id), tb_attempt_id: recipient.sendAttemptId,
    tb_message_kind: "campaign",
  };
  const snapshot = typeof campaign.toObject === "function" ? campaign.toObject() : campaign;
  const payload = {
    personalizations: [{ to: [{ email: recipient.email }], custom_args }],
    from: { email: senderEmail, name: campaign.senderName || process.env.FROM_NAME || "TrueBlaster" },
    reply_to: { email: normalizeEmail(campaign.replyTo || process.env.REPLY_TO_EMAIL || senderEmail) },
    subject: campaign.subject,
    content: [{ type: "text/html", value: render({ ...snapshot, provider: "sendgrid" }, recipient, test) }],
    tracking_settings: { open_tracking: { enable: campaign.previewOnly ? false : test || campaign.trackingSource !== "first_party" }, click_tracking: { enable: campaign.previewOnly ? false : test || campaign.trackingSource !== "first_party", enable_text: campaign.previewOnly ? false : test || campaign.trackingSource !== "first_party" },
      subscription_tracking: { enable: false }, ganalytics: { enable: false } },
  };
  if (!test) {
    const url = trackingUrl(campaign, recipient, "unsubscribe");
    payload.headers = { "List-Unsubscribe": `<${url}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" };
    if (campaign.unsubscribeGroupId) payload.asm = { group_id: campaign.unsubscribeGroupId };
  }
  // Never bypass SendGrid suppression lists or change account-wide settings.
  return payload;
}

async function sendEmail(campaign, recipient, test = false, transport = axios) {
  checkMailConfig({ preview: test });
  require("../config/local-safety").assertSend(campaign, recipient, test);
  // Offline fake transports are used only by tests; real marketing requests require reachable-form public links.
  if (!test && transport === axios) require("../config/local-safety").assertPublicEmailOrigin();
  const payload = buildPayload(campaign, recipient, test);
  let result;
  try {
    result = await transport.post("https://api.sendgrid.com/v3/mail/send", payload, {
      headers: { Authorization: `Bearer ${process.env.SENDGRID_API_KEY}`, "Content-Type": "application/json" },
      timeout: 30000, maxRedirects: 0, validateStatus: () => true,
    });
  } catch {
    const error = new Error("SendGrid request interrupted; verify delivery before retrying");
    error.name = "SendGridUncertainError";
    throw error;
  }
  if (result.status !== 202) {
    const error = new Error(`SendGrid returned HTTP ${Number(result.status) || "unknown"}; review provider configuration or delivery status`);
    error.name = "SendGridSendError";
    // Only an explicit rejection is safe to classify as not sent. No automatic retries.
    error.definiteRejection = result.status >= 400 && result.status < 500;
    throw error;
  }
  return typeof result.headers?.["x-message-id"] === "string" ? result.headers["x-message-id"] : undefined;
}

// All campaign preview lookups are scoped to the authenticated workspace.
async function previewContext(req, input) {
  const Campaign = require("../models/campaign.model");
  const campaign = await Campaign.findOne({ workspaceId: req.auth.workspaceId, name: required(input.emailId, "Campaign", 150) }).lean();
  if (!campaign) throw new HttpError(404, "Campaign not found");
  let contact = { email: "", firstName: "", lastName: "", customFields: {} };
  if (input.contactId) {
    if (!require("mongoose").isValidObjectId(input.contactId)) throw new HttpError(400, "Invalid contact");
    contact = (await listedPreviewContacts(req.auth.workspaceId, { _id: new (require("mongoose").Types.ObjectId)(input.contactId) }, 1))[0];
    if (!contact) throw new HttpError(404, "Contact not found");
  }
  return { campaign: { ...campaign, compliance: complianceConfig(req.workspace, campaign), provider: "sendgrid", previewOnly: true }, contact };
}

async function getCampaignPreview(req, res) {
  const { campaign, contact } = await previewContext(req, req.query);
  res.set("Cache-Control", "no-store");
  res.json({ html: render(campaign, contact, true), subject: campaign.subject, senderEmail: campaign.senderEmail,
    senderName: campaign.senderName || "", replyTo: campaign.replyTo || "" });
}

// Search the union of all existing lists, without duplicates or orphaned contacts.
async function listedPreviewContacts(workspaceId, match, limit) {
  const Contact = require("../models/contact.model");
  const owner = new (require("mongoose").Types.ObjectId)(workspaceId);
  return Contact.aggregate([
    { $match: { workspaceId: owner, ...match } },
    { $sort: { email: 1 } },
    { $lookup: { from: "list_memberships", let: { contactId: "$_id" }, pipeline: [
      { $match: { workspaceId: owner, $expr: { $eq: ["$contactId", "$$contactId"] } } },
      { $lookup: { from: "contact_lists", localField: "listId", foreignField: "_id", as: "list" } },
      { $match: { "list.workspaceId": owner } },
      { $limit: 1 },
    ], as: "previewMembership" } },
    { $match: { "previewMembership.0": { $exists: true } } },
    { $limit: limit },
    { $project: { previewMembership: 0 } },
  ]);
}

async function getPreviewContacts(req, res) {
  const query = String(req.query.search || "").trim().slice(0, 150);
  const escaped = require("../middleware/request").escapeRegex(query);
  if (!query) return res.set("Cache-Control", "no-store").json([]);
  const contacts = await listedPreviewContacts(req.auth.workspaceId, query ? { email: { $regex: escaped, $options: "i" } } : {}, 25);
  res.set("Cache-Control", "no-store").json(contacts.map(({ _id, email, firstName, lastName }) => ({ _id, email, firstName, lastName })));
}

async function sendTestMail(req, res) {
  const senderEmail = resolveSender(req.workspace);
  const ids = req.body.testRecipientIds;
  if (!Array.isArray(ids) || !ids.length || ids.length > 20 || ids.some(id => typeof id !== "string" || !/^[a-f\d]{24}$/i.test(id)) || new Set(ids.map(id => id.toLowerCase())).size !== ids.length)
    throw new HttpError(400, "Select 1 to 20 saved test users. Add missing emails through Manage test list.");
  const TestRecipient = require("../models/testRecipient.model");
  const users = await TestRecipient.find({ workspaceId: req.auth.workspaceId, _id: { $in: ids } }).lean();
  if (users.length !== ids.length) throw new HttpError(400, "One or more recipients are not in your test list. Use Manage test list.");
  let campaign;
  if (req.body.emailId) campaign = (await previewContext(req, { emailId: req.body.emailId })).campaign;
  else campaign = { senderEmail, senderName: process.env.FROM_NAME, provider: "sendgrid", previewOnly: true,
    subject: required(req.body.subject, "Subject", 998), html: required(req.body.body, "Body", 1000000), css: String(req.body.style || ""), compliance: complianceConfig(req.workspace) };
  const Suppression = require("../models/suppression.model");
  const suppressed = new Set((await Suppression.find({ workspaceId: req.auth.workspaceId, email: { $in: users.map(user => user.email) } }).select("email").lean()).map(row => row.email));
  // Validate configuration/rendering for the complete batch before making any network request.
  checkMailConfig({ preview: true });
  for (const user of users) if (!suppressed.has(user.email)) buildPayload(campaign, user, true);
  const results = [];
  for (const id of ids) {
    const user = users.find(user => String(user._id).toLowerCase() === id.toLowerCase());
    const result = { id: String(user._id), email: user.email };
    if (suppressed.has(user.email)) { results.push({ ...result, status: "suppressed", message: "Recipient is suppressed in this workspace" }); continue; }
    try {
      await sendEmail(campaign, user, true);
      results.push({ ...result, status: "accepted", message: "Accepted for sending" });
    } catch (error) {
      results.push({ ...result, status: error.definiteRejection ? "failed" : "unknown",
        message: error.definiteRejection ? "Provider rejected this test email" : "Sending could not be confirmed. Check delivery before retrying." });
    }
  }
  res.json({ success: results.every(result => result.status === "accepted"), results });
}

module.exports = { getCampaignPreview: asyncHandler(getCampaignPreview), getPreviewContacts: asyncHandler(getPreviewContacts), complianceConfig, validateTemplateCompliance, inspectCompliance, checkMailConfig, checkCampaignConfig, resolveSender, htmlEscape, sendEmail, buildPayload, render, trackingUrl, sendTestMail: asyncHandler(sendTestMail) };
