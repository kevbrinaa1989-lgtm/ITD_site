import assert from "node:assert/strict";
import { maxUploadBytes } from "../upload-limits.mjs";
import { button, notes } from "./approval-navigation.mjs";
import { openProject } from "./browser-navigation.mjs";
import { ownershipFixture } from "./ownership-fixture.mjs";
import { fixtures } from "./preview-fixtures.mjs";

const { chromium } = await import(process.env.ITD_PLAYWRIGHT_MODULE || "playwright");
const f = await ownershipFixture();
let browser;
try {
  const project = f.projects[0], stage = project.stages[0];
  const url = `/api/projects/${project.id}/files`;
  const [, contentType, bytes] = fixtures[0];
  const image = { contentType, data: bytes.toString("base64"), category: "result", stageId: stage.id };
  const v1 = (await f.api(url, { ...image, name: "План.png", review: true }, f.admin, "POST", 201)).review;
  const question = "Какая ширина двери на первом плане?";
  await f.api(`/api/material-versions/${v1.versionId}/comments`, { text: question }, f.clients[0].cookie, "POST");
  const v2 = (await f.api(url, { ...image, name: "План 2.png", materialId: v1.materialId, expectedVersionId: v1.versionId },
    f.admin, "POST", 201)).review;

  browser = await chromium.launch({ executablePath: process.env.ITD_CHROMIUM || "/usr/bin/chromium", args: ["--no-sandbox"] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(f.base + "/cabinet");
  await page.locator("#login-email").fill("admin@example.test");
  await page.locator("#login-password").fill(f.password);
  await page.locator("#login-form .primary").click();
  await openProject(page, project.id);
  await button(page, "Открыть обсуждение").click();
  const discussion = page.locator(".ac-discussion[open]");
  await discussion.getByText(question, { exact: true }).waitFor();
  assert.equal(await page.getByLabel("Версия", { exact: true }).inputValue(), String(v1.versionId));
  for (const action of ["Загрузить исправленную версию", "Отменить согласование версии", "Согласовать и далее"]) {
    assert.equal(await button(page, action).count(), 0);
  }
  const answer = "На первом плане ширина двери 900 мм.";
  await discussion.getByLabel("Комментарий к версии", { exact: true }).fill(answer);
  await button(discussion, "Отправить комментарий сейчас").click();
  await page.locator(".ac-history").getByText(answer, { exact: true }).waitFor();
  const detail = await f.api(`/api/materials/${v1.materialId}`, null, f.clients[0].cookie);
  assert.equal(detail.material.currentVersion.id, v2.versionId);
  assert.deepEqual(detail.events.filter(e => e.body === answer).map(e => [e.versionId, e.type]), [[v1.versionId, "admin_reply"]]);
  const dashboard = await f.api("/api/admin/workspace", null, f.admin);
  assert.ok(!dashboard.attention.some(x => x.versionId === v1.versionId && x.reasons.includes("unanswered_comment")));

  await button(page, "К текущей версии").click();
  await notes(page);
  await button(page, "Загрузить исправленную версию").click();
  const dialog = page.getByRole("dialog"), picker = dialog.getByLabel("Файл новой версии");
  const description = "Уточнена ширина двери на плане.";
  await dialog.getByLabel("Что изменено").fill(description);
  await page.evaluate(() => {
    window.largeFileReads = 0;
    const read = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function () {
      if (this.name === "Слишком большой.png") window.largeFileReads++;
      return read.call(this);
    };
  });
  await picker.setInputFiles({ name: "Слишком большой.png", mimeType: contentType, buffer: Buffer.alloc(maxUploadBytes + 1) });
  await dialog.getByText(/слишком большой.*до 10 МБ/).waitFor();
  assert.equal(await picker.evaluate(el => el.files.length), 0);
  assert.equal(await dialog.locator(".ac-version-preview").isVisible(), false);
  assert.equal(await page.evaluate(() => window.largeFileReads), 0);
  assert.equal(await dialog.getByLabel("Что изменено").inputValue(), description);
  await picker.setInputFiles({ name: "Уточнение.png", mimeType: contentType, buffer: bytes });
  await dialog.locator(".ac-version-preview img").waitFor();
  await button(dialog, /^Отправить версию 3 клиенту · .+$/).click();
  await dialog.waitFor({ state: "hidden" });
  const updated = await f.api(`/api/materials/${v1.materialId}`, null, f.admin);
  assert.equal(updated.material.currentVersion.versionNumber, 3);
  assert.deepEqual(errors, []);
  console.log("PASS archive discussion resolved on v1, current v2 preserved, oversized file rejected before read, replacement v3 sent");
} finally {
  await browser?.close();
  await f.close();
}
