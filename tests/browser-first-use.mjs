import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { ownershipFixture } from "./ownership-fixture.mjs";
import { fixtures } from "./preview-fixtures.mjs";
import { confirmFixtureReview } from "./approval-fixture.mjs";
import { dismissWelcome, leaveApproval, openGlobal, openProject, openUnassignedFiles } from "./browser-navigation.mjs";

export async function checkFirstUse(browser) {
  const f = await ownershipFixture();
  const client = f.clients[0], project = f.projects[0], [previous, current] = project.stages;
  const errors = [], contexts = [];
  const projectTitle = "Дом для большой семьи у Финского залива с мастерской, гостевой террасой и зимним садом";
  const stageDescription = "Проверяем итоговые обмеры перед приёмкой этапа.";
  const scope = `/api/approval-center/projects/${project.id}/stages/${current.id}`;
  const state = () => f.api(scope, null, client.cookie);
  const [, contentType, bytes] = fixtures.find(([, type]) => type === "image/jpeg");
  const upload = (name, extra = {}) => f.api(`/api/projects/${project.id}/files`, {
    name, data: bytes.toString("base64"), contentType, category: "result", stageId: current.id, ...extra,
  }, f.admin, "POST", 201);

  async function login(width, admin = false) {
    const context = await browser.newContext({
      viewport: { width, height: width < 760 ? 844 : 960 }, isMobile: width < 760, hasTouch: width < 760,
    });
    contexts.push(context);
    const page = await context.newPage();
    page.setDefaultTimeout(10000);
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(f.base + "/cabinet");
    await page.locator("#login-email").fill(admin ? "admin@example.test" : client.email);
    await page.locator("#login-password").fill(f.password);
    await page.locator("#login-form .primary").click();
    await dismissWelcome(page);
    return page;
  }
  async function openCurrent(page, admin, choose = false) {
    await openProject(page, project.id, { client: !admin });
    const selected = page.locator('#project-route .overview-picker select');
    if (choose) await selected.selectOption(String(current.id));
    assert.equal(await selected.inputValue(),String(current.id));
    const loaded = page.waitForResponse(response =>
      response.request().method() === "GET" && response.url() === f.base + scope);
    await page.locator("#tab-review").click();
    const response = await loaded;
    assert.equal(response.status(), 200);
    const snapshot = await response.json();
    // Reopening the same stage keeps its previous rows visible until the new response is rendered.
    await page.waitForFunction(id => {
      const center = document.querySelector("#approval-center");
      return center && !center.hidden && !center.hasAttribute("data-opening-stage") &&
        center.querySelector(".ac-work")?.inert === false && center.querySelector(".ac-stage select")?.value === String(id);
    }, current.id);
    return snapshot;
  }
  async function checkEmptyScopes(page, admin) {
    await openCurrent(page, admin);
    const message = page.getByText("В этом разделе ещё нет материалов для согласования.", { exact: true });
    await message.waitFor();
    await leaveApproval(page);
    await openUnassignedFiles(page);
    assert.equal(await page.locator("#library-stage").inputValue(),"unassigned");
    const endpoint = `**/api/approval-center/projects/${project.id}/stages/0`;
    const release = Promise.withResolvers();
    await page.route(endpoint, async route => {
      await release.promise;
      await route.continue();
    }, { times: 1 });
    const started = page.waitForRequest(endpoint);
    const loaded = page.waitForResponse(endpoint);
    try {
      await page.locator("#tab-review").click();
      await started;
      assert.equal(await page.locator(".ac-stage-name").innerText(), "Без этапа");
      assert.equal(await message.isVisible(), false, "Hide the previous stage while loading the new scope");
    } finally {
      release.resolve();
    }
    assert.equal((await loaded).status(), 200);
    await message.waitFor();
    assert.equal(await page.locator(".ac-stage-name").innerText(), "Без этапа");
    assert.equal(await page.locator(".ac-stage select").inputValue(), "0");
    await leaveApproval(page);
    await page.locator("#tab-overview").click();
    await page.getByRole("combobox",{name:"Сменить этап"}).selectOption(String(current.id));
    assert.equal(await page.locator("#project-route .overview-stage-details").count(), 0,
      "A stage without a description or deadline needs no file footer, even when staff have drafts");
  }
  async function checkStageAcceptanceLink(page, route, acceptedFile, admin = false) {
    if (await route.locator(".overview-board").count()) {
      await route.getByRole("combobox",{name:"Сменить этап"}).selectOption(String(previous.id));
      assert.equal(await route.locator(".overview-stage-title h2").innerText(),previous.title);
      await route.locator(".overview-stage-details summary").click();
      assert.ok((await route.locator(".overview-stage-details").innerText()).includes(stageDescription));
      assert.match(await route.locator(".overview-stage-details").innerText(),/30 ноября|30\.11/);
      assert.ok((await route.locator(".overview-materials h2").innerText()).endsWith(admin ? "3" : "1"));
      if (!admin) assert.doesNotMatch(await route.innerText(),/черновик/iu);
      await route.getByRole("button",{name:/^Согласования этапа/}).click();
      await page.locator(`.ac-material[data-material-id="${acceptedFile.review.materialId}"]`).waitFor({state:"attached"});
      assert.equal(await page.locator(".ac-stage select").inputValue(),String(previous.id));
      await leaveApproval(page);
      await page.locator("#tab-overview").click();
      await page.getByRole("combobox",{name:"Сменить этап"}).selectOption(String(current.id));
      return;
    }
    const step = route.locator(".route-step").filter({ hasText: previous.title });
    await step.click();
    assert.equal(await step.getAttribute("data-workflow-current"), "false");
    assert.match(await step.innerText(), /На согласовании/iu);
    const card = route.locator(".route-feature");
    assert.equal(await card.locator(".route-stage-heading h2").innerText(), previous.title);
    const copy = await card.innerText();
    assert.doesNotMatch(copy, /Ваш проект|Решений не требуется|Открыть материал/iu);
    assert.ok(!copy.includes(acceptedFile.name), "A reviewed file cannot become the title of this stage");
    assert.ok(copy.includes(stageDescription));
    assert.match(copy, /30 ноября|30\.11/);
    const materials = card.getByRole("button", { name: "Открыть: Материалы этапа" });
    const documents = card.getByRole("button", { name: "Открыть: Документы этапа" });
    assert.equal(await materials.locator("small").innerText(), admin ? "Все форматы · 3 · Черновиков 2" : "Все форматы · 1");
    assert.equal(await documents.locator("small").innerText(), admin ? "Документов · 1 · Черновиков 1" : "Документов · 0");
    if (!admin) assert.doesNotMatch(copy, /черновик/iu);
    await card.getByRole("button", { name: /^Согласования этапа/ }).click();
    await page.locator(`.ac-material[data-material-id="${acceptedFile.review.materialId}"]`).waitFor({ state: "attached" });
    assert.equal(await page.locator(".ac-stage select").inputValue(), String(previous.id));
    assert.equal(await page.locator(".ac-stage-name").innerText(), previous.title);
    await leaveApproval(page);
    await page.locator("#tab-overview").click();
    await page.getByRole("combobox",{name:"Сменить этап"}).selectOption(String(current.id));
  }
  async function checkOrder(page, admin, ids, titles, files) {
    const fresh = await openCurrent(page, admin);
    assert.deepEqual(fresh.materials.map(material => material.currentVersion.file.id), files.map(file => file.id));
    assert.equal(fresh.materials.find(material => material.id === ids[2]).title, titles[2]);
    const rows = page.locator(".ac-material");
    await rows.nth(2).waitFor();
    assert.deepEqual(await rows.evaluateAll(items => items.map(item => Number(item.dataset.materialId))), ids);
    assert.deepEqual(await rows.locator(".ac-row-copy strong").allTextContents(),
      titles.map((title, index) => `${index + 1}. ${title}`));
    await leaveApproval(page);
    const route = page.locator("#project-route");
    assert.equal(await route.getByRole("combobox",{name:"Сменить этап"}).inputValue(),String(current.id));
    await route.getByRole("button", { name: /^Все материалы/ }).click();
    const cards = page.locator(".library-material");
    await cards.nth(2).waitFor();
    assert.deepEqual(await cards.locator("h3").allTextContents(), titles);
    assert.deepEqual(await cards.evaluateAll(items => items.map(item => Number(item.dataset.fileId))),
      files.map(file => file.id));
    await cards.first().locator(".gallery-open").click();
    const viewer = page.locator("dialog.file-viewer");
    for (const [index, file] of files.entries()) {
      if (index) await viewer.getByRole("button", { name: "Следующее фото", exact: true }).click();
      await viewer.getByRole("heading", { name: file.name, exact: true }).waitFor();
    }
    await viewer.getByRole("button", { name: "Закрыть", exact: true }).click();
  }
  async function checkStageSwitches(page, ids, previousMaterialId) {
    const picker = page.locator(".ac-stage select");
    const previousScope = `/api/approval-center/projects/${project.id}/stages/${previous.id}`;
    const previousDraft = async () => (await f.api(previousScope, null, client.cookie)).draft.entries;
    const untouched = await previousDraft();
    async function pause(path) {
      const url = f.base + path, release = Promise.withResolvers();
      await page.route(url, async route => { await release.promise; await route.continue(); }, { times: 1 });
      const started = page.waitForRequest(url);
      return { started, async resume() {
        const response = page.waitForResponse(url);
        release.resolve();
        await (await response).finished();
      } };
    }
    // A stage chosen while a library link is opening takes priority over its late result.
    const library = await pause(scope);
    await page.locator(".library-material .library-history").first().click();
    await library.started;
    try {
      await picker.selectOption(String(previous.id));
      await page.locator(`.ac-material[data-material-id="${previousMaterialId}"]`).waitFor();
    } finally { await library.resume(); }
    assert.equal(await picker.inputValue(), String(previous.id));

    await openCurrent(page, false, true);
    const row = id => page.locator(`.ac-material[data-material-id="${id}"] .ac-material-open`);
    await row(ids[0]).click();
    await page.locator(".ac-save[data-state=saved]").waitFor();
    const text = "Уточнить высоту у окна";
    const draft = await pause(scope + "/draft");
    await page.getByRole("button", { name: "Нужны правки", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Что нужно изменить?").fill(text);
    await dialog.getByRole("button", { name: "Закрыть", exact: true }).click();
    await draft.started;
    try {
      await picker.selectOption(String(previous.id));
      await picker.selectOption(String(current.id));
      assert.equal(await row(ids[0]).isVisible(), true);
    } finally { await draft.resume(); }
    await page.locator(".ac-save[data-state=saved]").waitFor();
    assert.equal((await state()).draft.entries.find(e => e.materialId === ids[0]).comment, text);

    const slowStage = await pause(previousScope);
    await picker.selectOption(String(previous.id));
    await slowStage.started;
    try {
      assert.equal(await row(ids[0]).isVisible(), false);
      await picker.selectOption(String(current.id));
      await page.getByRole("button", { name: "Позже", exact: true }).click();
      assert.equal(await row(ids[1]).getAttribute("aria-current"), "true");
    } finally { await slowStage.resume(); }
    await page.locator(".ac-save[data-state=saved]").waitFor();
    assert.equal(await picker.inputValue(), String(current.id));
    assert.equal((await state()).draft.position.materialId, ids[1]);
    assert.deepEqual(await previousDraft(), untouched);
    await leaveApproval(page);
  }
  try {
    await f.api("/api/admin/projects/" + project.id, { title: projectTitle }, f.admin, "PATCH");
    const workshop = await f.api("/api/projects", { title: "Проект мастерской", clientId: client.id, stageTemplates: ["measurements"] },
      f.admin, "POST", 201);
    const empty = await login(390);
    await empty.locator("#client-home-panel").getByText("Сейчас нет материалов, ожидающих вашего решения.", { exact: true }).waitFor();
    assert.equal(await empty.locator(".client-next-decision").count(), 0);

    // An older, published material deliberately belongs to a different stage.
    const previousFile = await upload("IMG_23891.jpg", { stageId: previous.id, review: true });
    await confirmFixtureReview((path, body) => f.api(path, body, client.cookie), previousFile.review.versionId);
    await f.api(`/api/material-versions/${previousFile.review.versionId}/decision`, {
      decision: "approved", confirm: true, expectedRevision: previousFile.review.revision,
    }, client.cookie);
    for (const name of ["Рабочий обмер кухни.jpg", "Рабочий обмер балкона.jpg"]) {
      await upload(name, {stageId: previous.id});
    }
    const [, pdfType, pdf] = fixtures.find(([, type]) => type === "application/pdf");
    await upload("Расчёт обмеров.pdf", {
      stageId: previous.id, category: "document", contentType: pdfType, data: pdf.toString("base64"),
      document: { title: "Расчёт обмеров", kind: "Смета" },
    });
    const awaitingAcceptance = await f.api(`/api/stages/${previous.id}`, {
      description: stageDescription, plannedEndDate: "2026-11-30",
    }, f.admin, "PATCH");
    assert.equal(awaitingAcceptance.status, "pending_approval");
    await f.api("/api/stages/" + current.id, { status: "in_progress" }, f.admin, "PATCH");
    const files = [];
    for (const name of ["План кухни.jpg", "План спальни.jpg", "План кухни.jpg"]) files.push(await upload(name));
    const customer = await login(1440), staff = await login(1440, true);
    await checkEmptyScopes(customer, false);
    await checkEmptyScopes(staff, true);
    await openCurrent(staff, true);
    await staff.getByRole("button", { name: "Направить материалы на согласование", exact: true }).click();
    const dialog = staff.getByRole("dialog");
    // Select two identically named files by their actual file IDs.
    for (const index of [2, 0, 1])
      await dialog.locator(`input[type="checkbox"][value="${files[index].id}"]`).check();
    await dialog.getByRole("button", { name: "Подтверждаю отправку выбранных", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await staff.getByText("Файлы отправлены клиенту на согласование.", { exact: true }).waitFor();
    const initial = await state();
    const materials = files.map(file => initial.materials.find(m => m.currentVersion.file.id === file.id));
    const ids = materials.map(material => material.id);
    const titles = ["План кухни", "План спальни", "Схема освещения кухни и столовой с указанием высоты каждой группы светильников"];
    // Represent an existing material with a studio-assigned title, as in the demo fixture.
    const db = new DatabaseSync(join(f.dataDir, "itd.sqlite"));
    try { db.prepare("UPDATE review_materials SET title=? WHERE id=?").run(titles[2], ids[2]); }
    finally { db.close(); }
    // The studio can be working on the next stage while the client accepts the previous one.
    await f.api(`/api/stages/${current.id}`, {status: "in_progress"}, f.admin, "PATCH");
    for (const view of [customer, empty]) {
      await openProject(view, project.id, { client: true });
      await openGlobal(view, "client-home");
      await checkStageAcceptanceLink(view, view.locator("#client-home-panel .project-journey"), previousFile);
      await openProject(view, workshop.id, { client: true });
      assert.equal(await view.locator("#project-route .client-next-decision").count(), 0);
      await openProject(view, projectTitle, { client: true });
      await checkStageAcceptanceLink(view, view.locator("#project-route"), previousFile);
      const banner = view.locator("#project-route .client-next-decision");
      await banner.waitFor();
      assert.equal(await banner.locator("h2").innerText(), titles[0]);
      assert.equal(await view.locator("#project-route").getByRole("button", { name: /Посмотреть и решить/ }).count(), 1);
      assert.equal(await banner.locator(".client-decision-context").innerText(), current.title + " · Версия 1");
      if (process.env.ITD_SCREENSHOT_DIR) {
        await view.evaluate(() => document.fonts.ready);
        await view.waitForFunction(() => !document.querySelector("#status-message").textContent);
        await view.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
        await view.screenshot({ path: join(process.env.ITD_SCREENSHOT_DIR, `project-decision-${view.viewportSize().width}.png`) });
      }
      await banner.getByRole("button", { name: "Посмотреть и решить" }).click();
      await view.locator(`.ac-material[data-material-id="${ids[0]}"] .ac-material-open[aria-current="true"]`).waitFor({ state: "attached" });
      assert.equal(await view.locator(".ac-view-heading h3").innerText(), titles[0]);
      await leaveApproval(view);
    }
    assert.deepEqual((await state()).draft.entries, [], "Opening the project decision does not decide for the client");
    await checkOrder(customer, false, ids, titles, files);
    await checkStageSwitches(customer, ids, previousFile.review.materialId);
    await openProject(staff, project.id);
    await checkStageAcceptanceLink(staff, staff.locator("#project-route"), previousFile, true);
    await checkOrder(staff, true, ids, titles, files);
    assert.equal(await staff.locator("#project-route .client-next-decision").count(), 0);

    const remark = "Перенесите светильник ближе к столу.";
    const explanation = "Светильник перенесён на ось стола.";
    const draftEntry = material => ({
      materialId: material.id, versionId: material.currentVersion.id, expectedRevision: material.currentVersion.revision,
      decision: "changes_requested", comment: remark, markers: [],
    });
    const saveDraft = async (entry) => f.api(scope + "/draft", {
      expectedRevision: (await state()).draft.revision, position: {}, entries: [entry],
    }, client.cookie, "PUT");
    const sent = await saveDraft(draftEntry(materials[0]));
    await f.api(scope + "/submit", { expectedRevision: sent.revision, operationId: "first-use-rework", confirm: true }, client.cookie);
    await saveDraft(draftEntry(materials[1]));
    let mobile;
    for (const width of [360, 390]) {
      const page = await login(width), home = page.locator("#client-home-panel");
      const action = home.locator(".client-next-decision button");
      await action.waitFor();
      await page.evaluate(() => document.fonts.ready);
      await page.waitForFunction(() => !document.querySelector("#status-message").textContent);
      assert.equal(await home.locator("h1").innerText(), projectTitle);
      assert.equal(await home.getByRole("button", { name: /Все мои проекты · 2/ }).count(), 1);
      assert.equal(await action.count(), 1);
      const bounds = await action.evaluate(button => {
        const rect = button.getBoundingClientRect(), nav = document.querySelector("#mobile-bottom-nav");
        return { top: rect.top, bottom: rect.bottom, footer: nav.getBoundingClientRect().top,
          font: parseFloat(getComputedStyle(nav.querySelector("small")).fontSize), overflow: document.documentElement.scrollWidth - innerWidth };
      });
      assert.ok(bounds.top >= 0 && bounds.bottom <= bounds.footer, JSON.stringify(bounds));
      assert.ok(bounds.font >= 12 && bounds.font <= 13 && bounds.overflow === 0, JSON.stringify(bounds));
      const title = await home.locator(".client-next-decision h2").innerText();
      await action.click();
      await page.locator(".ac-view-heading").waitFor();
      assert.equal(await page.locator(".ac-view-heading h3").innerText(), title);
      if (width === 390) mobile = page;
    }
    const panel = mobile.locator("#client-review-panel");
    const choose = name => panel.getByRole("button", { name, exact: true }).click();
    const row = id => panel.locator(`.client-decision-card[data-version-id="${id}"]`);
    const versionA = materials[0].currentVersion.id, versionB = materials[1].currentVersion.id;
    await openGlobal(mobile, "client-review");
    await row(versionB).waitFor();
    assert.equal(await row(versionA).count(), 0);
    await choose("На доработке");
    await row(versionA).getByRole("button", { name: "Открыть замечания", exact: true }).click();
    await mobile.locator(".ac-rail .ac-note-body").getByText(remark, { exact: true }).waitFor();
    // Finish reading before the studio publishes a correction and another client session reviews it.
    await openGlobal(mobile, "client-home");
    const revised = await upload("Уточнение освещения.jpg", { materialId: ids[0], expectedVersionId: versionA,
      correctionReport: { description: explanation, resolutions: [] } });
    await checkOrder(customer, false, ids, titles, [revised, files[1], files[2]]);
    await checkOrder(staff, true, ids, titles, [revised, files[1], files[2]]);
    await openGlobal(mobile, "client-review");
    await choose("Ожидают решения");
    await row(revised.review.versionId).getByRole("button", { name: "Проверить исправления", exact: true }).waitFor();
    assert.equal(await row(revised.review.versionId).locator("h3").innerText(), titles[0]);
    assert.equal(await row(versionA).count(), 0);
    await choose("На доработке");
    await row(revised.review.versionId).getByRole("button", { name: "Исходное замечание · версия 1", exact: true }).waitFor();
    assert.equal(await row(versionB).count(), 0);
    await choose("История");
    assert.equal(await row(versionB).count(), 0);
    await row(versionA).getByRole("button", { name: "Исправленная версия 2", exact: true }).click();
    const report = mobile.locator(".ac-correction-report");
    await report.locator("summary").click();
    await report.getByText(explanation, { exact: true }).waitFor();
    const unassigned = await f.api(`/api/projects/${workshop.id}/files`, {
      name: "Цвет мастерской.jpg", data: bytes.toString("base64"), contentType, category: "result", review: true,
    }, f.admin, "POST", 201);
    await openProject(mobile, workshop.id, { client: true });
    const workshopBanner = mobile.locator("#project-route .client-next-decision");
    await workshopBanner.getByRole("heading", { name: "Цвет мастерской" }).waitFor();
    assert.equal(await workshopBanner.locator(".client-decision-context").innerText(), "Без этапа · Версия 1");
    await workshopBanner.getByRole("button", { name: "Посмотреть и решить" }).click();
    await mobile.locator(`.ac-material[data-material-id="${unassigned.review.materialId}"] .ac-material-open[aria-current="true"]`).waitFor({ state: "attached" });
    assert.equal(await mobile.locator(".ac-stage-name").innerText(), "Без этапа");
    await upload("Обмер балкона.jpg", { stageId: previous.id, review: true });
    await openProject(mobile, project.id, { client: true });
    const route = mobile.locator("#project-route"), featured = route.locator(".client-next-decision");
    for (const [stage, name] of [[previous, "Обмер балкона"], [current, titles[0]]]) {
      await route.getByRole("combobox",{name:"Сменить этап"}).selectOption(String(stage.id));
      assert.equal(await featured.locator("h2").innerText(), name);
      assert.ok((await featured.locator(".client-decision-context").innerText()).startsWith(stage.title + " · "));
    }
    assert.deepEqual(errors, []);
    console.log("First use: selected stage and unassigned for both roles, A/B/C order before and after renamed v2, mobile first action and historical remarks PASS");
  } finally {
    for (const context of contexts) await context.close();
    await f.close();
  }
}
