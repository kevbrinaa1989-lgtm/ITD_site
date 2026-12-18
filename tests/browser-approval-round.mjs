import { action, notes, queue, saved, summary } from "./approval-navigation.mjs";
import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { ownershipFixture } from "./ownership-fixture.mjs";
import { fixtures } from "./preview-fixtures.mjs";
import { drawing } from "./approval-demo.mjs";
import { openProject } from "./browser-navigation.mjs";

const { chromium } = await import(process.env.ITD_PLAYWRIGHT_MODULE || "playwright");
const f = await ownershipFixture();
let browser;
try {
  const project = f.projects[0];
  const stage = project.stages[0];
  const scope = `/api/approval-center/projects/${project.id}/stages/${stage.id}`;
  const state = () => f.api(scope, null, f.clients[0].cookie);
  const [, mimeType, bytes] = fixtures[0];
  const ids = [];
  for (let i = 1; i <= 40; i++) {
    const title = `План освещения ${i}`;
    const document = i > 35
      ? { name: title + ".pdf", contentType: "application/pdf", data: await drawing(title, 1) }
      : { name: `План-${i}.png`, contentType: mimeType, data: bytes.toString("base64") };
    const file = await f.api(`/api/projects/${project.id}/files`, {
      ...document, category: "result", stageId: stage.id, review: true,
    }, f.admin, "POST", 201);
    ids.push(file.review.materialId);
  }
  browser = await chromium.launch({
    executablePath: process.env.ITD_CHROMIUM || "/usr/bin/chromium", args: ["--no-sandbox"],
  });
  const button = (root, name) => root.getByRole("button", { name, exact: true });
  async function openCenter(page, client) {
    await openProject(page, project.id, { client });
    await page.locator("#tab-review").click();
    await page.locator(".ac-work:not([inert])").waitFor();
  }
  async function login(client, mobile = false) {
    const context = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
      isMobile: mobile, hasTouch: mobile });
    const page = await context.newPage();
    page.on("dialog", (dialog) => dialog.accept());
    await page.goto(f.base + "/cabinet");
    await page.locator("#login-email").fill(client ? f.clients[0].email : "admin@example.test");
    await page.locator("#login-password").fill(f.password);
    await page.locator("#login-form .primary").click();
    await openCenter(page, client);
    return page;
  }
  const row = (page, id) => page.locator(`.ac-material[data-material-id="${id}"]`);
  async function capture(page, name) {
    if (!process.env.ITD_SCREENSHOT_DIR || process.env.ITD_NO_SCREENSHOTS) return;
    await mkdir(process.env.ITD_SCREENSHOT_DIR, { recursive: true });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(process.env.ITD_SCREENSHOT_DIR, name + ".png"), animations: "disabled" });
  }
  async function view(page, id) {
    await queue(page);
    await row(page, id).locator(".ac-material-open").click();
    await page.locator(".ac-sheet :is(img, canvas)").waitFor();
  }
  const client = await login(true);
  await button(client, "Выбрать").click();
  for (const id of ids.slice(0, 35)) {
    await view(client, id);
    await client.getByText("Все страницы просмотрены", { exact: true }).waitFor();
    await row(client, id).getByRole("checkbox").check();
  }
  await button(client, "Согласовать выбранные · 35").click();
  await button(client.getByRole("dialog"), "Подготовить решения").click();
  const returned = ids.slice(35);
  const attachmentName = id => `Размер светильника ${id}.txt`;
  for (const id of returned) {
    await view(client, id);
    await button(client, "Нужны правки").click();
    const form = client.getByRole("dialog");
    await form.getByLabel("Что нужно изменить?", { exact: true }).fill(`Сместить светильник на плане ${id}`);
    await form.getByLabel("Прикрепить файлы").setInputFiles({
      name: attachmentName(id), mimeType: "text/plain", buffer: Buffer.from(`План ${id}: отступ 250 мм.`),
    });
    await form.getByRole("link").filter({ hasText: attachmentName(id) }).waitFor();
    await button(form, "Поставить отметку на документе").click();
    const sheet = client.locator(".ac-sheet");
    const box = await sheet.boundingBox();
    await sheet.click({ position: { x: box.width * .38, y: box.height * .4 } });
    await button(form, "Готово и далее").click();
    await saved(client);
  }
  await saved(client);
  await client.reload();
  await client.locator(".ac-work:not([inert])").waitFor();
  await button(client, "К отправке · 40").waitFor();
  const before = await state();
  const prepared = before.draft.entries;
  assert.equal(prepared.length, 40);
  const names = new Map(before.materials.map(m => [m.id, m.currentVersion.file.name]));
  async function submit(page, approved, changes, round) {
    await summary(page);
    await page.getByText(`К согласованию · ${approved} На доработку · ${changes}`, { exact: true }).waitFor();
    const dialog = page.getByRole("dialog");
    const send = button(dialog, `Отправить ${approved + changes} решений`);
    if (round === 1) {
      await dialog.getByText("Материалов · 40 Вложений · 5", { exact: true }).waitFor();
      for (const decision of ["changes_requested", "approved"]) {
        const group = dialog.locator(`.ac-package-section[data-decision="${decision}"]`);
        const titles = await group.locator(".ac-package-list > article > div > strong").allTextContents();
        const expected = prepared.filter(e => e.decision === decision)
          .map(e => names.get(e.materialId).replace(/\.[^.]+$/, "") + " · v1");
        assert.deepEqual(titles.sort(), expected.sort());
      }
      for (const id of returned) {
        const row = dialog.locator(".ac-package-list article").filter({ hasText: `План освещения ${id} · v1` });
        await row.getByText(`Отметка 1 · стр. 1 · Сместить светильник на плане ${id}`, { exact: true }).waitFor();
        await row.getByRole("link", { name: "Скачать " + attachmentName(id), exact: true }).waitFor();
        if (process.env.ITD_SCREENSHOT_DIR && !process.env.ITD_NO_SCREENSHOTS) {
          await row.locator(".ac-thumbnail canvas").waitFor();
        }
      }
      await capture(page, "05-client-package-40");
      // The server commits the first request, but the client loses the receipt.
      await page.route(f.base + scope + "/submit", async route => {
        const committed = await route.fetch();
        assert.equal(committed.status(), 200);
        await route.abort();
      }, { times: 1 });
      await send.click();
      await dialog.getByRole("alert").filter({ hasText: /Подтверждение не получено/ }).waitFor();
      assert.equal((await state()).packages.length, 1);
    }
    const [receipt] = await Promise.all([page.waitForResponse(f.base + scope + "/submit"), send.click()]);
    if (round === 1) assert.equal((await receipt.json()).replayed, true);
    await page.getByText(new RegExp(`Пакет принят.*раунд ${round}\\.`)).waitFor();
  }
  await submit(client, 35, 5, 1);
  const first = await state();
  assert.equal(first.packages.length, 1);
  assert.deepEqual(f.rows("SELECT type, COUNT(*) AS n FROM review_events WHERE type IN ('approved','changes_requested','package_submitted') GROUP BY type ORDER BY type"),
    [{ type: "approved", n: 35 }, { type: "changes_requested", n: 5 }, { type: "package_submitted", n: 1 }]);
  const path = "/api/approval-center/packages/" + first.packages[0].id;
  const submitted = await f.api(path, null, f.clients[0].cookie);
  const packet = await f.api(path, null, f.admin);
  assert.deepEqual(packet, submitted);
  assert.equal(packet.materials.length, 40);
  for (const entry of prepared) {
    const item = packet.materials.find(m => m.materialId === entry.materialId);
    assert.equal(item.versionId, entry.versionId);
    assert.equal(item.fileName, names.get(entry.materialId));
    assert.equal(item.decision, entry.decision);
    assert.equal(item.comment, entry.comment);
    assert.deepEqual(item.markers, entry.markers.map((mark, i) => ({ ...mark, number: i + 1 })));
  }
  console.log("PASS replay after lost receipt: 1 package, 35 approved, 5 returns. Draft and studio receipt match by each material, version, file, decision, comment, pin position and attachment.");
  assert.equal(first.materials.filter(m => m.currentVersion.status === "approved").length, 35);
  assert.equal(first.materials.filter(m => m.currentVersion.status === "changes_requested").length, 5);
  assert.ok(first.stage.blockers.length);
  const designer = await login(false);
  await button(designer, "Ведомости").click();
  await designer.getByRole("dialog").getByRole("button", { name: /Ведомость №/ }).click();
  const received = designer.locator("dialog.ac-received-dialog");
  await received.getByText("Решений получено · 40 из 40", { exact: true }).waitFor();
  await received.locator(".ac-sheet canvas").waitFor();
  await received.locator(".ac-pin").waitFor();
  await capture(designer, "06-designer-package-40");
  for (const [tab, group] of [["Согласовано · 35", ids.slice(0, 35)], ["На доработку · 5", returned]]) {
    await button(received, tab).click();
    const options = await received.getByLabel("Материал в пакете").locator("option")
      .evaluateAll(rows => rows.map(row => [Number(row.value), row.textContent]));
    assert.deepEqual(options, group.map(id => [id, names.get(id)]));
  }
  for (const id of returned) {
    await received.getByLabel("Материал в пакете").selectOption(String(id));
    const pin = received.locator(".ac-received-notes .ac-note").filter({ hasText: `Сместить светильник на плане ${id}` });
    await pin.getByText("Метка 1 · Лист 1 · v1", { exact: true }).waitFor();
    const attachment = pin.getByRole("link").filter({ hasText: attachmentName(id) });
    const [download] = await Promise.all([designer.waitForEvent("download"), attachment.click()]);
    assert.equal(download.suggestedFilename(), attachmentName(id));
    assert.equal(await readFile(await download.path(), "utf8"), `План ${id}: отступ 250 мм.`);
  }
  const firstPdf = received.getByRole("link", { name: "Скачать ведомость в PDF" });
  const firstPdfUrl = new URL(await firstPdf.getAttribute("href"), f.base).href;
  await designer.route(firstPdfUrl, route => route.fulfill({ status: 503, body: "Temporary rendering error" }), { times: 1 });
  await firstPdf.click();
  await received.getByText(/^Не удалось получить PDF/).waitFor();
  const firstText = await statementText(designer);
  assert.equal((await state()).packages.length, 1, "Повтор скачивания не должен повторять отправку пакета");
  assert.ok(firstText.includes("Раунд 1"));
  assert.ok(firstText.includes("Согласовано: 35 · На доработку: 5"));
  for (const id of returned) assert.ok(firstText.includes(attachmentName(id)), `Missing PDF attachment for material ${id}`);
  await button(received, "Закрыть").click();
  for (const id of returned) {
    await view(designer, id);
    await notes(designer);
    await button(designer, "Загрузить исправленную версию").click();
    const report = designer.getByRole("dialog");
    await report.getByRole("radio", { name: "Исправлено", exact: true }).check();
    await report.getByLabel("Что исправлено", { exact: true }).fill("Светильник смещён по отметке клиента");
    const replacement = { name: `План освещения ${id}-v2.pdf`, mimeType: "application/pdf",
      buffer: Buffer.from(await drawing(`План освещения ${id}`, 1, true, 1), "base64") };
    await report.locator("input[type=file]").setInputFiles(replacement);
    await button(report, /^Отправить версию \d+ клиенту · .+$/).click();
    await report.waitFor({ state: "hidden" });
    await designer.getByText(/Версия 2 отправлена клиенту\./).waitFor();
  }
  const revised = (await state()).materials.filter(m => returned.includes(m.id));
  assert.ok(revised.every(m => m.currentVersion.versionNumber === 2 && m.notes[0].status === "fixed"));
  const phone = await login(true, true);
  for (const id of returned) {
    await view(phone, id);
    await phone.getByText("Все страницы просмотрены", { exact: true }).waitFor();
    await notes(phone);
    await button(phone, "Проверить исправление · версия 2").waitFor();
    await button(phone, "Исходное замечание · версия 1").waitFor();
    await button(phone, "Подтвердить исправление").click();
    const confirmation = phone.getByRole("dialog");
    if (id !== ids.at(-1)) await confirmation.getByLabel("Пояснение").fill("Исправление проверено");
    await button(confirmation, "Сохранить в истории").click();
    await confirmation.waitFor({ state: "hidden" });
    await phone.locator(".ac-rail").waitFor({ state: "hidden" });
    const current = (await state()).materials.find(m => m.id === id);
    assert.equal(current.notes[0].status, "confirmed");
    assert.equal(current.versions.at(-1).confirmedView, false);
    assert.equal(current.currentVersion.status, "pending_approval");
    const approve = phone.locator(".ac-footer .ac-approve:enabled");
    await approve.waitFor();
    if (id === ids.at(-1) && process.env.ITD_SCREENSHOT_DIR && !process.env.ITD_NO_SCREENSHOTS) {
      await phone.locator(".ac-sheet canvas").waitFor();
      await saved(phone);
      await capture(phone, "replacement-ready-mobile");
    }
    await approve.click();
    await saved(phone);
  }
  await submit(phone, 5, 0, 2);
  await phone.context().close();
  const second = await state();
  assert.deepEqual(second.packages.map(p => p.roundNumber), [2, 1]);
  assert.ok(second.materials.every(m => m.currentVersion.status === "approved"));
  assert.equal(second.stage.approved, false);
  await action(client, "Обновить данные");
  await action(client, "История и ведомости");
  const history = client.getByRole("dialog");
  await history.getByRole("button", { name: new RegExp(`Ведомость №${second.packages[0].id}\\b`) }).click();
  const secondText = await statementText(client);
  assert.ok(secondText.includes("Раунд 2"));
  assert.ok(secondText.includes("Согласовано: 5 · На доработку: 0"));
  assert.equal(secondText.match(/Замечание №1, v1, стр\. 1/g)?.length, 5);
  assert.equal(secondText.match(/v2: Исправлено дизайнером/g)?.length, 5);
  for (const phrase of ["[Подтверждено клиентом]", ": Открыто —", ": Исправлено дизайнером —", ": Подтверждено клиентом —"])
    assert.ok(secondText.includes(phrase), `Missing from the printed statement: ${phrase}`);
  assert.doesNotMatch(secondText, /\b(?:open|fixed|confirmed|reopened|reply)\b/);
  async function statementText(page) {
    const link = page.getByRole("dialog").getByRole("link", { name: "Скачать ведомость в PDF" });
    const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
    const pdfBytes = await readFile(await download.path());
    assert.ok((await PDFDocument.load(pdfBytes)).getPageCount() >= 1);
    return page.evaluate(async bytes => {
      const pdfjs = await import("/vendor/pdfjs/pdf.mjs");
      pdfjs.GlobalWorkerOptions.workerSrc = "/vendor/pdfjs/pdf.worker.mjs";
      const task = pdfjs.getDocument({ data: Uint8Array.from(bytes) });
      try {
        const doc = await task.promise, parts = [];
        for (let number = 1; number <= doc.numPages; number++) {
          const sheet = await doc.getPage(number);
          parts.push(...(await sheet.getTextContent()).items.map(item => item.str));
        }
        return parts.join(" ").replace(/\s+/g, " ");
      } finally {
        await task.destroy();
      }
    }, Array.from(pdfBytes));
  }
  await button(client.getByRole("dialog"), "Закрыть").click();
  await action(client, "Готовность этапа");
  const stageEvents = () => f.rows("SELECT COUNT(*) AS count FROM approval_stage_events WHERE stageId=?", stage.id)[0].count;
  const beforeAcceptance = stageEvents();
  await button(client.getByRole("dialog"), "Подтверждаю согласование этапа").evaluate(b => { b.click(); b.click(); });
  const accepted = client.locator(".ac-stage-approved").filter({ hasText: "Этап согласован отдельным действием" });
  await accepted.waitFor();
  assert.equal((await state()).stage.approved, true);
  await action(client, "Обновить данные");
  await view(client, ids[0]);
  await accepted.waitFor();
  await action(client, "Готовность этапа");
  const stageDialog = client.getByRole("dialog");
  await stageDialog.getByText("Этап уже согласован или завершён.", { exact:true }).waitFor();
  assert.equal(await button(stageDialog, "Подтверждаю согласование этапа").count(), 0);
  assert.equal(stageEvents(), beforeAcceptance + 1);
  console.log("PASS", browser.version(), "40 materials, 35 bulk approvals, 5 marked returns and attachments downloaded by the studio, 5 corrected versions and confirmations, 2 PDF statements and separate stage acceptance without a duplicate event");
} finally {
  await browser?.close();
  await f.close();
}
