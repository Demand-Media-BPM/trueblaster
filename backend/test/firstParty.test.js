const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const mongoose = require("mongoose");
const axios = require("axios");
const cheerio = require("cheerio");
const { testDatabase } = require("./helpers/database");
const keys = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
Object.assign(process.env, {
  NODE_ENV: "test", AUTH_SECRET: "a".repeat(64), TRACKING_SECRET: "t".repeat(64),
  ENABLE_CAMPAIGN_WORKER: "false", SENDGRID_TEST_MODE: "false", IPINFO_TOKEN: "fake-offline-ipinfo",
  SENDGRID_API_KEY: "fake-offline-sendgrid", SENDGRID_PROJECT_ID: "first-party-test",
  SENDGRID_WEBHOOK_PUBLIC_KEY: keys.publicKey.export({ type: "spki", format: "der" }).toString("base64"),
  SENDGRID_WEBHOOK_PREVIOUS_PUBLIC_KEY: "", FROM_EMAIL: "sender@example.com", FROM_NAME: "Fixture Sender",
  SENDGRID_ALLOWED_SENDERS: "sender@example.com", REPLY_TO_EMAIL: "sender@example.com",
  COMPANY_POSTAL_ADDRESS: "123 Fixture Road, Sample City, 12345", COMPLIANCE_APPROVED_POSTAL_ADDRESSES: "[]",
  COMPLIANCE_APPROVED_UNSUBSCRIBE_URLS: "[]", SENDGRID_UNSUBSCRIBE_GROUP_ID: "", TRACKING_METADATA_RETENTION_DAYS: "30",
});
const app = require("../server");
const { connectDatabase } = require("../src/config/database");
const { sign, verify } = require("../src/middleware/auth");
const mail = require("../src/controller/mail.controller");
const tracking = require("../src/controller/tracking.controller");
const Campaign = require("../src/models/campaign.model");
const Recipient = require("../src/models/campaignRecipient.model");
const Event = require("../src/models/campaignEvent.model");
const User = require("../src/models/user.model");
const Contact = require("../src/models/contact.model");
const List = require("../src/models/contactList.model");
const Membership = require("../src/models/listMembership.model");
const Template = require("../src/models/template.model");
const Suppression = require("../src/models/suppression.model");
const browser = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36";
const html = '\n<!doctype html><html><head><style>.cta{color:purple}@media(max-width:600px){p{font-size:14px}}</style></head><body><h1>Hello {{firstName}}</h1><a class="cta" data-tb-button="true" href="https://example.com/template?x=1&amp;y=2#section">Go</a><a href="https://example.com/article">Article</a><a data-tb-unsubscribe="true" href="{{unsubscribeUrl}}">Unsubscribe</a><img src="{{trackingPixelUrl}}"></body></html>\n';
let server, base, replica, owner, other, user;
const originalGet = axios.get, originalPost = axios.post;
const geoResponse = { data: { city: "Fixture city", region: "Fixture region", country: "IN", org: "AS123 Fixture network" } };

before(async () => {
  axios.get = async () => geoResponse;
  axios.post = async () => { throw new Error("Live sending is forbidden in this test"); };
  replica = await testDatabase("firstparty_tests");
  process.env.MONGO_URI = replica.getUri("firstparty_tests");
  await connectDatabase();
  server = app.listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  base = "http://127.0.0.1:" + server.address().port;
  process.env.PUBLIC_API_URL = base;
  owner = await signup("firstparty-owner@example.com");
  other = await signup("firstparty-other@example.com");
  user = await User.findOne({ workspaceId: owner.workspace.id });
});
after(async () => {
  axios.get = originalGet; axios.post = originalPost;
  require("../src/controller/campaign.controller").closeAnalyticsStreams();
  if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  await mongoose.disconnect(); if (replica) await replica.stop();
});
async function signup(email) {
  const response = await fetch(base + "/signup", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ firstName: "Fixture", lastName: "Owner", email, password: "fixture-password" }) });
  assert.equal(response.status, 201); return response.json();
}
async function fixture(extra = {}) {
  const campaign = await Campaign.create({ workspaceId: owner.workspace.id, createdBy: user._id,
    name: "Custom " + crypto.randomUUID(), subject: "Fixture subject", html, css: ".cta{font-weight:bold}",
    listId: new mongoose.Types.ObjectId(), listName: "Fixture list", senderEmail: "sender@example.com",
    provider: "sendgrid", trackingSource: "first_party", sendgridProject: process.env.SENDGRID_PROJECT_ID,
    scheduleTime: new Date(), totalRecipients: 1, ...extra });
  const recipient = await Recipient.create({ workspaceId: owner.workspace.id, campaignId: campaign._id, contactId: new mongoose.Types.ObjectId(),
    email: crypto.randomUUID() + "@example.com", firstName: "Ada", status: "accepted", sendAt: new Date(), messageId: "fake-provider-id", sendAttemptId: crypto.randomUUID() });
  return { campaign, recipient };
}
function links(f) {
  const document = mail.render(f.campaign, f.recipient);
  const $ = cheerio.load(document);
  return { document, $,
    pixel: $("img[data-tb-tracking-pixel]").attr("src"),
    click: $("a[data-tb-button]").attr("href"),
    unsubscribe: $("a[data-tb-unsubscribe]").attr("href"),
  };
}
async function hit(url, agent = browser, options = {}) {
  return fetch(url, { redirect: "manual", ...options, headers: { "User-Agent": agent, "X-Forwarded-For": "8.8.8.8", ...options.headers } });
}
async function report(f, view = "all", token = owner.token, kind = "analytics") {
  const response = await fetch(base + "/api/campaign/campaign-" + kind + "?emailId=" + encodeURIComponent(f.campaign.name) + "&view=" + view,
    { headers: { Authorization: "Bearer " + token } });
  return { response, data: await response.json() };
}
function replaceToken(url, mutate) {
  const target = new URL(url), data = verify(target.searchParams.get("token"), "tracking");
  target.searchParams.set("token", sign(mutate(data), "tracking"));
  return target.href;
}
test("new campaign creation snapshots first-party tracking without rewriting stored source", async () => {
  const list = await List.create({ workspaceId: owner.workspace.id, name: "Creation " + crypto.randomUUID() });
  const contact = await Contact.create({ workspaceId: owner.workspace.id, email: "creation@example.com" });
  await Membership.create({ workspaceId: owner.workspace.id, listId: list._id, contactId: contact._id });
  const template = await Template.create({ workspaceId: owner.workspace.id, name: crypto.randomUUID(), html, css: ".cta{color:purple}" });
  const response = await fetch(base + "/api/campaign/send-campaign", { method: "POST", headers: { Authorization: "Bearer " + owner.token, "Content-Type": "application/json" }, body: JSON.stringify({ emailId: "Created " + crypto.randomUUID(), subject: "New", body: html, style: template.css, listName: list.name }) });
  assert.equal(response.status, 200);
  const campaign = await Campaign.findById((await response.json()).campaignId);
  assert.equal(campaign.trackingSource, "first_party"); assert.equal(campaign.html, html); assert.equal(campaign.css, template.css);
  assert.equal((await Template.findById(template._id)).html, html);
});
test("outgoing copy contains exactly one pixel, signed button override and unchanged ordinary/unsubscribe links", async () => {
  const f = await fixture({ redirectUrl: "https://example.com/override?q=1&b=2#landing" });
  const before = JSON.stringify(f.campaign.toObject());
  const payload = mail.buildPayload(f.campaign, f.recipient);
  const $ = cheerio.load(payload.content[0].value);
  assert.equal($("img[data-tb-tracking-pixel]").length, 1);
  assert.equal($("img[data-tb-tracking-pixel]").attr("width"), "1");
  const click = new URL($("a[data-tb-button]").attr("href"));
  const data = verify(click.searchParams.get("token"), "tracking");
  assert.equal(data.destination, f.campaign.redirectUrl); assert.equal(data.sendAttemptId, f.recipient.sendAttemptId);
  assert.equal($("a").filter((_, link) => $(link).text() === "Article").attr("href"), "https://example.com/article");
  assert($("a[data-tb-unsubscribe]").attr("href").includes("/track-unsubscribe?token="));
  assert.equal(payload.tracking_settings.open_tracking.enable, false);
  assert.equal(payload.tracking_settings.click_tracking.enable, false);
  assert.equal(payload.tracking_settings.click_tracking.enable_text, false);
  assert.equal($("html").length, 1); assert.equal($("body").length, 1); assert(payload.content[0].value.includes("@media"));
  assert($("a.cta").attr("style").includes("purple"));
  assert.equal(JSON.stringify(f.campaign.toObject()), before);
  assert.equal((await Campaign.findById(f.campaign._id)).html, html);
  assert.equal(cheerio.load(mail.render(f.campaign, f.recipient, true))("img[data-tb-tracking-pixel]").length, 0);
  const legacy = mail.buildPayload({ ...f.campaign.toObject(), trackingSource: undefined }, f.recipient);
  assert.equal(legacy.tracking_settings.open_tracking.enable, true);
});
test("every GET counts, including same-second repeats; HEAD does not count and unique counts use recipients", async () => {
  const f = await fixture(), urls = links(f);
  for (let i = 0; i < 3; i++) { const response = await hit(urls.pixel); assert.equal(response.status, 200); assert.equal(response.headers.get("content-type"), "image/gif"); assert(response.headers.get("cache-control").includes("no-store")); assert((await response.arrayBuffer()).byteLength > 20); }
  await hit(urls.pixel, browser, { method: "HEAD" }); await hit(urls.click, browser, { method: "HEAD" });
  for (let i = 0; i < 2; i++) { const response = await hit(urls.click); assert.equal(response.status, 302); assert.equal(response.headers.get("location"), "https://example.com/template?x=1&y=2#section"); }
  const second = await Recipient.create({ workspaceId: owner.workspace.id, campaignId: f.campaign._id, contactId: new mongoose.Types.ObjectId(), email: "second@example.com", status: "accepted", sendAttemptId: crypto.randomUUID() });
  await hit(mail.trackingUrl(f.campaign, second, "pixel"));
  const { data } = await report(f);
  assert.equal(data.totalOpens, 4); assert.equal(data.uniqueOpens, 2); assert.equal(data.totalClicks, 2); assert.equal(data.uniqueClicks, 1);
  assert.equal(await Event.countDocuments({ campaignId: f.campaign._id, provider: "trueblaster" }), 6);
  const details = (await report(f, "all", owner.token, "details")).data;
  assert.equal(details.find(row => row.recipient === f.recipient.email).totalOpen, 3);
});
test("tampered, cross-workspace, cross-attempt and wrong-action tokens cannot record events", async () => {
  const f = await fixture(), urls = links(f);
  const changed = new URL(urls.pixel); changed.searchParams.set("token", changed.searchParams.get("token") + "broken");
  const cases = [changed.href,
    replaceToken(urls.pixel, data => ({ ...data, action: "click" })),
    replaceToken(urls.pixel, data => ({ ...data, workspaceId: other.workspace.id })),
    replaceToken(urls.pixel, data => ({ ...data, sendAttemptId: crypto.randomUUID() })),
    replaceToken(urls.click, data => ({ ...data, destination: "javascript:alert(1)" })),
    replaceToken(urls.click, data => ({ ...data, destination: "https://user:password@example.com" })),
  ];
  for (const url of cases) assert((await hit(url)).status >= 400);
  assert.equal(await Event.countDocuments({ campaignId: f.campaign._id }), 0);
  const safe = new URL(urls.click); safe.searchParams.set("url", "https://unrelated.example");
  assert.equal((await hit(safe.href)).headers.get("location"), "https://example.com/template?x=1&y=2#section");
});
test("raw and filtered views retain scanners/proxies separately and CSV respects the selected view", async () => {
  const f = await fixture(), urls = links(f);
  for (const agent of [browser, "Proofpoint scanner", "GoogleImageProxy", ""]) await hit(urls.pixel, agent);
  for (const agent of [browser, "HeadlessChrome/131.0"]) await hit(urls.click, agent);
  const raw = (await report(f)).data, filtered = (await report(f, "filtered")).data;
  assert.equal(raw.totalOpens, 4); assert.equal(raw.totalClicks, 2); assert.equal(raw.reportView, "all");
  assert.equal(filtered.totalOpens, 1); assert.equal(filtered.totalClicks, 1); assert.equal(filtered.engagementAudit.excludedOpens, 3);
  await Recipient.create({workspaceId:f.campaign.workspaceId,campaignId:f.campaign._id,contactId:new mongoose.Types.ObjectId(),email:"unopened-export@example.com",status:"pending"});
  const csv = await fetch(base + "/api/campaign/campaign-csv?emailId=" + encodeURIComponent(f.campaign.name) + "&view=filtered", { headers: { Authorization: "Bearer " + owner.token } });
  assert.equal(csv.status, 200);
  const text=await csv.text(), xlsx=require("xlsx");
  const book=xlsx.read(text,{type:"string",raw:true});
  const grid=xlsx.utils.sheet_to_json(book.Sheets[book.SheetNames[0]],{header:1,raw:true});
  const headers=["Campaign","Email","Delivery status","Bounced","Unsubscribed","Sent at","Last activity","Open count","Click count","Last opened","Last clicked","IP","City","Region","Country","Device","Browser","OS","Processed at","Clicked URL"];
  assert.deepEqual(grid[0],headers);
  const records=grid.slice(1).map(row=>Object.fromEntries(headers.map((key,index)=>[key,row[index]])));
  const exported=records.find(row=>row.Email===f.recipient.email);
  assert.equal(Number(exported["Open count"]),1);assert.equal(Number(exported["Click count"]),1);
  assert.equal(exported.Campaign,f.campaign.name);assert(exported['Clicked URL'].startsWith('https://'));
  assert(exported['Last opened'].endsWith('Z'));assert(exported['Last activity'].endsWith('Z'));
  const zero=records.find(row=>row.Email==='unopened-export@example.com');
  assert.equal(Number(zero['Open count']),0);assert.equal(Number(zero['Click count']),0);
  assert.equal(zero['Delivery status'],'Pending');assert.equal(zero.Unsubscribed,'No');
  assert.equal(zero.IP,'NA');assert.equal(zero['Sent at'],'NA');assert.equal(zero['Processed at'],'NA');
  assert.equal(await Event.countDocuments({ campaignId: f.campaign._id, type: "open" }), 4);
});
test("pixel and redirect requests do not wait for a blocked IPinfo lookup; enrichment resumes from MongoDB", async () => {
  await tracking.enrichFirstPartyEvents(100);
  const f = await fixture(), urls = links(f); let calls = 0, release;
  const waiting = new Promise(resolve => { release = resolve; });
  axios.get = async () => { calls++; return waiting; };
  try {
    assert.equal((await hit(urls.pixel, browser, { headers: { "X-Forwarded-For": "8.8.4.4" } })).status, 200); assert.equal(calls, 0);
    const job = tracking.enrichFirstPartyEvents(1);
    for (let i = 0; i < 100 && !calls; i++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(calls, 1);
    const fast = await Promise.race([hit(urls.click), new Promise((_, reject) => setTimeout(() => reject(Error("Redirect waited for enrichment")), 1500))]);
    assert.equal(fast.status, 302);
    release(geoResponse); await job;
    const event = await Event.findOne({ campaignId: f.campaign._id, type: "open" });
    assert.equal(event.enrichmentStatus, "complete"); assert.equal(event.city, "Fixture city");
    assert.equal(event.ip, "8.8.4.4"); assert.equal(event.browser, "Chrome"); assert.equal(event.os, "Windows");
  } finally { release(geoResponse); axios.get = async () => geoResponse; }
});
test("SendGrid delivery remains authoritative while its engagement cannot double-count custom requests", async () => {
  const f = await fixture(), urls = links(f); await hit(urls.pixel); await hit(urls.click);
  const events = ["processed", "delivered", "open", "click"].map(event => ({ event, email: f.recipient.email, timestamp: Math.floor(Date.now() / 1000), sg_event_id: crypto.randomUUID(), sg_message_id: "provider-id", useragent: browser, url: "https://example.com/template?x=1&y=2#section",
    tb_project: f.campaign.sendgridProject, tb_message_kind: "campaign", tb_workspace_id: String(f.campaign.workspaceId), tb_campaign_id: String(f.campaign._id), tb_recipient_id: String(f.recipient._id), tb_attempt_id: f.recipient.sendAttemptId }));
  const body = JSON.stringify(events), timestamp = String(Math.floor(Date.now() / 1000));
  const headers = { "Content-Type": "application/json", "X-Twilio-Email-Event-Webhook-Timestamp": timestamp, "X-Twilio-Email-Event-Webhook-Signature": crypto.sign("sha256", Buffer.from(timestamp + body), keys.privateKey).toString("base64") };
  for (let i = 0; i < 2; i++) assert.equal((await fetch(base + "/api/webhooks/sendgrid", { method: "POST", headers, body })).status, 200);
  const data = (await report(f)).data;
  assert.equal(data.deliveredCount, 1); assert.equal(data.totalOpens, 1); assert.equal(data.totalClicks, 1);
  assert.equal(await Event.countDocuments({ campaignId: f.campaign._id, provider: "sendgrid", type: { $in: ["open", "click"] } }), 2);
});
test("public tracking works with opaque and webmail origins; unsubscribe still confirms and suppresses", async () => {
  const f = await fixture(), urls = links(f);
  const image = await hit(urls.pixel, browser, { headers: { Origin: "null" } });
  assert.equal(image.status, 200); assert.equal(image.headers.get("access-control-allow-origin"), null);
  assert.equal((await hit(urls.click, browser, { headers: { Origin: "https://mail.google.com" } })).status, 302);
  assert.equal((await hit(urls.unsubscribe)).status, 200);
  assert.equal(await Suppression.countDocuments({ workspaceId: owner.workspace.id, email: f.recipient.email }), 0);
  const confirm = await fetch(urls.unsubscribe, { method: "POST", headers: { Origin: "null", "Content-Type": "application/x-www-form-urlencoded" }, body: "confirm=unsubscribe" });
  assert.equal(confirm.status, 200);
  assert.equal(await Suppression.countDocuments({ workspaceId: owner.workspace.id, email: f.recipient.email, reason: "unsubscribed" }), 1);
});

async function stream(f, token = owner.token) {
  const controller = new AbortController();
  const response = await fetch(base + "/api/campaign/campaign-analytics?emailId=" + encodeURIComponent(f.campaign.name) + "&view=all", { headers: { Authorization: "Bearer " + token, Accept: "text/event-stream" }, signal: controller.signal });
  const reader = response.body.getReader(), decoder = new TextDecoder(); let buffer = "";
  async function next() {
    const work = async () => {
      while (true) {
        const boundary = buffer.indexOf("\n\n");
        if (boundary >= 0) {
          const frame = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
          if (frame.startsWith(":")) continue;
          const event = frame.match(/^event: (.*)$/m)?.[1], data = frame.match(/^data: (.*)$/m)?.[1];
          if (event) return { event, data: JSON.parse(data || "{}") };
        }
        const part = await reader.read(); if (part.done) return { event: "closed" };
        buffer += decoder.decode(part.value, { stream: true });
      }
    };
    let timer;
    try { return await Promise.race([work(), new Promise((_, reject) => { timer = setTimeout(() => reject(Error("SSE timeout")), 8000); })]); }
    finally { clearTimeout(timer); }
  }
  return { response, next, close: async () => { controller.abort(); await reader.cancel().catch(() => {}); } };
}
test("authorized SSE reconciles MongoDB changes and sends a fresh snapshot after reconnect", async () => {
  const f = await fixture(); const live = await stream(f);
  try {
    assert.equal(live.response.status, 200); assert.equal(live.response.headers.get("x-accel-buffering"), "no");
    assert.equal((await live.next()).data.summary.totalOpens, 0);
    // Simulates another backend process writing an event; no in-memory emitter is used.
    await Event.create({ workspaceId: owner.workspace.id, campaignId: f.campaign._id, recipientId: f.recipient._id,
      type: "open", provider: "trueblaster", trackingSource: "first_party", engagementStatus: "estimated", occurredAt: new Date() });
    const changed = await live.next(); assert.equal(changed.data.summary.totalOpens, 1); assert.equal(changed.data.details[0].totalOpen, 1);
  } finally { await live.close(); }
  await hit(links(f).pixel);
  const reconnected = await stream(f);
  try { assert.equal((await reconnected.next()).data.summary.totalOpens, 2); } finally { await reconnected.close(); }
  const denied = await report(f, "all", other.token); assert.equal(denied.response.status, 404);
  const noAuth = await fetch(base + "/api/campaign/campaign-analytics?emailId=" + encodeURIComponent(f.campaign.name) + "&token=" + owner.token, { headers: { Accept: "text/event-stream" } });
  assert.equal(noAuth.status, 401);
});
test("an open SSE connection is closed when its session expires", async () => {
  const f = await fixture();
  const short = sign({ userId: String(user._id), workspaceId: String(user.workspaceId), version: user.tokenVersion }, "auth", 3);
  const live = await stream(f, short);
  try {
    assert.equal((await live.next()).event, "analytics");
    assert.equal((await live.next()).event, "auth-expired");
  } finally { await live.close(); }
});

test("project isolation and filtered click bursts preserve every recorded event", async () => {
  const f=await fixture({html:['one','two','three'].map(name=>'<a data-tb-button="true" href="https://example.com/'+name+'">'+name+'</a>').join('')});
  const $=cheerio.load(mail.render(f.campaign,f.recipient));
  const targets=$('a[data-tb-button]').map((_,link)=>$(link).attr('href')).get();
  const project=process.env.SENDGRID_PROJECT_ID;
  try{process.env.SENDGRID_PROJECT_ID='different-project';assert.equal((await hit(targets[0])).status,404);}
  finally{process.env.SENDGRID_PROJECT_ID=project;}
  await Promise.all(targets.map(url=>hit(url)));
  assert.equal((await report(f)).data.totalClicks,3);
  assert.equal((await report(f,'filtered')).data.totalClicks,0);
  assert.equal(await Event.countDocuments({campaignId:f.campaign._id,engagementReason:'rapid_multi_link_activity'}),3);
});

test("abandoned enrichment leases resume and retention cannot be undone by enrichment", async () => {
  await tracking.enrichFirstPartyEvents(100);
  const f=await fixture();await hit(links(f).pixel);
  const event=await Event.findOne({campaignId:f.campaign._id});
  await Event.updateOne({_id:event._id},{$set:{enrichmentStatus:'processing',enrichmentLeaseUntil:new Date(Date.now()-1000)}});
  await tracking.enrichFirstPartyEvents(100);
  assert.equal((await Event.findById(event._id)).enrichmentStatus,'complete');
  await Event.updateOne({_id:event._id},{$set:{enrichmentStatus:'pending',metadataAnonymizedAt:new Date(),ip:'',city:'',country:'',userAgent:'',device:'',browser:'',os:'',geoStatus:'anonymized'}});
  await tracking.enrichFirstPartyEvents(100);
  const retained=await Event.findById(event._id);assert.equal(retained.ip,'');assert.equal(retained.city,'');assert.equal(retained.geoStatus,'anonymized');
  assert.equal((await report(f)).data.totalOpens,1);
});

test("an unconfigured enrichment worker cannot claim another project's jobs", async () => {
  await tracking.enrichFirstPartyEvents(100);
  const f=await fixture();await hit(links(f).pixel);
  const project=process.env.SENDGRID_PROJECT_ID;
  try { delete process.env.SENDGRID_PROJECT_ID; assert.equal(await tracking.enrichFirstPartyEvents(),0); }
  finally { process.env.SENDGRID_PROJECT_ID=project; }
  assert.equal((await Event.findOne({campaignId:f.campaign._id})).enrichmentStatus,'pending');
});

test("contact metadata uses clicks only, stays view-specific and never borrows from later opens", async () => {
  const f=await fixture(), urls=links(f);
  await hit(urls.pixel);
  await Event.updateOne({campaignId:f.campaign._id,type:'open'},{$set:{ip:'1.1.1.1',city:'Open City',region:'Open Region',country:'US',device:'tablet',browser:'Open Browser',os:'Open OS'}});
  let row=(await report(f,'all',owner.token,'details')).data[0];
  for(const field of ['ip','city','region','country','device','browser','os','organization','asn','userAgent'])assert.equal(row[field],'NA');
  assert.equal(row.totalOpen,1);assert.notEqual(row.lastOpen,'NA');

  await hit(urls.click);
  const firstClick=await Event.findOne({campaignId:f.campaign._id,type:'click'});
  await Event.updateOne({_id:firstClick._id},{$set:{city:'Click City',region:'Click Region',country:'IN',organization:'Fixture network',asn:'AS123',browser:'Click Browser',os:'Click OS'}});
  await hit(urls.pixel);
  await Event.updateOne({campaignId:f.campaign._id,type:'open',ip:{$ne:'1.1.1.1'}},{$set:{occurredAt:new Date(Date.now()+3000),ip:'9.9.9.9',city:'Later Open City',device:'mobile',browser:'Later Open Browser'}});
  row=(await report(f,'all',owner.token,'details')).data[0];
  assert.equal(row.ip,'8.8.8.8');assert.equal(row.city,'Click City');assert.equal(row.device,'desktop');assert.equal(row.browser,'Click Browser');assert.equal(row.os,'Click OS');
  assert.equal(row.totalOpen,2);assert.equal(row.totalClick,1);
  assert(new Date(row.lastEngagementAt)>new Date(row.lastClick));

  await hit(urls.click,'HeadlessChrome/131.0',{headers:{'X-Forwarded-For':'8.8.4.4'}});
  const automated=await Event.findOne({campaignId:f.campaign._id,type:'click',engagementStatus:'automated'});
  await Event.updateOne({_id:automated._id},{$set:{occurredAt:new Date(Date.now()+6000),city:'Scanner City'}});
  const all=(await report(f,'all',owner.token,'details')).data[0];
  const filtered=(await report(f,'filtered',owner.token,'details')).data[0];
  assert.equal(all.ip,'8.8.4.4');assert.equal(all.city,'Scanner City');assert.equal(all.totalClick,2);
  assert.equal(filtered.ip,'8.8.8.8');assert.equal(filtered.city,'Click City');assert.equal(filtered.totalClick,1);

  await hit(urls.click);
  const newest=await Event.findOne({campaignId:f.campaign._id,type:'click',engagementStatus:'estimated'}).sort({_id:-1});
  await Event.updateOne({_id:newest._id},{$set:{occurredAt:new Date(Date.now()+9000),ip:'',city:'',region:'',country:'',device:'',browser:'',os:''}});
  const missing=(await report(f,'filtered',owner.token,'details')).data[0];
  for(const field of ['ip','city','region','country','device','browser','os'])assert.equal(missing[field],'NA');
});
