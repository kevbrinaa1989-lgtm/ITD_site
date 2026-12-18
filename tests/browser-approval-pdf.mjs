import { action, button, notes, saved, summary } from "./approval-navigation.mjs";
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { PDFDocument, rgb } from "pdf-lib";
import { ownershipFixture } from "./ownership-fixture.mjs";
import { drawing } from "./approval-demo.mjs";
import { openGlobal, openProject } from "./browser-navigation.mjs";
const { chromium, webkit } = await import(
  process.env.ITD_PLAYWRIGHT_MODULE || "playwright"
);
const f = await ownershipFixture();
let browser;
try {
  const p = f.projects[0],
    stage = p.stages[0],
    scope = `/api/approval-center/projects/${p.id}/stages/${stage.id}`;
  const sheetName = "План перегородок";
  async function planFile(sheets, corrected = false) {
    const pdf = await PDFDocument.create();
    for (const [index, title] of sheets.entries()) {
      const original = await PDFDocument.load(await drawing(title, sheets.length));
      const [sheet] = await pdf.copyPages(original, [index]);
      if (corrected && title === sheetName) {
        const line = (x, y, endX, endY) => sheet.drawLine({
          start: { x, y }, end: { x: endX, y: endY }, thickness: 1, color: rgb(0.25, 0.30, 0.25),
        });
        line(236, 190, 267, 190);
        line(236, 186, 236, 194);
        line(267, 186, 267, 194);
        sheet.drawText("1 000", { x: 240, y: 193, size: 8 });
      }
      pdf.addPage(sheet);
    }
    return Buffer.from(await pdf.save()).toString("base64");
  }
  const original = await f.api(
    `/api/projects/${p.id}/files`,
    {
      name: "Планировка квартиры.pdf",
      contentType: "application/pdf",
      category: "result",
      stageId: stage.id,
      review: true,
      data: await planFile(["План помещений", sheetName]),
    },
    f.admin,
    "POST",
    201,
  );
  browser =
    process.env.ITD_BROWSER === "webkit"
      ? await webkit.launch()
      : await chromium.launch({
          executablePath: process.env.ITD_CHROMIUM || "/usr/bin/chromium",
          headless: true,
          args: ["--no-sandbox"],
        });
  const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
    }),
    page = await context.newPage(),
    errors = [];
  const clientState = () => f.api(scope, null, f.clients[0].cookie);
  const capture = async (name) => {
    if (!process.env.ITD_SCREENSHOT_DIR || process.env.ITD_NO_SCREENSHOTS) return;
    await mkdir(process.env.ITD_SCREENSHOT_DIR, { recursive: true });
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(process.env.ITD_SCREENSHOT_DIR, name + ".png"), animations: "disabled" });
  };
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(f.base + "/cabinet");
  await page.locator("#login-email").fill("client0@example.test");
  await page.locator("#login-password").fill(f.password);
  await page.locator("#login-form .primary").click();
  await openProject(page, p.id, { client: true });
  await page.locator("#tab-review").click();
  await page.locator(".ac-sheet canvas").waitFor();
  await page
    .getByRole("button", { name: "Согласовать и далее", exact: true })
    .click();
  await page.getByText("Версия 1. Просмотрено 1 из 2. Осталось 1. Откройте лист 2.", { exact: true }).waitFor();
  await button(page, "Нужны правки").click();
  await button(page.getByRole("dialog"), "Поставить отметку на документе").click();
  // Between selecting a new page and painting it, the old sheet must not accept pins.
  await page
    .getByRole("button", { name: "Следующая страница", exact: true })
    .evaluate((next) => {
      next.click();
      document.querySelector(".ac-sheet").click();
    });
  assert.equal(await page.getByRole("dialog").count(), 0);
  await page.getByText("Страница 2 из 2", { exact: true }).waitFor();
  // The page number changes immediately. Measure the new sheet after it has painted and registered.
  await page.getByText("Все страницы просмотрены", { exact: true }).waitFor();
  const box = await page.locator(".ac-sheet").boundingBox();
  await page
    .locator(".ac-sheet")
    .click({ position: { x: box.width * 0.25, y: box.height * 0.7 } });
  await page
    .getByRole("dialog")
    .getByLabel("Что нужно изменить?", { exact: true })
    .fill("Укажите ширину прохода между кухней и гостиной на плане перегородок.");
  await button(page.getByRole("dialog"), "Готово и далее").click();
  await saved(page);
  let state = await clientState(),
    marker = state.draft.entries[0].markers[0];
  assert.equal(marker.page, 2);
  assert.ok(Math.abs(marker.x - 0.25) < 0.02);
  assert.ok(Math.abs(marker.y - 0.7) < 0.02);
  await page
    .locator(".ac-view-tools")
    .getByRole("button", { name: "Увеличить масштаб", exact: true })
    .click();
  const rect = await page.locator(".ac-sheet").boundingBox(),
    pin = await page.locator(".ac-pin").boundingBox();
  assert.ok(
    Math.abs((pin.x + pin.width / 2 - rect.x) / rect.width - marker.x) < 0.01,
  );
  await page.getByLabel("Перейти на страницу").selectOption("1");
  await notes(page);
  await button(page, "Добавить ещё одну отметку").click();
  await page.locator(".ac-sheet").click({ position: { x: rect.width * 0.6, y: rect.height * 0.4 } });
  await page.getByRole("dialog").getByLabel("Что нужно изменить?").fill("Подпишите дверной проём в спальне.");
  await button(page.getByRole("dialog"), "Готово и далее").click();
  await saved(page);
  await summary(page);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /^Отправить \d+ решени[еяй]$/, exact: true })
    .click();
  await page.getByText(/Пакет принят/).waitFor();
  state = await clientState();
  const [note, otherNote] = state.materials[0].notes;
  assert.deepEqual([note.page, otherNote.page], [2, 1]);
  assert.deepEqual(state.materials[0].versions[0].viewedPageNumbers, [1, 2]);
  await openGlobal(page, "client-review");
  const fixedText = "План перегородок теперь на третьем листе. Добавлен размер прохода 1 000 мм.";
  const replacement = await planFile(["План мебели", "План помещений", sheetName], true);
  const newer = await f.api(
    `/api/projects/${p.id}/files`,
    {
      name: "Планировка квартиры · редакция 2.pdf",
      contentType: "application/pdf",
      category: "result",
      stageId: stage.id,
      materialId: original.review.materialId,
      expectedVersionId: original.review.versionId,
      data: replacement,
      correctionReport: {
        description: "Добавлен план мебели, уточнены размеры и подписи.",
        resolutions: [
          { noteId: note.id, fixed: true, explanation: fixedText },
          { noteId: otherNote.id, fixed: true, explanation: "Уточнена подпись к проёму." },
        ],
      },
    },
    f.admin,
    "POST",
    201,
  );
  const v2 = newer.review.versionId;
  const seen = async (id) => (await clientState()).materials[0].versions.find(v => v.id === id).viewedPageNumbers;
  await page.reload();
  await openGlobal(page, "client-review");
  const decisions = page.locator("#client-review-panel");
  await button(decisions, "История").click();
  await button(decisions.locator(`[data-version-id="${original.review.versionId}"]`), "Исходное замечание · версия 1").click();
  const card = page.locator(`#ac-note-${note.id}`), otherCard = page.locator(`#ac-note-${otherNote.id}`);
  const check = button(card, "Проверить исправление · версия 2");
  const confirm = button(card, "Подтвердить исправление");
  await button(card, "Исходное замечание · версия 1").click();
  await page.locator(".ac-sheet .ac-pin.is-located").click();
  await page.getByText(/Историческая версия — только просмотр/).waitFor();
  await card.getByText(fixedText, { exact: true }).waitFor();
  assert.equal(await confirm.count(), 0);
  assert.equal(await page.locator(".ac-note-actions button").count(), 0);
  assert.deepEqual(await seen(v2), []);
  await page.getByTitle("Вернуть исходный масштаб").click();
  await page.locator(".ac-rail-body").evaluate(el => { el.scrollTop = 0; });
  await saved(page);
  await capture("archive-read-only");

  // A PDF that fails to open contributes no pages, even when its thumbnail is already visible.
  const previewUrl = "**/api/files/" + newer.id + "/preview";
  await page.route(previewUrl, route => route.fulfill({ status: 200, contentType: "application/pdf", body: "" }));
  await check.click();
  await card.getByText(/Не удалось отобразить исправленный файл/).waitFor();
  assert.ok(await confirm.isDisabled());
  assert.deepEqual(await seen(v2), []);
  await page.unroute(previewUrl);
  await check.click();
  await card.getByText(/Просмотрено 1 из 3/).waitFor();
  assert.ok(await confirm.isDisabled());
  assert.deepEqual(await seen(v2), [1]);
  assert.equal(await page.locator(".ac-sheet .ac-pin").count(), 0);

  const viewUrl = "**/versions/" + v2 + "/view";
  await page.route(viewUrl, route => route.request().postDataJSON().page === 3
    ? route.fulfill({ status: 503, json: { error: "Не удалось сохранить просмотр" } }) : route.continue());
  await page.getByLabel("Перейти на страницу").selectOption("3");
  await card.getByText(/Не удалось сохранить просмотр версии 2/).waitFor();
  assert.ok(await confirm.isDisabled());
  assert.deepEqual(await seen(v2), [1]);
  await page.unroute(viewUrl);
  await button(card, "Повторить сохранение").click();
  await card.getByText(/Просмотрено 2 из 3/).waitFor();
  assert.deepEqual(await seen(v2), [1, 3]);
  assert.ok(await confirm.isDisabled());
  await action(page, "Было / Стало");
  await page.setViewportSize({ width: 390, height: 844 });
  const updated = page.locator(".ac-compare-side").last();
  await page.route(viewUrl, route => route.request().postDataJSON().page === 2
    ? route.fulfill({ status: 503, json: { error: "Не удалось сохранить просмотр" } }) : route.continue());
  await updated.getByLabel("Перейти на страницу").selectOption("2");
  const retryRead = button(page, "Повторить сохранение просмотра");
  await retryRead.waitFor();
  await page.unroute(viewUrl);
  await button(page, "Было · v1").click();
  await updated.waitFor({state:"hidden"});
  assert.equal(await retryRead.count(), 0, "В архиве нельзя повторять регистрацию скрытой версии");
  assert.deepEqual(await seen(v2), [1, 3]);
  await button(page, "Стало · v2").click();
  assert.ok(await button(page, "Подтвердить исправление в v2").isDisabled());
  await retryRead.click();
  await updated.getByText("Все страницы просмотрены").waitFor();
  assert.deepEqual(await seen(v2), [1, 2, 3]);
  await page.setViewportSize({ width: 1440, height: 1000 });
  // Wait for the desktop pair to replace the mobile tabs before leaving comparison.
  await page.locator(".ac-compare-side").first().locator("canvas").waitFor();
  await page.locator('.ac-compare-tab[data-side="after"]').waitFor({state:"hidden"});
  await button(page, "К материалу").click();
  await page.locator(".ac-view-heading").waitFor();
  await page.locator(".ac-sheet canvas").waitFor();
  await notes(page);
  await card.getByText("Просмотр исправленной версии 2 сохранён.", { exact: true }).waitFor();
  await page.getByLabel("Перейти на страницу").selectOption("3");
  await page.getByText("Страница 3 из 3", { exact: true }).waitFor();
  await page.locator(".ac-sheet canvas").waitFor();
  assert.ok(await confirm.isEnabled());
  assert.deepEqual(await seen(v2), [1, 2, 3]);
  await saved(page);
  await capture("review-correction-v2");

  await action(page, "Было / Стало");
  await page.getByText(/Количество страниц различается/).waitFor();
  assert.equal(
    await page
      .getByLabel("Разделитель «Было / Стало»", { exact: true })
      .count(),
    0,
  );
  const left = page.locator(".ac-compare-side").nth(0),
    right = page.locator(".ac-compare-side").nth(1);
  await page.setViewportSize({ width: 844, height: 390 });
  await button(page, "Было · v1").click();
  await left.waitFor();
  await right.waitFor({state:"hidden"});
  await button(page, "Открыть актуальную v2").waitFor();
  assert.equal(await button(page, "Подтвердить исправление в v2").count(), 0);
  assert.equal(await button(page, "Правка не выполнена").count(), 0);
  const leftViewport = left.locator(".ac-viewport");
  await leftViewport.focus();
  await leftViewport.press("PageDown");
  await page.waitForFunction(() => document.querySelector(".ac-compare-side .ac-viewport").scrollTop > 0);
  await capture("comparison-landscape");
  await left.getByText("Страница 2 из 2", { exact: true }).waitFor();
  await left.locator(`.ac-pin.is-located[data-note-id="${note.id}"]`).waitFor();
  await button(left, "Предыдущая страница").click();
  await left.getByText("Страница 1 из 2", { exact: true }).waitFor();
  await left
    .getByRole("button", { name: "Следующая страница", exact: true })
    .click();
  await left.getByText("Страница 2 из 2", { exact: true }).waitFor();
  await left.locator(".ac-pin").first().waitFor();
  assert.equal(await left.locator(".ac-pin").count(), 1);
  assert.equal(await right.locator(".ac-pin").count(), 0);
  await button(left, "На весь экран").click();
  const archiveLabel = left.getByText("Было · v1 · 2/2", { exact: true });
  await archiveLabel.waitFor();
  await button(left, "Увеличить масштаб").click();
  const atDrawingDetail = () => {
    const area = document.querySelector(".ac-compare-side .ac-viewport");
    return Math.abs(area.scrollTop - 120) <= 2 && Math.abs(area.scrollLeft - 120) <= 2;
  };
  // WebKit can expose the changed coordinates before the scroll event is dispatched.
  await leftViewport.evaluate(el => new Promise(resolve => {
    el.scrollTo(120, 120);
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
  await page.waitForFunction(atDrawingDetail);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.waitForFunction(() => document.querySelector(".ac-compare-side .ac-sheet").clientWidth < 500);
  await archiveLabel.waitFor();
  assert.ok(await left.locator(".ac-view-tools").evaluate(el => el.scrollWidth <= el.clientWidth));
  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForFunction(atDrawingDetail);
  assert.equal(await left.locator(".ac-zoom").textContent(), "125%");
  await capture("comparison-archive-fullscreen");
  await button(left, "Выйти из полноэкранного режима").click();
  await left.getByText("Страница 2 из 2", { exact: true }).waitFor();
  await button(page, "Стало · v2").click();
  await button(right, "На весь экран").click();
  await right.getByText("Стало · v2 · 1/3", { exact: true }).waitFor();
  await button(right, "Следующая страница").click();
  await right.getByText("Стало · v2 · 2/3", { exact: true }).waitFor();
  await capture("comparison-current-fullscreen");
  await button(right, "Выйти из полноэкранного режима").click();
  await right.getByText("Страница 2 из 3", { exact: true }).waitFor();
  console.log("PASS fullscreen comparison: archive and current version, page, rotation, zoom, position and exit");
  await page.setViewportSize({ width: 1440, height: 1000 });
  await right.waitFor();
  assert.equal(await button(page, "К материалу").count(), 1);
  const sync = page.getByRole("checkbox", { name: "Связать масштаб и прокрутку", exact:true });
  assert.equal(await sync.isChecked(), false);
  await sync.check();
  const rightZoom = await right.locator(".ac-zoom").textContent();
  await button(right, "Увеличить масштаб").click();
  await page.waitForFunction(oldRight => {
    const [old, fresh] = [...document.querySelectorAll(".ac-compare-side .ac-zoom")].map(e => e.textContent);
    return fresh !== oldRight && old === fresh;
  }, rightZoom);
  await sync.uncheck();
  const unlinkedZoom = await left.locator(".ac-zoom").textContent();
  await button(right, "Уменьшить масштаб").click();
  assert.notEqual(await right.locator(".ac-zoom").textContent(),unlinkedZoom);
  assert.equal(await left.locator(".ac-zoom").textContent(),unlinkedZoom);
  await page.getByText("Подтверждается исправление замечания в версии 2. Согласование материала выполняется отдельно.", {exact:true}).waitFor();
  await button(page, "Подтвердить исправление в v2").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText(/исправленная версия 2/).waitFor();
  await dialog.getByText("Ответ студии: " + fixedText, { exact: true }).waitFor();
  await page
    .getByRole("dialog")
    .getByLabel("Пояснение", { exact: true })
    .fill("Проверено на новом плане");
  await button(dialog, "Сохранить в истории").evaluate(b => { b.click(); b.click(); });
  await dialog.waitFor({state:"hidden"});
  await notes(page);
  await card.locator(".ac-note-state").getByText("Подтверждено клиентом", { exact: true }).waitFor();
  state = await clientState();
  assert.equal(state.materials[0].currentVersion.status, "pending_approval");
  assert.deepEqual(state.materials[0].notes.map(n => n.status), ["confirmed", "fixed"]);
  assert.equal(state.materials[0].notes[0].history.filter(e => e.type === "confirmed").length, 1);
  assert.equal(state.materials[0].versions.find(v => v.id === v2).confirmedView, false);
  assert.equal(state.materials[0].versions[0].status, "changes_requested");
  assert.equal(state.stage.approved, false);

  // The studio publishes another revision while the client's confirmation dialog is open.
  await button(otherCard, "Подтвердить исправление").click();
  await dialog.getByLabel("Пояснение").fill("Проверена вторая версия.");
  const third = await f.api(`/api/projects/${p.id}/files`, {
    name: "Планировка квартиры · редакция 3.pdf", contentType: "application/pdf", category: "result",
    stageId: stage.id, materialId: original.review.materialId, expectedVersionId: v2, data: replacement,
    correctionReport: { description: "Уточнена подпись.",
      resolutions: [{ noteId: otherNote.id, fixed: true, explanation: "Подпись обновлена в третьей редакции." }] },
  }, f.admin, "POST", 201);
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith("/notes/" + otherNote.id + "/events")),
    button(dialog, "Сохранить в истории").click(),
  ]);
  assert.equal(response.status(), 409);
  assert.equal(response.request().postDataJSON().versionId, v2);
  await dialog.getByRole("alert").waitFor();
  assert.ok(await button(dialog, "Сохранить в истории").isDisabled());
  assert.deepEqual(await seen(third.review.versionId), []);
  state = await clientState();
  assert.equal(state.materials[0].notes[1].status, "fixed");
  assert.equal(state.materials[0].notes[1].history.filter(e => e.type === "confirmed").length, 0);
  await button(dialog, "Открыть актуальное исправление").click();
  await button(otherCard, "Проверить исправление · версия 3").waitFor();
  await otherCard.getByText(/Просмотрено 1 из 3/).waitFor();
  assert.ok(await button(otherCard, "Подтвердить исправление").isDisabled());
  await action(page, "Было / Стало");
  await page.setViewportSize({width:390,height:844});
  await page.locator(".ac-compare-tab[data-side=after]").click();
  await button(page, "Правка не выполнена").click();
  await dialog.getByText(new RegExp("^Замечание №" + otherNote.number + " · .+ · версия 3$")).waitFor();
  await dialog.getByText(otherNote.body, {exact:true}).waitFor();
  const returnLabel = "Вернуть замечание на доработку";
  const reject = button(dialog, returnLabel);
  const reason = dialog.getByLabel("Пояснение", {exact:true});
  const returnMessage = page.getByText(`Замечание №${otherNote.number} возвращено на доработку`, { exact: true });
  const eventUrl = f.base + "/api/approval-center/notes/" + otherNote.id + "/events";
  const before = (await clientState()).materials[0].notes;
  await dialog.getByText("Опишите, что ещё нужно исправить. Дизайнер увидит причину. В работу вернётся только это замечание", {exact:true}).waitFor();
  const explanation = "В версии 3 подпись дверного проёма перекрывает размер. Перенесите её выше.";
  await reason.fill(explanation);
  await button(dialog,"Закрыть").click();
  await dialog.waitFor({state:"hidden"});
  assert.deepEqual((await clientState()).materials[0].notes, before);
  assert.equal(await returnMessage.count(), 0);
  await button(page, "Правка не выполнена").click();
  await reject.click();
  await dialog.getByRole("alert").getByText("Напишите пояснение.", {exact:true}).waitFor();
  assert.equal(await reason.getAttribute("aria-invalid"), "true");
  assert.deepEqual((await clientState()).materials[0].notes, before);
  await reason.fill(explanation);
  await dialog.getByRole("alert").waitFor({state:"hidden"});
  assert.equal(await reason.getAttribute("aria-invalid"), null);
  const file = { name:"Пояснение.txt", mimeType:"text/plain", buffer:Buffer.from(explanation) };
  await dialog.getByLabel("Прикрепить файлы", {exact:true}).setInputFiles(file);
  const link = dialog.getByRole("link").filter({hasText:file.name});
  await link.waitFor();
  const fileUrl = await link.getAttribute("href");
  if (process.env.ITD_FOLLOWUP_EXTRAS) {
    await mkdir(process.env.ITD_FOLLOWUP_EXTRAS,{recursive:true});
    await page.screenshot({path:join(process.env.ITD_FOLLOWUP_EXTRAS,"08-correction-rejected-mobile.png"),animations:"disabled"});
  }
  // Leave the same v3 form open in another tab until the designer delivers v4.
  const staleTab = await context.newPage();
  staleTab.on("pageerror", e => errors.push(e.message));
  await staleTab.goto(f.base + "/cabinet");
  await openProject(staleTab, p.id, {client:true});
  await staleTab.locator("#tab-review").click();
  await staleTab.locator(".ac-sheet canvas").waitFor();
  await action(staleTab, "Было / Стало");
  await button(staleTab, "Правка не выполнена").click();
  const staleForm = staleTab.getByRole("dialog");
  await staleForm.getByText(otherNote.body, {exact:true}).waitFor();
  await staleForm.getByLabel("Пояснение").fill("Дополнение из второй вкладки по версии 3");
  await page.bringToFront();

  // Fail before saving, then drop the receipt after a real write. Both retries
  // must use the original attachment, and success requires a server receipt.
  for (const committed of [false, true]) {
    let writeStatus, successWhilePending;
    await page.route(eventUrl, async route => {
      if (committed) writeStatus = (await route.fetch()).status();
      successWhilePending = await returnMessage.count();
      await route.fulfill({ status:503, json:{error:"Временная ошибка отправки."} });
    }, {times:1});
    await reject.click();
    await dialog.getByRole("alert").filter({hasText:"Временная ошибка отправки. Повторите отправку."}).waitFor();
    assert.equal(await reason.inputValue(), explanation);
    assert.equal(await link.getAttribute("href"), fileUrl);
    assert.equal(successWhilePending, 0);
    assert.equal(await returnMessage.count(), 0);
    if (committed) assert.equal(writeStatus, 200);
    const currentNotes = (await clientState()).materials[0].notes;
    assert.equal(currentNotes[1].history.filter(e => e.type === "reopened").length, Number(committed));
    if (committed) assert.deepEqual(currentNotes[0], before[0]);
    else assert.deepEqual(currentNotes, before);
  }
  const [reopened] = await Promise.all([
    page.waitForResponse(eventUrl),
    reject.click(),
  ]);
  assert.equal(reopened.request().postDataJSON().versionId, third.review.versionId);
  assert.equal(reopened.status(), 200);
  assert.equal((await reopened.json()).replayed, true);
  await dialog.waitFor({state:"hidden"});
  await returnMessage.waitFor();
  state = await clientState();
  assert.deepEqual(state.materials[0].notes.map(n => n.status), ["confirmed", "reopened"]);
  const events = state.materials[0].notes[1].history.filter(e => e.type === "reopened");
  assert.equal(events.length,1);
  assert.equal(events[0].body,explanation);
  assert.equal(events[0].versionId,third.review.versionId);
  assert.deepEqual(events[0].attachments.map(a => a.name), [file.name]);
  assert.deepEqual(state.materials[0].notes[0], before[0]);
  assert.equal(state.materials[0].notes[1].versionId, original.review.versionId);
  assert.equal(state.materials[0].currentVersion.status, "pending_approval");
  assert.equal(state.stage.approved, false);
  console.log("PASS direct negative correction: cancellation, required reason, 503 before and after the write, receipt before success, one reopened event with its file, adjacent note unchanged; material and stage await separate decisions");

  const studio = await browser.newPage({viewport:{width:1440, height:1000}});
  studio.on("pageerror", e => errors.push(e.message));
  await studio.goto(f.base + "/cabinet");
  await studio.locator("#login-email").fill("admin@example.test");
  await studio.locator("#login-password").fill(f.password);
  await studio.locator("#login-form .primary").click();
  await openProject(studio, p.id);
  await studio.locator("#tab-review").click();
  await studio.locator(".ac-sheet canvas").waitFor();
  await notes(studio);
  const returnedCard = studio.locator(`#ac-note-${otherNote.id}`);
  await returnedCard.getByText("Повторная доработка", {exact:true}).waitFor();
  await returnedCard.getByText(explanation, {exact:true}).waitFor();
  await returnedCard.getByRole("link").filter({hasText:file.name}).waitFor();
  await button(studio, "Загрузить исправленную версию").click();
  const upload = studio.getByRole("dialog");
  await upload.getByLabel("Файл новой версии").setInputFiles({
    name:"Планировка · версия 4.pdf", mimeType:"application/pdf", buffer:Buffer.from(replacement, "base64")
  });
  await upload.getByRole("radio", {name:"Исправлено", exact:true}).check();
  await upload.getByLabel("Что исправлено", {exact:true}).fill("Подпись перенесена выше.");
  await upload.getByRole("button", {name:/^Отправить версию 4 клиенту/}).click();
  await upload.waitFor({state:"hidden"});
  const fourth = (await clientState()).materials[0];
  assert.equal(fourth.currentVersion.versionNumber, 4);
  await studio.close();
  await staleTab.bringToFront();
  const [stale] = await Promise.all([
    staleTab.waitForResponse(eventUrl),
    button(staleForm, returnLabel).click(),
  ]);
  assert.equal(stale.request().postDataJSON().versionId, third.review.versionId);
  assert.equal(stale.status(), 409);
  await staleForm.getByRole("alert").filter({hasText:/Версия материала изменилась/}).waitFor();
  assert.ok(await button(staleForm, returnLabel).isDisabled());
  assert.deepEqual((await clientState()).materials[0].notes, fourth.notes);
  assert.deepEqual(await seen(fourth.currentVersion.id), []);
  await button(staleForm, "Открыть актуальное исправление").click();
  await button(staleTab, "Проверить исправление · версия 4").waitFor();
  console.log("PASS studio sees reason and file; second client tab on v3 rejected after studio v4 upload, no extra event or page receipt");
  assert.deepEqual(errors, []);
  await context.close();
  console.log(
    "PASS PDF",
    browser.browserType().name(),
    browser.version(),
    "read-only archive, reordered plans, rendering and registration failures, explicit version-bound confirmation, double click, stale dialog, comparison and independent material/stage decisions",
  );
} finally {
  await browser?.close();
  await f.close();
}
