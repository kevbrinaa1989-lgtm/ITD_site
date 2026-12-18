import { openProjectActions } from "./browser-navigation.mjs";
import assert from "node:assert/strict";
import { join } from "node:path";
import { drawing } from "./approval-demo.mjs";
import { dismissWelcome, openFiles, openGlobal, openProject } from "./browser-navigation.mjs";
import { ownershipFixture } from "./ownership-fixture.mjs";
import { fixtures } from "./preview-fixtures.mjs";

export async function checkFilePublication(browser, screenshots) {
  const pdf = fixtures.find(([, type]) => type === "application/pdf");
  const image = fixtures.find(([, type]) => type === "image/jpeg");
  const planPdf = ["", "application/pdf", Buffer.from(await drawing("План розеток", 1), "base64")];
  const sample = (name, [, mimeType, buffer]) => ({ name, mimeType, buffer });
  for (const width of [390, 1440]) {
    const f = await ownershipFixture();
    const project = f.projects[0], client = f.clients[0];
    const stageIndex = width === 390 ? null : 0;
    const stageId = stageIndex === null ? null : project.stages[stageIndex].id;
    const scope = `/api/approval-center/projects/${project.id}/stages/${stageId ?? 0}`;
    const url = f.base + scope + "/publish";
    const contexts = [], errors = [], posts = [];
    async function login(studio) {
      const context = await browser.newContext({
        viewport: { width, height: width === 390 ? 844 : 960 }, isMobile: width === 390, hasTouch: width === 390,
      });
      contexts.push(context);
      const page = await context.newPage();
      page.on("pageerror", e => errors.push(e.message));
      await page.goto(f.base + "/cabinet");
      await page.locator("#login-email").fill(studio ? "admin@example.test" : client.email);
      await page.locator("#login-password").fill(f.password);
      await page.locator("#login-form .primary").click();
      await dismissWelcome(page);
      await openProject(page, project.id, { client: !studio });
      return page;
    }
    async function shot(page, name) {
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), name);
      if (screenshots) await page.screenshot({ path: join(screenshots, `${name}-${width}.png`), animations: "disabled" });
    }
    try {
      const studio = await login(true), customer = await login(false);
      async function upload(files, document) {
        await studio.locator("#tab-overview").click();
        await studio.locator("#project-route .overview-picker select").selectOption({index:1});
        await openProjectActions(studio);
        await studio.locator("#project-actions").getByRole("button", {
          name: document ? "Добавить документ" : "Загрузить материал", exact: true,
        }).click();
        const form = studio.locator("#upload-file-form");
        const stage = form.getByLabel("Этап", { exact: true });
        assert.equal(await stage.isEnabled(), true);
        assert.equal(await stage.inputValue(), String(project.stages[1].id));
        assert.equal(await form.locator("#upload-for-review").isChecked(), false);
        if (document) await shot(studio, "publish-upload-stage");
        await form.locator("input[type=file]").setInputFiles(files);
        await stage.selectOption(String(stageId ?? ""));
        assert.deepEqual(await form.locator("input[type=file]").evaluate(el => [...el.files].map(f => f.name)), files.map(f => f.name));
        await form.getByRole("button", { name: "Загрузить выбранные файлы" }).click();
        await studio.locator("#library-upload-dialog").waitFor({ state: "hidden" });
        assert.equal(await studio.locator("#library-stage").inputValue(), String(stageId ?? "unassigned"));
      }
      await upload([sample("Смета отделки.pdf", pdf), sample("Договор.pdf", pdf), sample("Акт.pdf", pdf)], true);
      await upload([sample("План розеток.pdf", planPdf), sample("Образец фасада.jpg", image), sample("Образец пола.jpg", image)], false);
      const { files } = await f.api(`/api/projects/${project.id}/files?stageId=${stageId ?? "none"}`, null, f.admin);
      assert.equal(files.length, 6);
      assert.ok(files.every(file => file.stageId === stageId && !file.review));
      const [estimate, contract, act, plan, cabinetFinish, floorFinish] = ["Смета отделки.pdf", "Договор.pdf", "Акт.pdf", "План розеток.pdf", "Образец фасада.jpg", "Образец пола.jpg"].map(name => files.find(f => f.name === name));
      const listed = async (page, ids) => {
        await openFiles(page, "all", { stageIndex });
        await page.waitForFunction(expected => {
          const actual = [...document.querySelectorAll("#library-content [data-file-id]")].map(row => +row.dataset.fileId).sort((a,b) => a-b);
          return actual.join(",") === expected.join(",");
        }, [...ids].sort((a,b) => a-b));
      };
      const visibleToClient = async ids => {
        const refreshed = await f.api("/api/projects", null, client.cookie);
        assert.deepEqual(refreshed.projects.find(p => p.id === project.id).files.map(f => f.id).sort((a,b) => a-b), [...ids].sort((a,b) => a-b));
        await customer.reload();
        await dismissWelcome(customer);
        await openProject(customer, project.id, { client: true });
        await listed(customer, ids);
        assert.equal(await customer.locator("#library-publication").isVisible(), false);
      };
      await visibleToClient([]);
      for (const file of files) {
        assert.equal((await customer.request.get(f.base + `/api/files/${file.id}/download`)).status(), 404);
        assert.equal((await customer.request.get(f.base + `/api/files/${file.id}/preview`)).status(), 404);
      }
      await listed(studio, files.map(f => f.id));
      const send = studio.locator("#library-publish"), all = studio.locator("#library-select-drafts");
      const choose = file => studio.locator(`input[data-publish-file="${file.id}"]`).check();
      studio.on("request", request => { if (request.url() === url && request.method() === "POST") posts.push(request.postDataJSON()); });
      assert.equal(await send.isDisabled(), true);
      await choose(contract);
      await send.click();
      await studio.locator('input[data-publish-file="' + contract.id + '"]').waitFor({ state: "detached" });
      assert.deepEqual(posts.map(p => p.fileIds), [[contract.id]]);
      await visibleToClient([contract.id]);
      const documentRow = customer.locator(`[data-file-id="${contract.id}"]`);
      await documentRow.locator(".library-history").click();
      await customer.locator(".ac-sheet canvas").waitFor();
      await openGlobal(customer, "client-review");
      await customer.locator("#client-decision-list").getByRole("heading", { name: "Договор", exact: true }).waitFor();

      await choose(estimate);
      await choose(plan);
      assert.equal(await all.evaluate(el => el.indeterminate), true);
      await studio.waitForFunction(() => !document.querySelector("#status-message").textContent);
      await studio.locator("#library-publication").evaluate(panel => {
        panel.scrollIntoView({ block: "start", behavior: "instant" });
        window.scrollBy(0, -100);
      });
      await shot(studio, "publish-mixed-selection");
      await studio.route(url, async route => {
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        await route.abort("failed");
      }, { times: 1 });
      await send.click();
      await studio.getByRole("button", { name: "Повторить отправку", exact: true }).click();
      await studio.locator(`input[data-publish-file="${plan.id}"]`).waitFor({ state: "detached" });
      assert.equal(posts.length, 3);
      assert.deepEqual(posts[1].fileIds, [estimate.id, plan.id]);
      assert.deepEqual(posts[2], posts[1]);
      await visibleToClient([contract.id, estimate.id, plan.id]);
      await studio.locator("#library-search").fill("Образец");
      await all.check();
      assert.equal(await studio.locator("#library-selection-count").innerText(), "Выбрано 2 из 2");
      await studio.locator("#library-search").fill("");
      assert.equal(await send.isDisabled(), true);
      await all.check();
      assert.equal(await studio.locator("#library-selection-count").innerText(), "Выбрано 3 из 3");
      await send.click();
      await studio.locator("#library-content input[data-publish-file]").first().waitFor({ state: "detached" });
      assert.equal(posts.length, 4);
      assert.deepEqual(posts[3].fileIds.sort(), [act.id, cabinetFinish.id, floorFinish.id].sort());
      assert.ok(posts.every(body => body.expectedClientId === client.id && body.confirm));
      assert.equal(f.rows("SELECT id FROM approval_publications WHERE projectId=?", project.id).length, 3);
      const notices = await f.api("/api/notifications", null, client.cookie);
      assert.equal(notices.notifications.filter(n => n.type === "package_published").length, 3);
      await visibleToClient(files.map(f => f.id));
      assert.deepEqual(errors, []);
      console.log(`Publication ${width}px: default stage, reassignment, private downloads, mixed file selection, select all, retry and three notifications PASS`);
    } finally {
      for (const context of contexts) await context.close();
      await f.close();
    }
  }
}
