import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { drawing } from "./approval-demo.mjs";
import { button, closeNotes, editDraftRemark, notes, saved } from "./approval-navigation.mjs";
import { openProject } from "./browser-navigation.mjs";
import { ownershipFixture } from "./ownership-fixture.mjs";

const { chromium } = await import(process.env.ITD_PLAYWRIGHT_MODULE || "playwright");
const f = await ownershipFixture();
const [project] = f.projects, [client, other] = f.clients;
const [stage] = project.stages;
const scope = `/api/approval-center/projects/${project.id}/stages/${stage.id}`;
const initialText = "Проверить отметку на первом листе";
const editedText = "Уточнить отметку после повторного входа";
const file = { name: "Замер.txt", mimeType: "text/plain", buffer: Buffer.from("Размер проверен на объекте") };
let browser;

async function login(page) {
  await page.locator("#login-email").fill(client.email);
  await page.locator("#login-password").fill(f.password);
  await page.locator("#login-form button[type=submit]").click();
}

async function openStage(page) {
  await openProject(page, project.id, { client: true });
  await page.locator("#tab-review").click();
  await page.locator(".ac-sheet canvas").waitFor();
}

async function checkDraft(page, text) {
  await page.getByText("Страница 2 из 2", { exact: true }).waitFor();
  await notes(page);
  const card = page.locator(".ac-draft-note").filter({ has: page.getByText(text, { exact: true }) });
  const link = card.getByRole("link").filter({ hasText: file.name });
  await link.waitFor();
  const response = await page.request.get(new URL(await link.getAttribute("href"), f.base).href);
  assert.equal(response.status(), 200);
  assert.deepEqual(await response.body(), file.buffer);
  const { draft, materials, packages } = await f.api(scope, null, client.cookie);
  assert.equal(packages.length, 0);
  assert.equal(draft.position.page, 2);
  assert.equal(draft.entries.length, 1);
  const [entry] = draft.entries;
  assert.equal(entry.materialId, materials[0].id);
  assert.equal(entry.versionId, materials[0].currentVersion.id);
  assert.equal(entry.markers.length, 1);
  const [mark] = entry.markers;
  assert.equal(mark.page, 1);
  assert.equal(mark.body, text);
  assert.equal(mark.attachments.length, 1);
  assert.equal(mark.attachments[0].name, file.name);
  return link.getAttribute("href");
}

try {
  await f.api(`/api/projects/${project.id}/files`, {
    name: "Обмерный план.pdf", contentType: "application/pdf", category: "result",
    review: true, stageId: stage.id, data: await drawing("Обмерный план", 2),
  }, f.admin, "POST", 201);
  browser = await chromium.launch({ executablePath: process.env.ITD_CHROMIUM });
  const errors = [];
  async function enterInNewContext() {
    const p = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    p.on("pageerror", e => errors.push(e.message));
    await p.goto(f.base + "/cabinet");
    await login(p);
    await openStage(p);
    return p;
  }
  let page = await enterInNewContext();
  await button(page, "Нужны правки").click();
  const dialog = page.getByRole("dialog");
  await button(dialog, "Поставить отметку на документе").click();
  await page.locator(".ac-sheet").click({ position: { x: 130, y: 120 } });
  await dialog.getByLabel("Что нужно изменить?", { exact: true }).fill(initialText);
  await dialog.getByLabel("Прикрепить файлы", { exact: true }).setInputFiles(file);
  await dialog.getByRole("link").filter({ hasText: file.name }).waitFor();
  await button(dialog, "Все замечания · 1").click();
  await closeNotes(page);
  await button(page, "Следующая страница").click();
  await page.getByText("Все страницы просмотрены", { exact: true }).waitFor();
  await saved(page);
  const attachment = await checkDraft(page, initialText);
  await page.reload();
  await openStage(page);
  assert.equal(await checkDraft(page, initialText), attachment);
  console.log("PASS reload restored PDF page 2 and the attachment on page 1");

  // A new browser context excludes local storage as the source of the restored draft.
  await page.context().close();
  await f.restart();
  page = await enterInNewContext();
  assert.equal(await checkDraft(page, initialText), attachment);
  for (const cookie of [other.cookie, f.admin]) {
    assert.ok([403, 404].includes((await f.request(attachment, null, cookie)).status));
  }
  console.log("PASS server restart restored the same draft and private file; both other roles were denied");

  await editDraftRemark(page, initialText);
  const session = (await page.context().cookies(f.base)).find(c => c.name === "itd_session");
  const db = new DatabaseSync(join(f.dataDir, "itd.sqlite"));
  try {
    const token = createHash("sha256").update(session.value).digest("hex");
    const result = db.prepare("UPDATE sessions SET expires=? WHERE token=? AND userId=?")
      .run(Date.now() - 1, token, client.id);
    assert.equal(result.changes, 1);
  } finally { db.close(); }
  const failedSave = page.waitForResponse(r => r.url().endsWith("/draft") && r.request().method() === "PUT");
  await page.getByRole("dialog").getByLabel("Что нужно изменить?", { exact: true }).fill(editedText);
  assert.equal((await failedSave).status(), 401);
  await page.locator("#login-view").waitFor();
  assert.equal(await page.locator('.ac-save[data-state="saved"]').isVisible(), false);
  assert.equal((await page.request.get(new URL(attachment, f.base).href)).status(), 401);
  const original = await f.api(scope, null, client.cookie);
  assert.equal(original.draft.entries[0].markers[0].body, initialText);
  await login(page);
  await openStage(page);
  await saved(page);
  assert.equal(await checkDraft(page, editedText), attachment);
  assert.deepEqual(errors, []);
  console.log("PASS expired save returned 401; re-login saved the local edit once on the same marker and file", browser.version());
} finally {
  await browser?.close();
  await f.close();
}
