import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { drawing } from "./approval-demo.mjs";
import { button, editDraftRemark, notes, saved, summary } from "./approval-navigation.mjs";
import { openProject } from "./browser-navigation.mjs";
import { ownershipFixture } from "./ownership-fixture.mjs";

const { chromium } = await import(process.env.ITD_PLAYWRIGHT_MODULE || "playwright");
const f = await ownershipFixture();
let browser;
try {
  const project = f.projects[0], stage = project.stages[0], client = f.clients[0];
  const stagePath = `/api/approval-center/projects/${project.id}/stages/${stage.id}`;
  const state = (cookie = client.cookie) => f.api(stagePath, null, cookie);
  const original = await drawing("План мебели", 1);
  await f.api(`/api/projects/${project.id}/files`, {
    name: "План мебели.pdf", data: original, contentType: "application/pdf", category: "result", review: true, stageId: stage.id,
  }, f.admin, "POST", 201);
  const material = (await state()).materials[0];
  const uploadPath = f.base + `/api/approval-center/versions/${material.currentVersion.id}/attachments`;
  const textFile = (name, text) => ({ name, mimeType: "text/plain", buffer: Buffer.from(text) });
  const reference = { name: "Положение кресла.pdf", mimeType: "application/pdf", buffer: Buffer.from(original, "base64") };
  const door = textFile("Размер проёма.txt", "Чистовая ширина проёма 900 мм");
  const generalFile = textFile("Пожелания.txt", "Сверить размеры мебели с замерами");
  const maxSize = 10 * 1024 * 1024;
  const boundary = { name: "Обмеры.txt", mimeType: "text/plain", buffer: Buffer.alloc(maxSize, "a") };
  const oversized = { ...boundary, name: "Большой файл.txt", buffer: Buffer.alloc(maxSize + 1, "b") };
  const removed = textFile("Лишний файл.txt", "Выбран по ошибке");
  const pinOne = "Сдвинуть кресло к окну.", pinTwo = "Уточнить ширину проёма.", general = "Сверить размеры всей мебели.";
  const errors = [];
  browser = await chromium.launch({ executablePath: process.env.ITD_CHROMIUM || "/usr/bin/chromium", args: ["--no-sandbox"] });
  async function enter({ studio = false, mobile = false } = {}) {
    const page = await browser.newPage({
      viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 },
      isMobile: mobile, hasTouch: mobile, deviceScaleFactor: 1,
    });
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(f.base + "/cabinet");
    await page.locator("#login-email").fill(studio ? "admin@example.test" : client.email);
    await page.locator("#login-password").fill(f.password);
    await page.locator("#login-form .primary").click();
    await openProject(page, project.id, { client: !studio });
    await page.locator("#tab-review").click();
    await page.locator(".ac-sheet canvas").waitFor();
    return page;
  }
  const picker = parent => parent.getByLabel("Прикрепить файлы", { exact: true });
  const link = (parent, file) => parent.getByRole("link").filter({ hasText: file.name });
  const card = (page, body) => page.locator(".ac-notes .ac-note").filter({ has: page.getByText(body, { exact: true }) });
  async function download(page, parent, file) {
    const [received] = await Promise.all([page.waitForEvent("download"), link(parent, file).click()]);
    assert.equal(received.suggestedFilename(), file.name);
    const hash = bytes => createHash("sha256").update(bytes).digest("hex");
    assert.equal(hash(await readFile(await received.path())), hash(file.buffer));
  }
  async function screenshot(page, name) {
    if (!process.env.ITD_SCREENSHOT_DIR || process.env.ITD_NO_SCREENSHOTS) return;
    await mkdir(process.env.ITD_SCREENSHOT_DIR, { recursive: true });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(process.env.ITD_SCREENSHOT_DIR, name + ".png"), animations: "disabled" });
  }
  async function pausePost(page, path, submit, whileWaiting, fail = false) {
    const url = f.base + path, release = Promise.withResolvers();
    const intercept = async route => {
      await release.promise;
      if (fail) await route.fulfill({ status: 503, json: { error: "Временная ошибка отправки" } });
      else await route.continue();
    };
    await page.route(url, intercept);
    try {
      const [request] = await Promise.all([page.waitForRequest(url), submit()]);
      const response = page.waitForResponse(url);
      try { await whileWaiting(request.postDataJSON()); }
      finally { release.resolve(); await response; }
    } finally {
      release.resolve();
      await page.unroute(url, intercept);
    }
  }

  const desktop = await enter(), form = desktop.getByRole("dialog");
  const text = form.getByLabel("Что нужно изменить?", { exact: true });
  await button(desktop, "Нужны правки").click();
  await text.fill(pinOne);
  await picker(form).setInputFiles([reference, removed]);
  await link(form, removed).waitFor();
  await button(form, "Убрать " + removed.name).click();
  await button(form, "Поставить отметку на документе").click();
  await desktop.locator(".ac-sheet").click({ position: { x: 130, y: 120 } });
  await link(form, reference).waitFor();
  assert.equal(await text.inputValue(), pinOne);
  // An empty pin with files is not a valid new revision of the server draft.
  const savedDraft = form.getByText("Черновик сохранён", { exact: true });
  await savedDraft.waitFor();
  const firstDraft = (await state()).draft;
  assert.equal(firstDraft.entries[0].markers[0].body, pinOne);
  assert.equal(firstDraft.entries[0].markers[0].attachments[0].name, reference.name);
  await text.fill("  ");
  await form.getByText("Для файла нужен текст отметки", { exact: true }).waitFor();
  assert.equal(await text.getAttribute("aria-invalid"), "true");
  assert.ok(await button(form, "Готово и далее").isDisabled());
  await button(form, "Все замечания · 1").click();
  await button(form, "Добавить ещё одну отметку").click();
  await button(form, "Показать на листе 1").click();
  await form.locator(".ac-composer-marks summary").click();
  await button(form, "Переместить отметку · стр. 1").click();
  await button(form, "Общее замечание к материалу").click();
  await button(form, "Закрыть").click();
  await desktop.keyboard.press("Escape");
  assert.ok(await form.isVisible());
  assert.equal(await text.inputValue(), "  ");
  assert.ok(!(await savedDraft.isVisible()));
  assert.ok(!(await desktop.locator(".ac-footer .ac-save").isVisible()), "no competing 'saved' status under the drawing");
  assert.equal((await state()).draft.revision, firstDraft.revision);
  await screenshot(desktop, "pin-needs-text");
  await button(form, "Вернуть текст").click();
  assert.equal(await text.inputValue(), pinOne);
  await link(form, reference).waitFor();
  await savedDraft.waitFor();
  // Clearing both text and the last file removes the pin instead of reviving old text.
  await text.fill("");
  await button(form, "Убрать " + reference.name).click();
  await savedDraft.waitFor();
  assert.ok(!(await button(form, "Вернуть текст").isVisible()));
  assert.equal((await state()).draft.entries.flatMap(row => row.markers).length, 0);
  await button(form, "Все замечания · 0").waitFor();
  await text.fill(pinOne);
  await picker(form).setInputFiles(reference);
  await link(form, reference).waitFor();
  await button(form, "Добавить ещё одну отметку").click();
  await desktop.locator(".ac-sheet").click({ position: { x: 240, y: 155 } });
  await text.fill(pinTwo);

  // A lost receipt leaves a real uploaded file. Retrying must reuse its operation ID.
  const operations = [];
  await desktop.route(uploadPath, async route => {
    operations.push(route.request().postDataJSON().operationId);
    if (operations.length === 1) {
      const result = await route.fetch();
      assert.equal(result.status(), 201);
      await route.fulfill({ status: 503, json: { error: "Не удалось подтвердить загрузку" } });
    } else await route.continue();
  });
  await picker(form).setInputFiles(door);
  await button(form, "Повторить загрузку " + door.name).click();
  await link(form, door).waitFor();
  await desktop.unroute(uploadPath);
  assert.equal(operations.length, 2);
  assert.ok(operations[0]);
  assert.equal(operations[0], operations[1]);

  await form.locator(".ac-composer-marks summary").click();
  await button(form, "Общее замечание к материалу").click();
  await text.fill(general);
  let uploadRequests = 0;
  const countUploads = request => { if (request.url() === uploadPath) uploadRequests++; };
  desktop.on("request", countUploads);
  await picker(form).setInputFiles([generalFile, oversized, boundary]);
  await link(form, boundary).waitFor();
  await form.getByText(/Большой файл\.txt.*10 МБ/).waitFor();
  desktop.off("request", countUploads);
  assert.equal(uploadRequests, 2, "reject the oversized file in the client and keep its two valid neighbours");
  await button(form, "Убрать " + oversized.name).click();
  await button(form, "Все замечания · 3").click();
  await saved(desktop);
  const entry = (await state()).draft.entries[0];
  assert.deepEqual(entry.attachments.map(file => [file.name, file.size]), [
    [generalFile.name, generalFile.buffer.length], [boundary.name, maxSize],
  ]);
  assert.deepEqual(entry.markers.map(mark => [mark.body, ...mark.attachments.map(file => file.name)]),
    [[pinOne, reference.name], [pinTwo, door.name]]);
  const privatePath = await link(card(desktop, pinOne), reference).getAttribute("href");
  assert.equal((await f.request(privatePath, null, client.cookie)).status, 200);
  assert.ok([403, 404].includes((await f.request(privatePath, null, f.admin)).status));
  assert.equal((await state(f.admin)).materials[0].notes.length, 0);
  await desktop.context().close();

  // A separate browser session restores the server draft and cannot use the desktop's local storage.
  const phone = await enter({ mobile: true }), mobileForm = phone.getByRole("dialog");
  await notes(phone);
  for (const [body, files] of [[general, [generalFile, boundary]], [pinOne, [reference]], [pinTwo, [door]]]) {
    const remark = card(phone, body);
    for (const file of files) await link(remark, file).waitFor();
    assert.equal(await remark.getByRole("link").count(), files.length);
  }
  await editDraftRemark(phone, pinOne);
  const mobileText = mobileForm.getByLabel("Что нужно изменить?", { exact: true });
  await mobileText.fill("");
  const restore = button(mobileForm, "Вернуть текст");
  await restore.waitFor();
  await phone.setViewportSize({ width: 360, height: 510 });
  const chrome = await phone.context().newCDPSession(phone);
  await chrome.send("Page.setFontSizes", { fontSizes: { standard: 32 } });
  await phone.waitForFunction(() => {
    const form = document.querySelector(".ac-composer-dialog[open]");
    return form.clientHeight <= 510 && parseFloat(getComputedStyle(form.querySelector("textarea")).fontSize) >= 32;
  });
  await mobileText.scrollIntoViewIfNeeded();
  await screenshot(phone, "pin-needs-text-360x510-200pct");
  for (const item of [mobileText, mobileForm.locator(".ac-composer-status"), restore, button(mobileForm, "Готово и далее")]) {
    assert.ok(await item.evaluate(node => {
      const rect = node.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth + 1 && rect.top >= 0 && rect.bottom <= innerHeight + 1 &&
        [rect.top + 2, rect.bottom - 2].every(y => node.contains(document.elementFromPoint(rect.x + rect.width / 2, y)));
    }), await item.textContent());
  }
  await restore.tap();
  assert.equal(await mobileText.inputValue(), pinOne);
  await chrome.send("Page.setFontSizes", { fontSizes: { standard: 16 } });
  await phone.setViewportSize({ width: 390, height: 844 });
  await mobileForm.getByText("Черновик сохранён", { exact: true }).waitFor();
  await button(mobileForm, "Все замечания · 3").tap();
  console.log("PASS empty pin with files: navigation blocked, restore and last-file removal, 360×510 at 200% text");
  await editDraftRemark(phone, general);
  await link(mobileForm, boundary).waitFor();
  assert.ok(await mobileForm.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  await screenshot(phone, "remark-attachments-mobile");
  await button(mobileForm, "Готово и далее").tap();
  await saved(phone);
  await summary(phone);
  for (const file of [generalFile, boundary, reference, door]) await link(mobileForm, file).waitFor();
  assert.equal(await link(mobileForm, removed).count(), 0);
  await button(mobileForm, /^Отправить \d+ решени[еяй]$/).tap();
  await phone.getByText(/Пакет принят/).waitFor();
  assert.equal((await state(f.admin)).packages.length, 1);

  await notes(phone);
  const replyFile = textFile("Обивка.txt", "Выбрана светлая обивка"), replyText = "Уточнение по обивке кресла.";
  await button(card(phone, pinOne), "Дополнить").tap();
  await mobileForm.getByLabel("Пояснение").fill(replyText);
  await picker(mobileForm).setInputFiles(replyFile);
  await link(mobileForm, replyFile).waitFor();
  const replyId = Number((await link(mobileForm, replyFile).getAttribute("href")).split("/").at(-2));
  const note = (await state()).materials[0].notes.find(n => n.body === pinOne);
  const replyPath = `/api/approval-center/notes/${note.id}/events`;
  const replyDialog = phone.locator("dialog.ac-dialog[open]");
  const sendReply = () => button(mobileForm, "Сохранить в истории").tap();
  const replyPending = async payload => {
    assert.equal(payload.body, replyText);
    assert.deepEqual(payload.attachments, [{ id: replyId }]);
    assert.ok(await replyDialog.evaluate(d => d.inert), "the client cannot edit or add files while the reply is being sent");
    await phone.keyboard.press("Escape");
    assert.equal(await replyDialog.count(), 1);
  };
  await pausePost(phone, replyPath, sendReply, replyPending, true);
  await mobileForm.getByRole("alert").filter({ hasText: "Временная ошибка отправки" }).waitFor();
  assert.equal(await mobileForm.getByLabel("Пояснение").inputValue(), replyText);
  await link(mobileForm, replyFile).waitFor();
  await pausePost(phone, replyPath, sendReply, replyPending);
  await mobileForm.waitFor({ state: "detached" });
  await phone.context().close();

  await f.api(`/api/projects/${project.id}/files`, {
    name: "План освещения.pdf", data: original, contentType: "application/pdf", category: "result", review: true, stageId: stage.id,
  }, f.admin, "POST", 201);
  const clientPage = await enter();
  await notes(clientPage);
  const discussion = clientPage.locator(".ac-discussion");
  await discussion.locator("summary").click();
  const commentFile = textFile("Замеры кухни.txt", "Длина стены 3200 мм"), comment = "Прикладываю замеры кухни.";
  await discussion.getByLabel("Комментарий к версии", { exact: true }).fill(comment);
  await picker(discussion).setInputFiles(commentFile);
  await link(discussion, commentFile).waitFor();
  const commentId = Number((await link(discussion, commentFile).getAttribute("href")).split("/").at(-2));
  const commentPath = `/api/material-versions/${material.currentVersion.id}/comments`;
  const sendComment = () => button(discussion, "Отправить комментарий сейчас").click();
  await pausePost(clientPage, commentPath, sendComment, async payload => {
    assert.equal(payload.text, comment);
    assert.deepEqual(payload.attachments, [{ id: commentId }]);
    await button(clientPage, "Следующий материал").click();
    await clientPage.locator(".ac-view-heading h3").filter({ hasText: "План освещения" }).waitFor();
    await button(clientPage, "Предыдущий материал").click();
    await clientPage.locator(".ac-view-heading h3").filter({ hasText: "План мебели" }).waitFor();
    await notes(clientPage);
    assert.ok(await discussion.evaluate(d => d.inert), "the rebuilt form stays locked until the first send completes");
    assert.equal(await discussion.locator("textarea").inputValue(), comment);
  }, true);
  await clientPage.waitForFunction(() => document.querySelector(".ac-discussion")?.inert === false);
  if (!await discussion.evaluate(d => d.open)) await discussion.locator("summary").click();
  await link(discussion, commentFile).waitFor();
  assert.equal(await discussion.getByLabel("Комментарий к версии", { exact: true }).inputValue(), comment);
  await sendComment();
  await link(clientPage.locator(".ac-history-event").filter({ hasText: comment }), commentFile).waitFor();
  assert.equal(await discussion.locator("textarea").inputValue(), "");
  assert.equal(await discussion.locator(".ac-attachment-list li").count(), 0);
  const longComment = "Уточнить расположение розеток по замерам на стройке. ".repeat(100).slice(0, 4000);
  const filename = "Уточнённые размеры комнаты и расположение мебели согласно чертежу ".repeat(3).slice(0, 164);
  const measurements = Array.from({ length: 26 }, (_, i) => textFile(`${filename} ${i + 1}.txt`, "Замеры"));
  await discussion.getByLabel("Комментарий к версии", { exact: true }).fill(longComment);
  await picker(discussion).setInputFiles(measurements);
  await link(discussion, measurements.at(-1)).waitFor();
  const [manyFiles] = await Promise.all([clientPage.waitForResponse(f.base + commentPath), sendComment()]);
  assert.equal(manyFiles.status(), 200);
  const sent = (await manyFiles.json()).event;
  assert.equal(sent.body, longComment.trim());
  assert.deepEqual(sent.attachments.map(file => file.name), measurements.map(file => file.name));
  assert.deepEqual(manyFiles.request().postDataJSON().attachments, sent.attachments.map(({ id }) => ({ id })));
  assert.ok(Buffer.byteLength(JSON.stringify({ text: longComment, attachments: sent.attachments })) > 16 * 1024);
  await clientPage.context().close();

  const studio = await enter({ studio: true });
  await notes(studio);
  await download(studio, card(studio, general), generalFile);
  await download(studio, card(studio, pinOne).locator(":scope > .ac-attachment-list"), reference);
  await download(studio, card(studio, pinTwo), door);
  await download(studio, card(studio, general), boundary);
  await download(studio, card(studio, pinOne).locator(".ac-note-reply").filter({ hasText: replyText }), replyFile);
  assert.ok([403, 404].includes((await f.request(privatePath, null, f.clients[1].cookie)).status));
  await screenshot(studio, "remark-attachments-studio-desktop");
  await studio.locator(".ac-history summary").click();
  await download(studio, studio.locator(".ac-history-event").filter({ hasText: comment }), commentFile);
  await button(studio, "Загрузить исправленную версию").click();
  const correction = studio.getByRole("dialog");
  for (const [number, file] of [[1, reference], [2, door]]) {
    const remark = correction.getByRole("group", { name: `Отметка ${number} · лист 1 · v1` });
    await remark.getByText("Исходные вложения · 1", { exact: true }).click();
    await download(studio, remark, file);
  }
  assert.deepEqual(errors, []);
  console.log("PASS", browser.version(), "per-remark uploads, 10 MiB boundary, recovery after a lost receipt, private drafts restored on mobile, explicit submission, studio downloads, version comments and follow-ups");
} finally {
  await browser?.close();
  await f.close();
}
