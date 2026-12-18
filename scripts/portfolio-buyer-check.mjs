import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export async function verifyBuyer(page, storeUrl, command, read) {
  const initial = new Set((await read()).orders.map((o) => o.id));
  await page.goto(new URL("/audit", storeUrl).href);
  const click = async (name) => {
    await Promise.all([page.waitForNavigation(), page.getByRole("button", { name, exact: true }).click()]);
  };
  await page.getByLabel("Allow a reply", { exact: false }).check();
  await click("Request quote");
  await page.getByText("Awaiting approval").waitFor();
  const { id: orderId, termsHash } = (await read()).orders.find((o) => !initial.has(o.id));
  await command({ action: "approve", orderId, termsHash });
  await page.reload();
  await page.getByLabel("I authorise", { exact: false }).check();
  await click("Accept quote");
  const current = async () => (await read()).orders.find((o) => o.id === orderId);
  const [{ reference, amountCents }] = (await current()).stages;
  await page.getByText(reference).waitFor();
  const credit = { action: "settle", orderId, reference, amountCents, creditId: randomUUID() };
  await command(credit);
  await command(credit);
  assert.equal((await current()).settledCents, amountCents);
  await command({ action: "release", orderId, reference });
  await page.reload();
  await page.getByText(/BOX +A\$5\.00/).waitFor();
  await click("Accept delivery");
  await page.getByRole("heading", { name: "Delivery accepted" }).waitFor();
  assert.equal((await current()).accepted, true);
  return current();
}
