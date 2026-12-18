import assert from "node:assert/strict";
import { createServer } from "node:http";
import Database from "better-sqlite3";
import { chromium, webkit } from "playwright";
import { createBrowserFixture, sendChatCompletion } from "./verification-fixture.mjs";

const browserFixture = await createBrowserFixture({ prefix: "archipelago-worker-chat-", allowPaid: undefined });
const requests = [];
try {
  await browserFixture.startProvider(createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    requests.push(JSON.parse(body));
    sendChatCompletion(response, {
      id: `worker-chat-${requests.length}`, model: "z-ai/glm-5.3-flash",
      usage: { prompt_tokens: 20, completion_tokens: 8, cost: 0.0000014 },
      message: { content: "A real fixture reply." },
    });
  }));
  const { createDashboardServer } = await import("../src/dashboard/server.ts");
  const origin = await browserFixture.listen(createDashboardServer());
  for (const [id, name] of [["chief-of-staff", "Chief"], ["alpha", "Alpha"], ["beta", "Beta"]]) {
    const response = await fetch(`${origin}/api/agents`, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
      body: JSON.stringify({ id, name, instructions: `Draft for ${name}.`, openRouterKey: `fixture-${id}` }),
    });
    assert.equal(response.status, 201);
  }
  await browserFixture.launchBrowser((process.env.PLAYWRIGHT_ENGINE === "webkit" ? webkit : chromium), { headless: true });
  const context = await browserFixture.newContext(origin, { viewport: { width: 1268, height: 789 }, reducedMotion: "reduce" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(8000);
  await page.goto(`${origin}/agents?bot=alpha&new=1`);
  const editor = page.getByRole("textbox", { name: "Message Alpha" });
  const send = page.getByRole("button", { name: "Send message" });
  await editor.fill("Exact Alpha instructions.");
  let pendingId;
  await page.route("**/api/agents/alpha/conversations/*/messages", route => {
    pendingId = route.request().postDataJSON().id;
    return route.abort();
  });
  await send.click();
  await page.getByRole("button", { name: "Retry same message" }).waitFor();
  const chatUrl = page.url();
  assert.match(chatUrl, /chat=[a-f0-9-]{36}/);
  assert.equal(await editor.inputValue(), "Exact Alpha instructions.");
  await page.unroute("**/api/agents/alpha/conversations/*/messages");
  await page.reload();
  await page.getByRole("button", { name: "Retry same message" }).click();
  await page.getByText("A real fixture reply.", { exact: true }).waitFor();
  assert.equal(requests.length, 1);
  const retried = await fetch(`${origin}/api/agents/alpha/conversations/${new URL(chatUrl).searchParams.get("chat")}`).then(response => response.json());
  assert.equal(retried.messages[0].id, pendingId);
  assert.equal(await editor.inputValue(), "");
  await editor.fill("An unsent follow-up.");
  assert.equal(await page.locator(".agents-inspector").isVisible(), false);
  const author = page.locator(".worker-chat-author").filter({ hasText: "Alpha" }).first();
  await author.waitFor();
  assert.equal(new URL(await author.getAttribute("href"), origin).pathname, "/agents/alpha/profile");
  const mascot = author.locator(".ws-avatar img");
  await mascot.waitFor();
  const profileResponse = await fetch(`${origin}/api/agents/alpha/profile`);
  assert.ok(profileResponse.ok);
  const profile = await profileResponse.json();
  assert.equal(profile.id, "alpha");
  // Resolve the saved identity through the same public interface as the Cloud UI.
  const mascotSource = await page.evaluate(async avatar => {
    const { avatarImage, defaultAvatar } = await import("/workspace-ui.js");
    return avatarImage(avatar ?? defaultAvatar);
  }, profile.avatar);
  assert.equal(typeof mascotSource, "string");
  assert.match(mascotSource, /^\/art\/[a-zA-Z0-9][a-zA-Z0-9._-]*$/);
  assert.equal(await mascot.getAttribute("src"), mascotSource);
  await page.waitForFunction(image => image.complete && image.naturalWidth > 0, await mascot.elementHandle());
  await page.getByRole("button", { name: "Open agent context" }).click();
  await page.getByRole("tab", { name: "Chats" }).click();
  await page.locator(".agents-chat-row").getByText("Exact Alpha instructions.").waitFor();
  assert.match(await page.locator(".agents-chat-row").innerText(), /Owner/);
  assert.equal(await editor.inputValue(), "An unsent follow-up.");
  await page.reload();
  await editor.waitFor();
  await page.waitForFunction(() => document.querySelector('textarea[aria-label="Message Alpha"]').value === "An unsent follow-up.");
  await page.getByRole("button", { name: "Expand sidebar" }).click();
  await page.getByRole("link", { name: "Beta", exact: false }).filter({ has: page.locator(".agents-bot-copy") }).click();
  await page.getByRole("heading", { name: "Beta", exact: true }).waitFor();
  assert.equal(new URL(page.url()).searchParams.get("view"), "overview");
  assert.equal(await page.getByRole("textbox", { name: "Message Beta" }).count(), 0);
  assert.equal(await page.getByText("Exact Alpha instructions.", { exact: true }).count(), 0);
  await page.goto(`${origin}/agents?bot=beta`);
  await page.getByRole("textbox", { name: "Message Beta" }).waitFor();
  assert.equal(await page.getByRole("textbox", { name: "Message Beta" }).inputValue(), "");
  assert.equal(await page.getByText("Exact Alpha instructions.", { exact: true }).count(), 0);
  await page.goto(chatUrl);
  await page.getByText("A real fixture reply.", { exact: true }).waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  const drawer = page.getByRole("button", { name: "Open agent context" });
  await drawer.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("dialog", { name: "Agent context" }).getByRole("tab", { name: "Chats" }).click();
  await page.locator(".agents-chat-row").getByText("Exact Alpha instructions.").waitFor();
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Open agent context");
  assert.equal(await editor.inputValue(), "An unsent follow-up.");
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await page.getByRole("link", { name: "New chat" }).first().click();
  await editor.waitFor();
  assert.equal(await editor.inputValue(), "");
  assert.equal(await page.getByText("A real fixture reply.", { exact: true }).count(), 0);
  await editor.fill("Manual job draft.");
  await page.getByRole("button", { name: "Review as job" }).click();
  await page.waitForURL("**/jobs/new?agent=alpha&draft=1");
  assert.equal(requests.length, 1);

  const post = async (path, body) => {
    const response = await fetch(origin + path, {
      method: "POST", headers: { Origin: origin, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    assert.ok(response.ok, `${response.status}: ${await response.text()}`);
  };
  const read = async path => {
    const response = await fetch(origin + path);
    assert.ok(response.ok);
    return response.json();
  };
  const base = "/api/agents/alpha/conversations";
  const longChat = crypto.randomUUID();
  await post(base, { id: longChat, title: "Long history" });
  const { agentDirectory, stateFile } = await import("../src/local-config.ts");
  const texts = Array.from({ length: 53 }, (_, index) => `Historical message ${index + 1}`);
  const db = new Database(stateFile(agentDirectory("alpha")));
  try {
    const insert = db.prepare("INSERT INTO chief_messages(id,conversationId,text,prompt,createdAt,dispatchError) VALUES (?,?,?,?,?,?)");
    // A retained local transcript with terminal dispatch failures, not 53 synthetic provider calls.
    db.transaction(() => {
      for (const text of texts) insert.run(crypto.randomUUID(), longChat, text, text, 1, "Historical dispatch failed.");
    })();
  } finally { db.close(); }
  const thread = `${base}/${longChat}`;
  const latest = await read(thread);
  assert.deepEqual(latest.messages.map(message => message.text), texts.slice(3));
  assert.deepEqual((await read(`${thread}?before=${latest.next}`)).messages.map(message => message.text), texts.slice(0, 3));
  await page.setViewportSize({ width: 1268, height: 789 });
  await page.goto(`${origin}/agents?bot=alpha&chat=${longChat}`);
  const turns = page.locator(".worker-chat-owner");
  await turns.last().waitFor();
  assert.deepEqual(await turns.allTextContents(), texts.slice(3));
  const scroll = page.locator(".worker-chat-scroll");
  await scroll.evaluate(node => { node.scrollTop = 0; });
  const jump = page.getByRole("button", { name: "Jump to latest" });
  await jump.waitFor();
  await jump.click();
  await page.waitForFunction(() => {
    const node = document.querySelector(".worker-chat-scroll");
    return node.scrollHeight - node.clientHeight - node.scrollTop < 80;
  });
  await editor.fill("Draft survives rejection");
  let rejectedId;
  await page.route(`**${thread}/messages`, async route => {
    const body = route.request().postDataJSON();
    rejectedId = body.id;
    await route.continue({ postData: JSON.stringify({ ...body, text: "" }) });
  }, { times: 1 });
  await editor.press("Enter");
  await page.getByRole("alert").getByText("Enter a message up to 4000 characters.").waitFor();
  assert.equal(await editor.inputValue(), "Draft survives rejection");
  assert.ok(await editor.isEditable());
  assert.equal(await page.getByRole("button", { name: "Retry same message" }).count(), 0);
  await page.reload();
  await page.waitForFunction(() => document.querySelector('textarea[aria-label="Message Alpha"]')?.value === "Draft survives rejection");
  assert.ok(await editor.isEditable());
  await editor.press("End");
  await editor.press("Shift+Enter");
  await editor.press("End");
  await editor.type("Second line");
  const followUp = "Draft survives rejection\nSecond line";
  assert.equal(await editor.inputValue(), followUp);
  await editor.press("Enter");
  await page.waitForFunction(() => document.querySelectorAll(".worker-chat-owner").length === 51);
  assert.deepEqual(await turns.allTextContents(), [...texts.slice(3), followUp]);
  await page.getByText("A real fixture reply.", { exact: true }).waitFor();
  const accepted = (await read(thread)).messages.at(-1);
  assert.equal(accepted.text, followUp);
  assert.notEqual(accepted.id, rejectedId);
  await page.getByRole("button", { name: "Load earlier messages" }).click();
  await page.waitForFunction(() => document.querySelectorAll(".worker-chat-owner").length === 54);
  assert.deepEqual(await turns.allTextContents(), [...texts, followUp]);
  assert.equal(await page.getByRole("button", { name: "Load earlier messages" }).count(), 0);
  await editor.fill("After loading earlier");
  await editor.press("Enter");
  await page.waitForFunction(() => document.querySelectorAll(".worker-chat-owner").length === 55);
  assert.deepEqual(await turns.allTextContents(), [...texts, followUp, "After loading earlier"]);
  await page.waitForFunction(() => !document.querySelector('button[aria-label="Send message"]').disabled ||
    document.querySelectorAll(".worker-chat-turn .agents-job-answer").item(54)?.textContent === "A real fixture reply.");

  for (const [path, label] of [[base, "Worker"], ["/api/chief/conversations", "Chief"]]) {
    const old = crypto.randomUUID();
    const archived = crypto.randomUUID();
    await post(path, { id: old, title: `${label} oldest active` });
    await post(path, { id: archived, title: `${label} oldest archived` });
    await post(path, { id: archived, archive: true });
    for (let index = 0; index < 101; index++) {
      await post(path, { id: crypto.randomUUID(), title: `${label} active ${index}` });
      const id = crypto.randomUUID();
      await post(path, { id, title: `${label} archived ${index}` });
      await post(path, { id, archive: true });
    }
    const head = await read(path);
    const tail = await read(`${path}?before=${encodeURIComponent(head.conversationsNext)}&archivedBefore=${encodeURIComponent(head.archivedConversationsNext)}`);
    for (const [name, expected] of [["conversations", old], ["archivedConversations", archived]]) {
      assert.equal(head[name].length, 100);
      const all = [...head[name], ...tail[name]];
      assert.equal(all.length, label === "Worker" && name === "conversations" ? 104 : 102);
      assert.ok(all.some(chat => chat.id === expected));
      assert.equal(new Set(all.map(chat => chat.id)).size, all.length);
      assert.deepEqual(all, [...all].sort((a, b) => b.updatedAt - a.updatedAt || b.id.localeCompare(a.id)));
    }
    assert.equal(tail.conversationsNext, null);
    assert.equal(tail.archivedConversationsNext, null);
    assert.equal((await fetch(`${origin}${path}?before=not-a-cursor`)).status, 400);
    if (label === "Chief") {
      await page.goto(`${origin}/chief`);
      await page.getByRole("button", { name: "Chats", exact: true }).click();
      await page.getByRole("button", { name: "Load older chats" }).click();
      await page.getByRole("link", { name: `${label} oldest active`, exact: false }).waitFor();
      const chatLinks = page.locator("#chief-conversations .chief-chat-link");
      assert.deepEqual(await chatLinks.locator("strong").allTextContents(), [...head.conversations, ...tail.conversations].map(chat => chat.title));
      await page.getByRole("link", { name: `${label} oldest active`, exact: false }).click();
      await page.waitForURL(`**/chief?chat=${old}`);
      const newer = [...head.conversations, ...tail.conversations].find((_, index, chats) => chats[index + 1]?.id === old);
      await page.getByRole("button", { name: "Next conversation", exact: true }).click();
      await page.waitForURL(`**/chief?chat=${newer.id}`);
      await page.getByRole("button", { name: "Previous conversation", exact: true }).click();
      await page.waitForURL(`**/chief?chat=${old}`);
      await page.getByRole("button", { name: "Chats", exact: true }).click();
      await page.getByRole("button", { name: "Archived", exact: true }).click();
      await page.getByRole("button", { name: "Load older chats" }).click();
      await page.getByRole("link", { name: `${label} oldest archived`, exact: false }).click();
      await page.waitForURL(`**/chief?chat=${archived}`);
    } else {
      await page.goto(`${origin}/agents?bot=alpha&new=1`);
      await page.getByRole("tab", { name: "Chats" }).click();
      await page.getByRole("button", { name: "Load older chats" }).click();
      await page.locator(".agents-chat-row").getByText(`${label} oldest active`, { exact: true }).waitFor();
      const chatRows = page.locator(".agents-chat-row strong");
      assert.deepEqual(await chatRows.allTextContents(), [...head.conversations, ...tail.conversations, ...head.archivedConversations].map(chat => chat.title));
      await post(path, { id: crypto.randomUUID(), title: "New conversation during refresh" });
      await page.locator(".agents-chat-row").getByText("New conversation during refresh", { exact: true }).waitFor();
      assert.deepEqual(await chatRows.allTextContents(), ["New conversation during refresh", ...head.conversations.map(chat => chat.title),
        ...tail.conversations.map(chat => chat.title), ...head.archivedConversations.map(chat => chat.title)]);
      await page.locator(".agents-chat-row").getByText(`${label} oldest active`, { exact: true }).click();
      await page.waitForURL(`**/agents?bot=alpha&chat=${old}`);
      await page.getByRole("tab", { name: "Chats" }).click();
      await page.getByRole("button", { name: "View all chats" }).click();
      await page.getByRole("button", { name: "Load older archived chats" }).click();
      await page.locator(".agents-chat-row").getByText(`${label} oldest archived`, { exact: true }).click();
      await page.waitForURL(`**/agents?bot=alpha&chat=${archived}`);
    }
  }
  assert.deepEqual(errors, []);
  console.log("Worker conversation fixture, retry, reload, agent isolation, full transcript and chat pagination, keyboard and narrow drawer verified.");
} finally {
  await browserFixture.dispose();
}
