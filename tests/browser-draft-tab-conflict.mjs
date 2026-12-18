import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { drawing } from "./approval-demo.mjs";
import { button, notes } from "./approval-navigation.mjs";
import { openProject } from "./browser-navigation.mjs";
import { ownershipFixture } from "./ownership-fixture.mjs";

const { chromium } = await import(process.env.ITD_PLAYWRIGHT_MODULE || "playwright");
const fixture = await ownershipFixture();
let browser;
try {
  const [project] = fixture.projects;
  const [stage] = project.stages;
  const [client] = fixture.clients;
  const scope = `/api/approval-center/projects/${project.id}/stages/${stage.id}`;
  const state = () => fixture.api(scope, null, client.cookie);
  const freshText = "Приподнять светильник над столом.";
  const localText = "Добавить размер от стены до стола.";
  const file = (name, text) => ({ name, mimeType: "text/plain", buffer: Buffer.from(text) });
  const freshFile = file("Высота.txt", "Высота 1 800 мм");
  const localFile = file("Отступ.txt", "Отступ 180 мм");

  await fixture.api(`/api/projects/${project.id}/files`, {
    name: "План освещения.pdf", category: "result", stageId: stage.id, review: true,
    contentType: "application/pdf", data: await drawing("План освещения", 1),
  }, fixture.admin, "POST", 201);
  browser = await chromium.launch({ executablePath: process.env.ITD_CHROMIUM });
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const stale = await context.newPage();
  await stale.goto(fixture.base + "/cabinet");
  await stale.locator("#login-email").fill(client.email);
  await stale.locator("#login-password").fill(fixture.password);
  await stale.locator("#login-form button[type=submit]").click();

  async function editor(page) {
    await openProject(page, project.id, { client: true });
    await page.locator("#tab-review").click();
    await page.getByText("Все страницы просмотрены", { exact: true }).waitFor();
    await button(page, "Нужны правки").click();
    return page.getByRole("dialog");
  }
  const staleForm = await editor(stale);
  const fresh = await context.newPage();
  await fresh.goto(fixture.base + "/cabinet");
  const freshForm = await editor(fresh);

  function waitForDraft(page, status, expectedText) {
    return page.waitForResponse(response => {
      const request = response.request();
      if (request.method() !== "PUT" || response.url() !== fixture.base + scope + "/draft") return false;
      const entry = request.postDataJSON().entries?.[0];
      return response.status() === status && entry?.comment === expectedText && entry.attachments?.length === 1;
    });
  }
  async function edit(page, form, text, attachment, status) {
    const saved = waitForDraft(page, status, text);
    await form.getByLabel("Что нужно изменить?", { exact: true }).fill(text);
    await form.getByLabel("Прикрепить файлы").setInputFiles(attachment);
    await form.getByRole("link").filter({ hasText: attachment.name }).waitFor();
    await saved;
  }
  async function checkDownload(page, container, attachment) {
    const link = container.getByRole("link").filter({ hasText: attachment.name });
    const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
    assert.equal(download.suggestedFilename(), attachment.name);
    assert.deepEqual(await readFile(await download.path()), attachment.buffer);
  }
  await edit(fresh, freshForm, freshText, freshFile, 200);
  const original = await state();
  assert.equal(original.draft.entries[0].comment, freshText);
  assert.deepEqual(original.draft.entries[0].attachments.map(a => a.name), [freshFile.name]);
  await edit(stale, staleForm, localText, localFile, 409);
  assert.equal(await staleForm.getByLabel("Что нужно изменить?", { exact: true }).inputValue(), localText);
  await checkDownload(stale, staleForm, localFile);
  await button(staleForm, "Закрыть").click();
  await button(stale, "Разобрать конфликт").click();
  const recovery = stale.getByRole("dialog", { name: "Восстановление черновика" });
  const serialized = await recovery.getByLabel("Сохранённый черновик для копирования").inputValue();
  const local = JSON.parse(serialized).entries[0];
  assert.equal(local.comment, localText);
  assert.deepEqual(local.attachments.map(a => a.name), [localFile.name]);
  const afterConflict = await state();
  assert.deepEqual(afterConflict.draft.entries, original.draft.entries);
  assert.equal(afterConflict.draft.revision, original.draft.revision);
  assert.equal(afterConflict.packages.length, 0);
  if (process.env.ITD_SCREENSHOT_DIR) {
    await mkdir(process.env.ITD_SCREENSHOT_DIR, { recursive: true });
    await stale.screenshot({ path: join(process.env.ITD_SCREENSHOT_DIR, "two-tabs-conflict.png") });
  }
  stale.once("dialog", dialog => dialog.accept());
  await button(recovery, "Загрузить серверный черновик").click();
  await recovery.waitFor({ state: "hidden" });
  await notes(stale);
  const freshCard = stale.locator(".ac-rail .ac-draft-note").filter({ hasText: freshText });
  await checkDownload(stale, freshCard, freshFile);
  assert.equal(await stale.locator(".ac-rail").getByText(localText, { exact: true }).count(), 0);
  console.log("PASS", browser.version(), "Two same-session tabs: stale edit rejected, local text and attachment recoverable, server text and exact attachment restored.");
} finally {
  await browser?.close();
  await fixture.close();
}
