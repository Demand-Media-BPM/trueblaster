const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");
const { testDatabase } = require("./helpers/database");
const xlsx = require("xlsx");
process.env.NODE_ENV = "test";
process.env.SENDGRID_TEST_MODE = "true";
process.env.SENDGRID_TEST_RUN_ID = "automated-tests";
process.env.SENDGRID_TEST_MAX_RECIPIENTS = "10";
process.env.SENDGRID_TEST_RECIPIENT_ALLOWLIST = "sender@example.com,test@example.com,alice@example.com,bob@example.com,CHARLIE@example.com,charlie@example.com,invalid@example.com,SAME@example.com,same@example.com,blocked@example.com";
process.env.IPINFO_TOKEN = "";

process.env.SENDGRID_ALLOWED_SENDERS = "sender@example.com";
process.env.REPLY_TO_EMAIL = "sender@example.com";
process.env.SENDGRID_UNSUBSCRIBE_GROUP_ID = "";
process.env.AUTH_SECRET = "a".repeat(64);
process.env.TRACKING_SECRET = "t".repeat(64);
process.env.PUBLIC_API_URL = "http://localhost:5000";
process.env.SENDGRID_API_KEY = "test-only";
process.env.SENDGRID_PROJECT_ID = "trueblaster-test";
process.env.SENDGRID_WEBHOOK_PUBLIC_KEY = require("crypto").generateKeyPairSync("ec", { namedCurve: "prime256v1" }).publicKey.export({ format: "der", type: "spki" }).toString("base64");
process.env.COMPLIANCE_APPROVED_POSTAL_ADDRESSES = "[]";
process.env.COMPLIANCE_APPROVED_UNSUBSCRIBE_URLS = "[]";
process.env.COMPANY_NAME = "Test Company";
process.env.COMPANY_POSTAL_ADDRESS = "123 Fixture Road, Sample City, 12345";
process.env.AWS_ACCESS_KEY_ID = "test-only";
process.env.AWS_SECRET_ACCESS_KEY = "test-only";
process.env.FROM_EMAIL = "sender@example.com";
process.env.IPINFO_TOKEN = "";
process.env.CAMPAIGN_BATCH_DELAY_MS = "1";
const models = {
  Workspace: require("../src/models/workspace.model"),
  User: require("../src/models/user.model"),
  Contact: require("../src/models/contact.model"),
  ContactList: require("../src/models/contactList.model"),
  ListMembership: require("../src/models/listMembership.model"),
  Template: require("../src/models/template.model"),
  Campaign: require("../src/models/campaign.model"),
  CampaignRecipient: require("../src/models/campaignRecipient.model"),
  CampaignEvent: require("../src/models/campaignEvent.model"),
  Suppression: require("../src/models/suppression.model"),
};
const { createWorkspace } = require("../src/controller/auth.controller");
const { connectDatabase } = require("../src/config/database");
const { sign, verify, hashPassword, verifyPassword } = require("../src/middleware/auth");
const { trackingUrl, render } = require("../src/controller/mail.controller");
const { processCampaign } = require("../src/controller/delivery.controller");
const { applyNotification, signingString } = require("../src/controller/webhook.controller");
const app = require("../server");
let replica, server, base;
before(async () => {
  replica = await testDatabase("workspace_tests");
  process.env.MONGO_URI = replica.getUri("workspace_tests");
  await connectDatabase();
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  await mongoose.disconnect();
  if (replica) await replica.stop();
});
async function request(url, { token, method = "GET", body, form } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers["Content-Type"] = "application/json";
  const res = await fetch(base + url, {
    method,
    headers,
    body: form || (body && JSON.stringify(body)),
    redirect: "manual",
  });
  const type = res.headers.get("content-type") || "";
  return {
    status: res.status,
    body: type.includes("application/json") ? await res.json() : await res.text(),
    headers: res.headers,
  };
}
function sheet(rows, name = "Customers") {
  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wb, xlsx.utils.json_to_sheet(rows), "Contacts");
  const form = new FormData();
  form.set("listName", name);
  form.set(
    "file",
    new Blob([xlsx.write(wb, { type: "buffer", bookType: "xlsx" })]),
    "contacts.xlsx"
  );
  return form;
}
test("signed sessions reject tampering and passwords are hashed", async () => {
  const hash = await hashPassword("test-password");
  assert.notEqual(hash, "test-password");
  assert(await verifyPassword("test-password", hash));
  assert(!(await verifyPassword("incorrect", hash)));
  const token = sign({ userId: "alice" }, "auth", 60);
  assert.equal(verify(token, "auth").userId, "alice");
  assert.throws(() => verify(token + "x", "auth"));
  assert.throws(() => verify(token, "tracking"));
  assert.throws(() => verify(sign({}, "auth", -1), "auth"));
  const html = render(
    { html: "{{firstName}} {{custom}}", css: "" },
    { email: "test@example.com", firstName: "<script>", customFields: { custom: "<img>" } },
    true
  );
  assert(html.includes("&lt;script&gt;") && html.includes("&lt;img&gt;"));
  assert(!html.includes("<script>"));
  assert.equal(
    signingString({
      Type: "Notification",
      Message: "hello",
      MessageId: "id",
      Timestamp: "now",
      TopicArn: "topic",
    }),
    "Message\nhello\nMessageId\nid\nTimestamp\nnow\nTopicArn\ntopic\nType\nNotification\n"
  );
});
test("workspace isolation across contacts, templates, suppressions, campaigns, tracking, exports, and worker", async (t) => {
  const alice = await createWorkspace({
    name: "Alice",
    slug: "alice",
    firstName: "Alice",
    lastName: "Example",
    email: "alice@example.com",
    password: "alice-password",
  });
  const bob = await createWorkspace({
    name: "Bob",
    slug: "bob",
    firstName: "Bob",
    lastName: "Example",
    email: "bob@example.com",
    password: "bob-password",
  });
  const a = (
    await request("/login", {
      method: "POST",
      body: { email: "alice@example.com", password: "alice-password" },
    })
  ).body.token;
  const b = (
    await request("/login", {
      method: "POST",
      body: { email: "bob@example.com", password: "bob-password" },
    })
  ).body.token;
  assert(a && b);
  await t.test(
    "signup validates names, normalizes email, creates isolated owners, and rolls back duplicate accounts",
    async () => {
      const before = await models.Workspace.countDocuments();
      const body = {
        firstName: "Charlie",
        lastName: "Example",
        email: "CHARLIE@example.com",
        password: "charlie-password",
        workspaceId: String(alice._id),
        role: "member",
      };
      const created = await request("/signup", { method: "POST", body });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      assert(created.body.token);
      assert.equal(created.body.user.email, "charlie@example.com");
      assert.equal(created.body.user.firstName, "Charlie");
      assert.equal(created.body.user.role, "owner");
      assert.notEqual(String(created.body.workspace.id), String(alice._id));
      const user = await models.User.findOne({ email: "charlie@example.com" }).select(
        "+passwordHash"
      );
      assert.notEqual(user.passwordHash, body.password);
      assert.equal(created.body.user.passwordHash, undefined);
      assert.equal(
        (await request("/api/contact/lists", { token: created.body.token })).body.length,
        0
      );
      assert.equal((await request("/signup", { method: "POST", body })).status, 409);
      assert.equal(await models.Workspace.countDocuments(), before + 1);
      assert.equal(
        (
          await request("/signup", {
            method: "POST",
            body: { ...body, email: "invalid@example.com", firstName: "" },
          })
        ).status,
        400
      );
      assert.equal(
        (
          await request("/signup", {
            method: "POST",
            body: { ...body, email: "invalid@example.com", password: "short" },
          })
        ).status,
        400
      );
      const loggedIn = await request("/login", {
        method: "POST",
        body: { email: "CHARLIE@example.com", password: "charlie-password" },
      });
      assert.equal(loggedIn.status, 200);
      assert.equal(loggedIn.body.workspace.id, created.body.workspace.id);
    }
  );
  await t.test(
    "session restore returns the authenticated profile and workspace sender settings only",
    async () => {
      assert.equal((await request("/me")).status, 401);
      const result = await request("/me", { token: a });
      assert.equal(result.status, 200);
      assert.equal(result.body.user.email, "alice@example.com");
      assert.equal(String(result.body.workspace.id), String(alice._id));
      assert.equal(result.body.workspace.senderEmail, "sender@example.com");
      assert.equal(result.body.workspace.mailConfigured, true);
      assert.equal(result.body.user.passwordHash, undefined);
      assert.equal(result.body.workspace.AWS_SECRET_ACCESS_KEY, undefined);
    }
  );
  await t.test("unauthenticated management endpoints reject access", async () => {
    for (const url of [
      "/api/contact/lists",
      "/api/preview",
      "/api/blocklist/list",
      "/api/unsubscribelist/list",
      "/api/campaign/campaign-ids",
      "/api/campaign/send-campaign-progress?emailId=Shared",
    ])
      assert.equal((await request(url)).status, 401, url);
    assert.equal(
      (
        await request("/login", {
          method: "POST",
          body: { email: "alice@example.com", password: "wrong" },
        })
      ).status,
      401
    );
  });
  await t.test(
    "same list/email can exist in separate workspaces; duplicate imports are deduplicated",
    async () => {
      for (const token of [a, b]) {
        const result = await request("/api/contact/upload-contact", {
          token,
          method: "POST",
          form: sheet([
            { Email: "SAME@example.com", FirstName: token === a ? "Alice" : "Bob" },
            { Email: "same@example.com" },
          ]),
        });
        assert.equal(result.status, 200, JSON.stringify(result.body));
        assert.equal(result.body.imported, 1);
      }
      assert.equal(
        (
          await request("/api/contact/upload-contact", {
            token: a,
            method: "POST",
            form: sheet([{ Email: "same@example.com", FirstName: "Alice" }]),
          })
        ).status,
        200
      );
      assert.equal(await models.Contact.countDocuments({ workspaceId: alice._id }), 1);
      assert.equal(await models.Contact.countDocuments({ workspaceId: bob._id }), 1);
      assert.equal(await models.ListMembership.countDocuments({ workspaceId: alice._id }), 1);
      const rows = await request("/api/contact/view-list-data?listName=Customers", { token: a });
      assert.equal(rows.body[0].FirstName, "Alice");
      assert.equal(
        (
          await request("/api/contact/upload-contact", {
            token: a,
            method: "POST",
            form: sheet([{ Email: "bad" }], "Invalid"),
          })
        ).status,
        400
      );
      assert.equal(
        await models.ContactList.countDocuments({ workspaceId: alice._id, name: "Invalid" }),
        0
      );
      assert.equal((await request("/api/contact/lists", { token: a })).body[0].count, 1);
    }
  );
  let templateId;
  await t.test(
    "template object IDs cannot cross workspaces and body cannot spoof ownership",
    async () => {
      const created = await request("/api/preview", {
        token: a,
        method: "POST",
        body: { name: "Welcome", html: "Hello", workspaceId: String(bob._id) },
      });
      assert.equal(created.status, 200);
      templateId = created.body._id;
      assert.equal((await request("/api/preview", { token: b })).body.length, 0);
      for (const [method, suffix, body] of [
        ["PUT", "", { html: "stolen" }],
        ["DELETE", "", undefined],
        ["POST", "/duplicate", {}],
        ["PATCH", "/rename", { name: "stolen" }],
      ]) {
        assert.equal(
          (await request(`/api/preview/${templateId}${suffix}`, { token: b, method, body })).status,
          404
        );
      }
      assert.equal(
        (
          await request(`/api/preview/${templateId}/rename`, {
            token: a,
            method: "PATCH",
            body: { name: "Updated" },
          })
        ).status,
        200
      );
      assert.equal(
        (
          await request(`/api/preview/${templateId}/duplicate`, {
            token: a,
            method: "POST",
            body: {},
          })
        ).status,
        200
      );
    }
  );
  await t.test("template names and content save atomically within their workspace", async () => {
    const updated = await request(`/api/preview/${templateId}`, {
      token: a, method: "PUT", body: { name: "Saved together", html: "<p>Hello {{firstName}}</p>", css: "p { color: green; }" },
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.body.name, "Saved together");
    assert.equal(updated.body.html, "<p>Hello {{firstName}}</p>");
    assert.equal((await request(`/api/preview/${templateId}`, { token: a, method: "PUT", body: { name: "", html: "must not save" } })).status, 400);
    const templates = (await request("/api/preview", { token: a })).body;
    assert.equal(templates.find(item => item._id === templateId).html, "<p>Hello {{firstName}}</p>");
  });
  await t.test("template images require authenticated uploads and are safely served as public email assets", async () => {
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6Ry8AAAAASUVORK5CYII=", "base64");
    const form = () => { const body = new FormData(); body.set("file", new Blob([png], { type: "image/png" }), "pixel.png"); return body; };
    assert.equal((await request("/api/preview/images", { method: "POST", form: form() })).status, 401);
    assert.equal((await request("/api/preview/images", { token: a, method: "POST", form: new FormData() })).status, 400);
    const malicious = new FormData();
    malicious.set("file", new Blob(["<script>alert('not an image')</script>"], { type: "image/png" }), "fake.png");
    assert.equal((await request("/api/preview/images", { token: a, method: "POST", form: malicious })).status, 400);
    const tooLarge = new FormData();
    tooLarge.set("file", new Blob([Buffer.alloc(5 * 1024 * 1024 + 1)], { type: "image/png" }), "large.png");
    assert.equal((await request("/api/preview/images", { token: a, method: "POST", form: tooLarge })).status, 413);
    const uploaded = await request("/api/preview/images", { token: a, method: "POST", form: form() });
    assert.equal(uploaded.status, 201);
    const publicPath = new URL(uploaded.body.url).pathname;
    const filename = publicPath.split("/").pop();
    assert.match(filename, /^[a-f0-9-]{36}\.png$/);
    try {
      const response = await fetch(base + publicPath);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-type"), "image/png");
      assert.equal(response.headers.get("x-content-type-options"), "nosniff");
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), png);
      assert.equal((await request("/api/template-images/not-an-image.svg")).status, 404);
      assert.equal((await request("/api/template-images/00000000-0000-0000-0000-000000000000.png")).status, 404);
    } finally {
      await require("node:fs/promises").unlink(require("node:path").join(__dirname, "../uploads/template-images", filename));
    }
  });
  await t.test("suppression data and IDs remain scoped", async () => {
    const added = await request("/api/blocklist/upload", {
      token: a,
      method: "POST",
      body: { Email: "blocked@example.com", workspaceId: String(bob._id) },
    });
    assert.equal(added.status, 201);
    assert.equal((await request("/api/blocklist/list", { token: b })).body.length, 0);
    assert.equal(
      (await request(`/api/blocklist/remove/${added.body._id}`, { token: b, method: "DELETE" }))
        .status,
      404
    );
    assert.equal(
      (await request("/api/blocklist/search?email=blocked", { token: a })).body.length,
      1
    );
  });
  let ca, cb;
  await t.test(
    "campaigns snapshot content and permit the same name in different workspaces",
    async () => {
      const body = {
        emailId: "Shared",
        subject: "Hello",
        body: "Hi {{firstName}}",
        listName: "Customers",
        redirectUrl: "https://example.com",
        scheduleTime: new Date(Date.now() + 60000).toISOString(),
      };
      for (const token of [a, b]) {
        const result = await request("/api/campaign/send-campaign", {
          token,
          method: "POST",
          body,
        });
        assert.equal(result.status, 200, JSON.stringify(result.body));
      }
      ca = await models.Campaign.findOne({ workspaceId: alice._id, name: "Shared" });
      cb = await models.Campaign.findOne({ workspaceId: bob._id, name: "Shared" });
      assert(ca && cb);
      assert.equal(ca.html, "Hi {{firstName}}");
      assert.equal(
        (await request("/api/campaign/send-campaign", { token: a, method: "POST", body })).status,
        409
      );
      const original = await models.Contact.findOne({ workspaceId: alice._id });
      original.firstName = "Changed";
      await original.save();
      assert.equal(
        (await models.CampaignRecipient.findOne({ workspaceId: alice._id, campaignId: ca._id }))
          .firstName,
        "Alice"
      );
      assert.equal((await request("/api/campaign/campaign-ids", { token: b })).body.length, 1);
      await request("/api/campaign/send-campaign", {
        token: a,
        method: "POST",
        body: { ...body, emailId: "Alice only" },
      });
      assert.equal(
        (await request("/api/campaign/campaign-analytics?emailId=Alice%20only", { token: b }))
          .status,
        404
      );
      assert.equal(
        (await request("/api/campaign/campaign-details?emailId=Shared", { token: a })).body[0]
          .recipient,
        "same@example.com"
      );
      assert.equal(
        (await request("/api/campaign/campaign-csv?emailId=Shared", { token: a })).status,
        200
      );
      assert.equal(
        (await request("/api/campaign/send-campaign-progress?emailId=Shared", { token: a })).body
          .total,
        1
      );
    }
  );
  await t.test(
    "signed tracking cannot target another tenant or action, and unsubscribe is idempotent",
    async () => {
      const recipient = await models.CampaignRecipient.findOne({
        workspaceId: alice._id,
        campaignId: ca._id,
      });
      const url = new URL(trackingUrl(ca, recipient, "unsubscribe"));
      assert.equal((await request(url.pathname + url.search)).status, 200);
      assert.equal(await models.Suppression.countDocuments({ workspaceId: alice._id, reason: "unsubscribed" }), 0);
      assert.equal((await request(url.pathname + url.search, { method: "POST", body: { confirm: "unsubscribe" } })).status, 200);
      assert.equal((await request(url.pathname + url.search, { method: "POST", body: { confirm: "unsubscribe" } })).status, 200);
      assert.equal(
        await models.Suppression.countDocuments({
          workspaceId: alice._id,
          email: "same@example.com",
          reason: "unsubscribed",
        }),
        1
      );
      assert.equal(
        await models.Suppression.countDocuments({
          workspaceId: bob._id,
          email: "same@example.com",
        }),
        0
      );
      assert.equal((await request("/api/campaign/track-click" + url.search)).status, 400);
      assert.equal(
        (
          await request(
            "/api/campaign/track-unsubscribe?emailId=Shared&recipientId=same@example.com"
          )
        ).status,
        400
      );
      assert.equal((await request("/api/unsubscribelist/list", { token: a })).body.length, 1);
    }
  );
  await t.test(
    "worker rechecks suppressions and never resends interrupted recipients",
    async () => {
      ca.status = "running";
      ca.leaseOwner = "test";
      ca.leaseUntil = new Date(Date.now() + 120000);
      await ca.save();
      let calls = 0;
      await processCampaign(ca, "test", async () => {
        calls++;
        return "fake-id";
      });
      assert.equal(calls, 0);
      assert.equal(
        (await models.CampaignRecipient.findOne({ workspaceId: alice._id, campaignId: ca._id }))
          .status,
        "skipped"
      );
      assert.equal(
        (await request("/api/campaign/campaign-details?emailId=Shared", { token: a })).body[0]
          .error,
        "unsubscribed"
      );
      cb.status = "running";
      cb.leaseOwner = "test";
      cb.leaseUntil = new Date(Date.now() + 120000);
      await cb.save();
      await processCampaign(cb, "test", async () => {
        calls++;
        return "fake-ses-id";
      });
      assert.equal(calls, 1);
      assert.equal(
        (await models.CampaignRecipient.findOne({ workspaceId: bob._id, campaignId: cb._id }))
          .status,
        "accepted"
      );
      assert.equal(
        (await request("/api/campaign/campaign-analytics?emailId=Shared", { token: b })).body
          .totalSent,
        1
      );
      const interrupted = await models.Campaign.findOne({
        workspaceId: alice._id,
        name: "Alice only",
      });
      await models.CampaignRecipient.updateMany(
        { workspaceId: alice._id, campaignId: interrupted._id },
        { $set: { status: "sending" } }
      );
      interrupted.status = "running";
      interrupted.leaseOwner = "test";
      interrupted.leaseUntil = new Date(Date.now() + 120000);
      await interrupted.save();
      await processCampaign(interrupted, "test", async () => {
        calls++;
        return "must-not-send";
      });
      assert.equal(calls, 1);
      assert.equal((await models.Campaign.findById(interrupted._id)).status, "needs_review");
    }
  );
  await t.test("legacy open/click analytics count signed events only in their workspace", async () => {
    // Simulate a historical SES campaign: new SendGrid campaigns use webhook tracking only.
    await models.Campaign.updateOne({ _id: cb._id }, { $unset: { provider: 1, trackingSource: 1 } });
    cb.trackingSource = undefined;
    await models.CampaignRecipient.updateMany({ campaignId: cb._id }, { $unset: { provider: 1 } });
    const recipient = await models.CampaignRecipient.findOne({
      workspaceId: bob._id,
      campaignId: cb._id,
    });
    for (const action of ["pixel", "click"]) {
      const url = new URL(trackingUrl(cb, recipient, action));
      const result = await request(url.pathname + url.search);
      assert.equal(result.status, action === "pixel" ? 200 : 302);
      if (action === "click") assert.equal(result.headers.get("location"), "https://example.com/");
    }
    const summary = (await request("/api/campaign/campaign-analytics?emailId=Shared", { token: b }))
      .body;
    assert.equal(summary.totalOpens, 1);
    assert.equal(summary.uniqueClicks, 1);
    assert.equal(
      (await request("/api/campaign/campaign-analytics?emailId=Shared", { token: a })).body
        .totalOpens,
      0
    );
  });
  await t.test(
    "verified SES event application is idempotent and scoped by its stored message ID",
    async () => {
      const notification = {
        MessageId: "sns-bounce-1",
        Message: JSON.stringify({
          notificationType: "Bounce",
          mail: { messageId: "fake-ses-id" },
          bounce: {
            bounceType: "Permanent",
            bouncedRecipients: [{ emailAddress: "same@example.com" }],
          },
        }),
      };
      await applyNotification(notification);
      await applyNotification(notification);
      assert.equal(
        await models.CampaignEvent.countDocuments({ workspaceId: bob._id, type: "bounce" }),
        1
      );
      assert.equal(
        await models.Suppression.countDocuments({ workspaceId: bob._id, reason: "hard_bounce" }),
        1
      );
      assert.equal(
        await models.Suppression.countDocuments({ workspaceId: alice._id, reason: "hard_bounce" }),
        0
      );
      await applyNotification({
        MessageId: "sns-delivery-1",
        Message: JSON.stringify({
          notificationType: "Delivery",
          mail: { messageId: "fake-ses-id" },
          delivery: { recipients: ["same@example.com"] },
        }),
      });
      assert.equal(
        (await models.CampaignRecipient.findOne({ workspaceId: bob._id, campaignId: cb._id }))
          .status,
        "bounced"
      );
    }
  );
  await t.test("deleting lists preserves contacts and campaign history", async () => {
    assert.equal(
      (
        await request("/api/contact/delete-list", {
          token: a,
          method: "DELETE",
          body: { listName: "Customers" },
        })
      ).status,
      200
    );
    assert.equal(await models.ListMembership.countDocuments({ workspaceId: alice._id }), 0);
    assert.equal(await models.Contact.countDocuments({ workspaceId: alice._id }), 1);
    assert.equal(await models.Campaign.countDocuments({ workspaceId: alice._id }), 2);
    assert.equal((await request("/api/contact/lists", { token: b })).body.length, 1);
  });
  await t.test("untrusted SNS notifications are rejected and logout revokes sessions", async () => {
    process.env.SES_SNS_TOPIC_ARNS = "arn:aws:sns:us-east-1:123456789012:test";
    const result = await request("/api/campaign/ses-webhook", {
      method: "POST",
      body: { Type: "Notification", TopicArn: "arn:aws:sns:us-east-1:123456789012:other" },
    });
    assert.equal(result.status, 403);
    assert.equal((await request("/logout", { token: a, method: "POST" })).status, 200);
    assert.equal((await request("/api/contact/lists", { token: a })).status, 401);
    assert.equal((await request("/api/contact/lists", { token: b })).status, 200);
  });
});

test("campaign preview is workspace scoped, safe to view, and sends only untracked test copies", async () => {
  const owner = await createWorkspace({ name:"Preview owner",slug:"preview-owner",firstName:"Preview",lastName:"Owner",email:"preview-owner@example.com",password:"preview-password" });
  const outsider = await createWorkspace({ name:"Preview other",slug:"preview-other",firstName:"Other",lastName:"Owner",email:"preview-other@example.com",password:"preview-password" });
  const token = (await request('/login',{method:'POST',body:{email:'preview-owner@example.com',password:'preview-password'}})).body.token;
  const otherToken = (await request('/login',{method:'POST',body:{email:'preview-other@example.com',password:'preview-password'}})).body.token;
  const user = await models.User.findOne({workspaceId:owner._id});
  const contact = await models.Contact.create({workspaceId:owner._id,email:'preview+person@example.com',firstName:'Ada <Reader>',lastName:'Example',customFields:{offer:'Special'}});
  const other = await models.Contact.create({workspaceId:outsider._id,email:'foreign-preview@example.com',firstName:'Private'});
  const list = await models.ContactList.create({workspaceId:owner._id,name:'Preview list'});
  await models.ListMembership.create({workspaceId:owner._id,listId:list._id,contactId:contact._id});
  const html='<h1 style="color:purple">Hello {{firstName}}</h1><p>{{email}} {{offer}}</p><a data-tb-button="true" href="https://old.example.com">Explore</a><a data-tb-unsubscribe="true" href="{{unsubscribeUrl}}">Unsubscribe</a><img width="1" height="1" src="https://api.example.com/api/campaign/track-pixel?token=old">';
  const campaign=await models.Campaign.create({workspaceId:owner._id,createdBy:user._id,name:'Preview fixture',subject:'Preview subject',html,listId:list._id,listName:list.name,senderEmail:'sender@example.com',provider:'sendgrid',trackingSource:'first_party',scheduleTime:new Date(),redirectUrl:'https://new.example.com/offer'});
  const secondList=await models.ContactList.create({workspaceId:owner._id,name:'Second preview list'});
  await models.ListMembership.create({workspaceId:owner._id,listId:secondList._id,contactId:contact._id});
  const orphan=await models.Contact.create({workspaceId:owner._id,email:'preview+orphan@example.com',firstName:'Orphan'});
  const stale=await models.Contact.create({workspaceId:owner._id,email:'preview+stale@example.com',firstName:'Stale'});
  await models.ListMembership.create({workspaceId:owner._id,listId:new mongoose.Types.ObjectId(),contactId:stale._id});
  const url='/api/campaign/preview?emailId='+encodeURIComponent(campaign.name);
  assert.equal((await request(url)).status,401);
  assert.equal((await request(url,{token:otherToken})).status,404);
  assert.equal((await request(url+'&contactId='+other._id,{token})).status,404);
  assert.equal((await request(url+'&contactId='+orphan._id,{token})).status,404);
  assert.equal((await request(url+'&contactId='+stale._id,{token})).status,404);
  const result=await request(url+'&contactId='+contact._id,{token});
  assert.equal(result.status,200);
  assert(result.body.html.includes('Ada &lt;Reader&gt;'));
  assert(result.body.html.includes('Special'));
  assert(result.body.html.includes('https://new.example.com/offer'));
  assert(result.body.html.includes(process.env.COMPANY_POSTAL_ADDRESS));
  assert(!result.body.html.includes('track-pixel'));
  assert.equal((result.body.html.match(/>Unsubscribe</g)||[]).length,1);
  const search=await request('/api/campaign/preview-contacts?search='+encodeURIComponent('preview+'),{token});
  assert.deepEqual(search.body.map(c=>c.email),[contact.email]);
  const testUser = await require("../src/models/testRecipient.model").create({workspaceId:owner._id,email:"test@example.com",firstName:"Test",lastName:"Reader"});
  const before=[await models.CampaignRecipient.countDocuments(),await models.CampaignEvent.countDocuments()];
  const axios=require('axios'), original=axios.post;let payload;
  axios.post=async(url,body)=>{assert.equal(url,'https://api.sendgrid.com/v3/mail/send');payload=body;return {status:202,headers:{}};};
  try {
    const sent=await request('/api/campaign/send-test-mail',{token,method:'POST',body:{emailId:campaign.name,testRecipientIds:[String(testUser._id)]}});
    assert.equal(sent.status,200);
    assert.equal(payload.personalizations[0].to[0].email,'test@example.com');
    assert(payload.content[0].value.includes(testUser.email));
    assert(payload.content[0].value.includes('Hello Test'));
    assert.equal(payload.personalizations[0].custom_args.tb_message_kind,'test');
    assert.equal(payload.tracking_settings.open_tracking.enable,false);
    assert.equal(payload.tracking_settings.click_tracking.enable,false);
    assert(!payload.content[0].value.includes('track-pixel'));
    const blocked=await request('/api/campaign/send-test-mail',{token:otherToken,method:'POST',body:{emailId:campaign.name,testRecipientIds:[String(testUser._id)]}});
    assert.equal(blocked.status,400);
    await models.Suppression.create({workspaceId:owner._id,email:'preview-blocked@example.com',reason:'unsubscribed'});
    assert.equal((await request('/api/campaign/send-test-mail',{token,method:'POST',body:{emailId:campaign.name,receiver:'preview-blocked@example.com'}})).status,400);
  } finally {axios.post=original;}
  assert.deepEqual([await models.CampaignRecipient.countDocuments(),await models.CampaignEvent.countDocuments()],before);
  assert.equal((await models.Campaign.findById(campaign._id)).html,html);
});

test('workspace test list enforces ownership, duplicate protection, cap and personalized partial sends', async () => {
  const TestRecipient=require('../src/models/testRecipient.model');
  const owner=await createWorkspace({name:'Test list owner',slug:'test-list-owner',firstName:'List',lastName:'Owner',email:'list-owner@example.com',password:'test-password'});
  const outsider=await createWorkspace({name:'Test list other',slug:'test-list-other',firstName:'Other',lastName:'Owner',email:'list-other@example.com',password:'test-password'});
  const token=(await request('/login',{method:'POST',body:{email:'list-owner@example.com',password:'test-password'}})).body.token;
  const otherToken=(await request('/login',{method:'POST',body:{email:'list-other@example.com',password:'test-password'}})).body.token;
  const url='/api/campaign/test-recipients';
  assert.equal((await request(url)).status,401);
  const add=body=>request(url,{token,method:'POST',body});
  const a=await add({firstName:'Ada <Reader>',lastName:'One',email:'ADA@example.com'});
  assert.equal(a.status,201);assert.equal(a.body.email,'ada@example.com');
  const duplicate=await add({firstName:'Ada',lastName:'Two',email:'ada@EXAMPLE.com'});assert.equal(duplicate.status,409);
  assert.equal((await add({firstName:'',lastName:'Reader',email:'invalid'})).status,400);
  assert.equal((await request(url,{token:otherToken})).body.length,0);
  assert.equal((await request(url+'/'+a.body._id,{token:otherToken,method:'PUT',body:{firstName:'Foreign',lastName:'Edit',email:'foreign@example.com'}})).status,404);
  assert.equal((await request(url+'/'+a.body._id,{token:otherToken,method:'DELETE'})).status,404);
  const edited=await request(url+'/'+a.body._id,{token,method:'PUT',body:{firstName:'Ada <Reader>',lastName:'Updated',email:'ada@example.com'}});assert.equal(edited.status,200);
  const b=(await add({firstName:'Bob',lastName:'Two',email:'bob@example.com'})).body;
  const c=(await add({firstName:'Carol',lastName:'Three',email:'carol@example.com'})).body;
  const d=(await add({firstName:'Dave',lastName:'Four',email:'dave@example.com'})).body;
  const e=(await add({firstName:'Eve',lastName:'Five',email:'eve@example.com'})).body;
  await models.Suppression.create({workspaceId:owner._id,email:d.email,reason:'unsubscribed'});
  const before={contacts:await models.Contact.countDocuments(),recipients:await models.CampaignRecipient.countDocuments(),events:await models.CampaignEvent.countDocuments()};
  const axios=require('axios'),original=axios.post;const messages=[];
  axios.post=async(url,payload)=>{messages.push(payload);const email=payload.personalizations[0].to[0].email;
    if(email===b.email)return {status:400,headers:{}};
    if(email===c.email)throw new Error('Fake connection interrupted');
    return {status:202,headers:{}};
  };
  try {
    const body={subject:'Personalized preview',body:'<p>Hello {{firstName}} {{lastName}} {{email}}</p>',testRecipientIds:[a.body._id,b._id,c._id,d._id,e._id]};
    const denied=await request('/api/campaign/send-test-mail',{token:otherToken,method:'POST',body});assert.equal(denied.status,400);assert.equal(messages.length,0);
    const raw=await request('/api/campaign/send-test-mail',{token,method:'POST',body:{receiver:'unlisted@example.com',subject:'Test',body:'Test'}});assert.equal(raw.status,400);
    const result=await request('/api/campaign/send-test-mail',{token,method:'POST',body});
    assert.equal(result.status,200);assert.equal(result.body.success,false);
    assert.deepEqual(result.body.results.map(row=>row.status),['accepted','failed','unknown','suppressed','accepted']);
    assert.equal(messages.length,4);
    assert(messages[0].content[0].value.includes('Ada &lt;Reader&gt; Updated ada@example.com'));
    assert(messages[1].content[0].value.includes('Hello Bob Two bob@example.com'));
    assert(messages[3].content[0].value.includes('Hello Eve Five eve@example.com'));
    for(const payload of messages){assert.equal(payload.personalizations[0].to.length,1);assert.equal(payload.tracking_settings.open_tracking.enable,false);assert.equal(payload.tracking_settings.click_tracking.enable,false);assert.equal(payload.personalizations[0].custom_args.tb_message_kind,'test');}
    const repeated=await request('/api/campaign/send-test-mail',{token,method:'POST',body:{...body,testRecipientIds:[a.body._id,a.body._id]}});assert.equal(repeated.status,400);
  } finally {axios.post=original;}
  assert.deepEqual({contacts:await models.Contact.countDocuments(),recipients:await models.CampaignRecipient.countDocuments(),events:await models.CampaignEvent.countDocuments()},before);
  assert.equal((await request(url+'/'+e._id,{token,method:'DELETE'})).status,200);
  assert.equal(await TestRecipient.exists({_id:e._id}),null);
  // Concurrent mutations serialize even if the new collection's unique index has not been built.
  const twins=await Promise.all([add({firstName:'Twin',lastName:'One',email:'twin@example.com'}),add({firstName:'Twin',lastName:'Two',email:'TWIN@example.com'})]);
  assert.deepEqual(twins.map(row=>row.status).sort(),[201,409]);
  const count=await TestRecipient.countDocuments({workspaceId:owner._id});
  const fill=await Promise.all(Array.from({length:21-count},(_,i)=>add({firstName:'Limit',lastName:String(i),email:'limit'+i+'@example.com'})));
  assert.equal(fill.filter(row=>row.status===201).length,20-count);
  assert.equal(fill.filter(row=>row.status===400).length,1);
  assert.equal(await TestRecipient.countDocuments({workspaceId:owner._id}),20);
});

test('campaign duplicate drafts and permanent deletion preserve isolation, worker safety and old opt-outs',async()=>{
  const owner=await createWorkspace({name:'Campaign actions',slug:'campaign-actions',firstName:'Actions',lastName:'Owner',email:'actions@example.com',password:'test-password'});
  const token=(await request('/login',{method:'POST',body:{email:'actions@example.com',password:'test-password'}})).body.token;
  const user=await models.User.findOne({workspaceId:owner._id});
  const list=await models.ContactList.create({workspaceId:owner._id,name:'Actions list'});
  const contact=await models.Contact.create({workspaceId:owner._id,email:'actions-reader@example.com',firstName:'Reader'});
  const template=await models.Template.create({workspaceId:owner._id,name:'Actions template',html:'Original template'});
  const make=async(name,status='completed')=>models.Campaign.create({workspaceId:owner._id,createdBy:user._id,listId:list._id,listName:list.name,name,status,subject:'Original subject',html:'\n<p>Hello {{firstName}}</p>\n',css:'p{color:purple}',redirectUrl:'https://example.com/offer',senderEmail:'sender@example.com',provider:'sendgrid',trackingSource:'first_party',sendgridProject:process.env.SENDGRID_PROJECT_ID,scheduleTime:new Date()});
  const original=await make('Actions original');await make('Actions original_copy');
  const count=await models.Campaign.countDocuments();
  const draft=await request('/api/campaign/duplicate-campaign?emailId=Actions%20original',{token});
  assert.equal(draft.status,200);assert.equal(draft.body.emailId,'Actions original_copy_2');
  assert.equal(draft.body.html,original.html);assert.equal(draft.body.css,original.css);assert.equal(draft.body.redirectUrl,original.redirectUrl);assert.equal(draft.body.listName,list.name);
  assert.equal(await models.Campaign.countDocuments(),count);assert(!('recipients' in draft.body));
  const matched=await models.Template.create({workspaceId:owner._id,name:'Legacy match',html:original.html+'  ',css:original.css});
  assert.equal((await request('/api/campaign/duplicate-campaign?emailId=Actions%20original',{token})).body.templateId,String(matched._id));
  original.templateId=matched._id;await original.save();
  matched.html='<p>Updated saved version</p>';await matched.save();
  const linked=await request('/api/campaign/duplicate-campaign?emailId=Actions%20original',{token});
  assert.equal(linked.body.templateId,String(matched._id));assert.equal(linked.body.html,original.html);
  await models.Template.deleteOne({_id:matched._id});
  assert.equal((await request('/api/campaign/duplicate-campaign?emailId=Actions%20original',{token})).body.templateId,'');
  assert.equal((await request('/api/campaign/duplicate-campaign?emailId=Actions%20original')).status,401);
  const other=await models.Workspace.create({name:'Other actions',slug:'other-actions'});
  const foreignUser=await models.User.create({workspaceId:other._id,firstName:'Foreign',lastName:'Owner',email:'foreign-actions@example.com',passwordHash:'unused'});
  const foreignToken=sign({userId:String(foreignUser._id),workspaceId:String(other._id),version:foreignUser.tokenVersion},'auth',60);
  assert.equal((await request('/api/campaign/duplicate-campaign?emailId=Actions%20original',{token:foreignToken})).status,404);
  assert.equal((await request('/api/campaign/campaign',{token:foreignToken,method:'DELETE',body:{emailId:original.name}})).status,404);
  const recipient=await models.CampaignRecipient.create({workspaceId:owner._id,campaignId:original._id,contactId:contact._id,email:contact.email,status:'accepted',sendAt:new Date(),sendAttemptId:require('crypto').randomUUID()});
  const relative=url=>{const parsed=new URL(url);return parsed.pathname+parsed.search;};
  const pixel=relative(trackingUrl(original,recipient,'pixel'));
  const click=relative(trackingUrl(original,recipient,'click',{destination:'https://example.com/offer',linkId:'0'}));
  const unsubscribe=relative(trackingUrl(original,recipient,'unsubscribe'));
  assert.equal((await request(pixel)).status,200);
  const scope={workspaceId:owner._id,campaignId:original._id};
  assert.equal(await models.CampaignEvent.countDocuments(scope),1);
  const removed=await request('/api/campaign/campaign',{token,method:'DELETE',body:{emailId:original.name}});
  assert.equal(removed.status,200);assert.equal(await models.Campaign.exists({_id:original._id}),null);
  assert.equal(await models.CampaignRecipient.countDocuments(scope),0);assert.equal(await models.CampaignEvent.countDocuments(scope),0);
  assert(await models.Contact.exists({_id:contact._id}));assert(await models.ContactList.exists({_id:list._id}));assert(await models.Template.exists({_id:template._id}));
  assert.equal((await request(pixel)).status,200);assert.equal((await request(click)).headers.get('location'),'https://example.com/offer');
  assert.equal((await request(unsubscribe)).status,200);
  assert.equal((await request(unsubscribe,{method:'POST',body:{confirm:'unsubscribe'}})).status,200);
  assert(await models.Suppression.exists({workspaceId:owner._id,email:contact.email,reason:'unsubscribed'}));
  assert.equal(await models.CampaignEvent.countDocuments(scope),0);assert.equal(await models.CampaignRecipient.countDocuments(scope),0);
  const route=await require('../src/models/campaignLink.model').findById(recipient._id).lean();assert.equal(route.email,contact.email);assert(!route.html&&!route.firstName&&!route.ip);
  assert.equal((await request(pixel.replace(/token=./,'token=x'))).status,400);
  for(const status of ['running','needs_review']){const campaign=await make('Protected '+status,status);assert.equal((await request('/api/campaign/campaign',{token,method:'DELETE',body:{emailId:campaign.name}})).status,409);assert(await models.Campaign.exists({_id:campaign._id}));}
  const racing=await make('Racing queued','queued');
  const [deletion,claim]=await Promise.all([request('/api/campaign/campaign',{token,method:'DELETE',body:{emailId:racing.name}}),models.Campaign.findOneAndUpdate({_id:racing._id,status:'queued'},{$set:{status:'running',leaseOwner:'test',leaseUntil:new Date(Date.now()+60000)}},{new:true})]);
  if(deletion.status===200)assert.equal(claim,null);else{assert.equal(deletion.status,409);assert(claim);}
  const raced=await make('Racing tracking');const r=await models.CampaignRecipient.create({workspaceId:owner._id,campaignId:raced._id,contactId:contact._id,email:contact.email,status:'accepted',sendAt:new Date(),sendAttemptId:require('crypto').randomUUID()});
  const racePixel=relative(trackingUrl(raced,r,'pixel'));
  await Promise.all([request(racePixel),request('/api/campaign/campaign',{token,method:'DELETE',body:{emailId:raced.name}}),request(racePixel)]);
  assert.equal(await models.CampaignEvent.countDocuments({campaignId:raced._id}),0);
  await models.ContactList.deleteOne({_id:list._id});
  const missing=await request('/api/campaign/duplicate-campaign?emailId=Actions%20original_copy',{token});assert.equal(missing.body.listName,'');assert(missing.body.warning);
});

test('bulk workbook contains one continuous table, authenticated exporter metadata and common filters',async()=>{
  const ExcelJS=require('exceljs');
  const owner=await createWorkspace({name:'Bulk reports',slug:'bulk-reports',firstName:'Bulk',lastName:'Owner',email:'bulk-owner@example.com',password:'test-password'});
  const token=(await request('/login',{method:'POST',body:{email:'bulk-owner@example.com',password:'test-password'}})).body.token;
  const user=await models.User.findOne({workspaceId:owner._id});
  const make=name=>models.Campaign.create({workspaceId:owner._id,createdBy:user._id,listId:new mongoose.Types.ObjectId(),listName:'Report list',name,subject:'Fixture',html:'<p>Fixture</p>',senderEmail:'sender@example.com',provider:'sendgrid',trackingSource:'first_party',scheduleTime:new Date(),status:'completed'});
  const a=await make('Alpha bulk'),b=await make('=SUM(1,1)'),empty=await make('Empty bulk');
  const sent=new Date('2026-12-01T10:00:00.000Z');
  for(const campaign of [a,b]) await models.CampaignRecipient.create({workspaceId:owner._id,campaignId:campaign._id,contactId:new mongoose.Types.ObjectId(),email:(campaign===a?'alpha':'beta')+'@example.com',status:'delivered',deliveryStatus:'delivered',bounceStatus:'no',unsubscribe:false,sendAt:sent,processedAt:new Date(sent.getTime()+123)});
  const legacy=await make('Legacy bulk');
  legacy.trackingSource=undefined;legacy.html='<a data-tb-button="true" href="https://example.com/legacy">Explore</a>';await legacy.save();
  const legacyRecipient=await models.CampaignRecipient.create({workspaceId:owner._id,campaignId:legacy._id,contactId:new mongoose.Types.ObjectId(),email:'legacy-export@example.com',status:'delivered'});
  await models.CampaignEvent.create({workspaceId:owner._id,campaignId:legacy._id,recipientId:legacyRecipient._id,type:'click',provider:'sendgrid',dedupeKey:'legacy-bulk-fixture',occurredAt:sent,userAgent:'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0 Safari/537.36',url:'https://example.com/legacy'});
  const before={campaigns:await models.Campaign.countDocuments(),recipients:await models.CampaignRecipient.countDocuments(),events:await models.CampaignEvent.countDocuments()};
  const post=body=>fetch(base+'/api/campaign/bulk-report',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const response=await post({emailIds:[b.name,a.name,empty.name],exportedBy:'Spoofed name',email:'spoofed@example.com'});
  assert.equal(response.status,200);assert(response.headers.get('content-type').includes('spreadsheetml.sheet'));
  const buffer=Buffer.from(await response.arrayBuffer());assert.equal(buffer.subarray(0,2).toString(),'PK');
  const workbook=new ExcelJS.Workbook();await workbook.xlsx.load(buffer);assert.equal(workbook.worksheets.length,1);
  const sheet=workbook.worksheets[0];assert.equal(sheet.name,'Campaign reports');
  assert.equal(sheet.getCell('A2').value,'Exported by');assert.equal(sheet.getCell('B2').value,'Bulk Owner');
  assert.equal(sheet.getCell('A3').value,'Account email');assert.equal(sheet.getCell('B3').value,'bulk-owner@example.com');
  assert.equal(workbook.creator,'Bulk Owner');assert(!JSON.stringify(sheet.getSheetValues()).includes('spoofed@example.com'));
  assert.equal(sheet.getCell('A4').value,'Exported at (UTC)');assert(Number.isFinite(Date.parse(sheet.getCell('B4').value)));
  assert.equal(sheet.getCell('A5').value,'No recipient records');assert.equal(sheet.getCell('B5').value,empty.name);
  const fields=['Campaign','Email','Delivery status','Bounced','Unsubscribed','Sent at','Last activity','Open count','Click count','Last opened','Last clicked','IP','City','Region','Country','Device','Browser','OS','Processed at','Clicked URL'];
  assert.deepEqual(sheet.getRow(6).values.slice(1),fields);assert.equal(sheet.getCell('A6').font.bold,true);
  assert.equal(sheet.getCell('A7').value,b.name);assert.equal(sheet.getCell('A7').type,ExcelJS.ValueType.String);
  assert.equal(sheet.getCell('B7').value,'beta@example.com');assert.equal(sheet.getCell('C7').value,'Delivered');assert.equal(sheet.getCell('D7').value,'No');assert.equal(sheet.getCell('E7').value,'No');
  assert.equal(sheet.getCell('H7').value,0);assert.equal(sheet.getCell('I7').value,0);assert.equal(sheet.getCell('L7').value,'NA');assert.equal(sheet.getCell('S7').value,new Date(sent.getTime()+123).toISOString());assert.equal(sheet.getCell('G7').value,new Date(sent.getTime()+123).toISOString());assert.equal(sheet.getCell('T7').value,'NA');
  assert.equal(sheet.getCell('A8').value,a.name);assert.equal(sheet.getCell('B8').value,'alpha@example.com');
  assert.equal(sheet.rowCount,8);for(let row=1;row<=sheet.rowCount;row++)assert(sheet.getRow(row).hasValues,'No blank rows');
  assert.equal(sheet.getSheetValues().filter(row=>row?.[1]==='Campaign').length,1);
  assert.equal(sheet.views[0].ySplit,6);assert.equal(sheet.autoFilter,'A6:T8');
  assert.equal(sheet.getColumn(20).width,60);assert.equal(sheet.getCell('T7').alignment.wrapText,true);
  const emptyResponse=await post({emailIds:[empty.name]});assert.equal(emptyResponse.status,200);
  const emptyBook=new ExcelJS.Workbook();await emptyBook.xlsx.load(Buffer.from(await emptyResponse.arrayBuffer()));
  assert.equal(emptyBook.worksheets[0].getCell('B5').value,empty.name);assert.equal(emptyBook.worksheets[0].rowCount,6);
  const legacyResponse=await post({emailIds:[legacy.name]});assert.equal(legacyResponse.status,200);
  const legacyBook=new ExcelJS.Workbook();await legacyBook.xlsx.load(Buffer.from(await legacyResponse.arrayBuffer()));
  assert.equal(legacyBook.worksheets[0].getCell('I6').value,1);
  const other=await models.Workspace.create({name:'Foreign bulk',slug:'foreign-bulk'});
  const foreign=await models.Campaign.create({workspaceId:other._id,createdBy:user._id,listId:new mongoose.Types.ObjectId(),listName:'Other',name:'Foreign bulk campaign',subject:'Private',html:'Private',senderEmail:'sender@example.com',scheduleTime:new Date()});
  for(const body of [{emailIds:[]},{emailIds:[a.name,a.name]},{emailIds:[null]},{emailIds:Array(501).fill(a.name)}]) assert.equal((await post(body)).status,400);
  assert.equal((await post({emailIds:[a.name,foreign.name]})).status,404);
  assert.equal((await post({emailIds:[a.name,'Deleted campaign']})).status,404);
  assert.equal((await fetch(base+'/api/campaign/bulk-report',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({emailIds:[a.name]})})).status,401);
  const aggregate=models.CampaignRecipient.aggregate;
  try { models.CampaignRecipient.aggregate=async()=>[{_id:a._id,total:1048576}];assert.equal((await post({emailIds:[a.name]})).status,400); }
  finally {models.CampaignRecipient.aggregate=aggregate;}
  const exists=models.Campaign.exists;
  try { models.Campaign.exists=async()=>null;const failed=await post({emailIds:[a.name]});assert.equal(failed.status,409);assert(failed.headers.get('content-type').includes('application/json')); }
  finally {models.Campaign.exists=exists;}
  assert.deepEqual({campaigns:await models.Campaign.countDocuments(),recipients:await models.CampaignRecipient.countDocuments(),events:await models.CampaignEvent.countDocuments()},{...before,campaigns:before.campaigns+1});
});


test('paginated campaign list is bounded, isolated, searchable, and agrees with detailed analytics', async () => {
  const workspace = await createWorkspace({ name:'Pagination', slug:'pagination', firstName:'Page', lastName:'Owner', email:'pagination@example.com', password:'pagination-password' });
  const other = await createWorkspace({ name:'Other pagination', slug:'other-pagination', firstName:'Other', lastName:'Owner', email:'other-pagination@example.com', password:'pagination-password' });
  const token = (await request('/login', { method:'POST', body:{ email:'pagination@example.com', password:'pagination-password' } })).body.token;
  const owner = await models.User.findOne({ workspaceId: workspace._id });
  const common = { workspaceId:workspace._id, createdBy:owner._id, subject:'Fixture', html:'<p>PRIVATE ORIGINAL CONTENT</p>', listId:new mongoose.Types.ObjectId(), listName:'List', senderEmail:'sender@example.com', scheduleTime:new Date(), status:'completed', provider:'sendgrid', trackingSource:'first_party', totalRecipients:3 };
  const campaigns = await models.Campaign.insertMany(Array.from({length:25}, (_,i) => ({...common, name:'Page '+String(i).padStart(2,'0'), createdAt:new Date('2026-12-01T00:00:00Z')})));
  await models.Campaign.create({...common, workspaceId:other._id, name:'FOREIGN'});
  const target = campaigns.at(-1);
  const recipients = await models.CampaignRecipient.insertMany([
    {workspaceId:workspace._id,campaignId:target._id,contactId:new mongoose.Types.ObjectId(),email:'delivered@example.com',status:'delivered',deliveryStatus:'delivered',sendAt:new Date()},
    {workspaceId:workspace._id,campaignId:target._id,contactId:new mongoose.Types.ObjectId(),email:'hard@example.com',status:'bounced',bounceStatus:'hard',messageId:'fixture'},
    {workspaceId:workspace._id,campaignId:target._id,contactId:new mongoose.Types.ObjectId(),email:'soft@example.com',status:'failed',bounceStatus:'soft',providerMessageId:'fixture'},
  ]);
  for (const [type, provider] of [['open','trueblaster'],['open','trueblaster'],['click','trueblaster'],['open','sendgrid']])
    await models.CampaignEvent.create({workspaceId:workspace._id,campaignId:target._id,recipientId:recipients[0]._id,type,provider,trackingSource:provider==='trueblaster'?'first_party':'sendgrid'});
  const endpoint='/api/campaign/campaigns';
  assert.equal((await request(endpoint)).status,401);
  const first=await request(endpoint+'?pageSize=20',{token});
  assert.equal(first.status,200,JSON.stringify(first.body)); assert.equal(first.body.total,25); assert.equal(first.body.items.length,10); assert.equal(first.body.hasMore,true);
  assert.deepEqual(first.body.items.map(c=>c.emailId),campaigns.slice().reverse().slice(0,10).map(c=>c.name));
  assert(!JSON.stringify(first.body).includes('PRIVATE ORIGINAL')); assert(!first.body.items.some(c=>c.emailId==='FOREIGN'));
  const detail=(await request('/api/campaign/campaign-analytics?emailId='+encodeURIComponent(target.name),{token})).body;
  for(const key of ['totalSent','deliveredCount','hardBounceCount','softBounceCount','totalOpens','totalClicks']) assert.equal(first.body.items[0][key],detail[key],key);
  assert.equal(first.body.items[0].progress.processed,3);
  // A new campaign between batches cannot shift the remainder of this page.
  await models.Campaign.create({...common,name:'NEW AFTER FIRST BATCH'});
  const tail=await request(endpoint+'?pageSize=20&offset=10&anchor='+first.body.anchor+'&after='+encodeURIComponent(first.body.nextCursor),{token});
  assert.equal(tail.body.items.length,10); assert.equal(tail.body.hasMore,false); assert.equal(tail.body.total,25);
  assert.deepEqual(tail.body.items.map(c=>c.emailId),campaigns.slice().reverse().slice(10,20).map(c=>c.name));
  const next=await request(endpoint+'?page=2&pageSize=20&anchor='+first.body.anchor,{token}); assert.equal(next.body.items.length,5);
  for(const size of [5,10,15,20]) {
    const result=await request(endpoint+'?pageSize='+size,{token});assert.equal(result.body.items.length,Math.min(10,size));
    if(size===15){const rest=await request(endpoint+'?pageSize=15&offset=10&anchor='+result.body.anchor+'&after='+encodeURIComponent(result.body.nextCursor),{token});assert.equal(rest.body.items.length,5);}
  }
  const search=await request(endpoint+'?search=pAgE%2002',{token});assert.equal(search.body.total,1);assert.equal(search.body.items[0].emailId,'Page 02');
  assert.equal((await request(endpoint+'?search=%5B',{token})).body.total,0);
  const empty=await request(endpoint+'?search=not-present',{token});assert.equal(empty.body.total,0);assert.deepEqual(empty.body.items,[]);
  for(const query of ['page=0','page=-1','pageSize=11','offset=5','pageSize=20&offset=10','anchor=wrong','search='+ 'x'.repeat(151),'pageSize=20&offset=10&anchor='+first.body.anchor+'&after=bad']) assert.equal((await request(endpoint+'?'+query,{token})).status,400,query);
  const clamped=await request(endpoint+'?page=999',{token});assert.equal(clamped.body.page,3);
  const historical = await models.Campaign.create({...common,name:'Historical parity',trackingSource:'sendgrid',html:'<a data-tb-button="true" href="https://example.com/button">Go</a>'});
  for (const event of [
    {type:'open',userAgent:'Mozilla/5.0 Chrome/123.0'},
    {type:'open',userAgent:'GoogleImageProxy'},
    {type:'click',url:'https://example.com/button',userAgent:'Mozilla/5.0 Chrome/123.0'},
    {type:'click',url:'https://example.com/ordinary',userAgent:'Mozilla/5.0 Chrome/123.0'},
  ]) await models.CampaignEvent.create({workspaceId:workspace._id,campaignId:historical._id,recipientId:new mongoose.Types.ObjectId(),provider:'sendgrid',...event});
  const historicalList=(await request(endpoint+'?search=Historical%20parity',{token})).body.items[0];
  const historicalDetail=(await request('/api/campaign/campaign-analytics?emailId=Historical%20parity',{token})).body;
  assert.equal(historicalList.totalOpens,historicalDetail.totalOpens);
  assert.equal(historicalList.totalClicks,historicalDetail.totalClicks);
  assert.equal(historicalList.totalOpens,1);assert.equal(historicalList.totalClicks,1);

});
