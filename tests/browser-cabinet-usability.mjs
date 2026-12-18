import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../server.mjs";
import { ownershipFixture } from "./ownership-fixture.mjs";
import { drawing } from "./approval-demo.mjs";
import { openGlobal, openProject } from "./browser-navigation.mjs";
import { button } from "./approval-navigation.mjs";

const { chromium } = await import(process.env.ITD_PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({executablePath:process.env.ITD_CHROMIUM});
const dataDir = await mkdtemp(join(tmpdir(), "itd-empty-dashboard-"));
const adminPassword = randomBytes(24).toString("hex");
const adminEmail = "studio@example.test";
const empty = createApp({dataDir, adminEmail, adminPassword});
let f;
async function login(page, base, email, password) {
  await page.goto(base + "/cabinet");
  await page.locator("#login-email").fill(email);
  await page.locator("#login-password").fill(password);
  await page.locator("#login-form button[type=submit]").click();
}
try {
  await new Promise(resolve => empty.server.listen(0, "127.0.0.1", resolve));
  const studio = await browser.newPage({viewport:{width:1440,height:1000}});
  await login(studio, "http://127.0.0.1:" + empty.server.address().port, adminEmail, adminPassword);
  await openGlobal(studio, "workspace");
  await studio.locator('#panel-workspace[data-ready="true"]').waitFor();
  assert.deepEqual(await studio.locator("#workspace-metrics strong").allTextContents(), ["0","0","0","0"]);
  assert.equal(await studio.locator(".studio-project-tile").count(), 0);
  await button(studio, "Новый проект").click();
  await studio.locator("#create-project-form input[name=title]").waitFor();
  let release;
  const paused = new Promise(resolve => { release = resolve; });
  await studio.route("**/api/admin/workspace?*", async route => {
    await paused;
    await route.fulfill({status:503, json:{error:"Обзор временно недоступен"}});
  });
  await openGlobal(studio, "workspace");
  await studio.getByText("Загрузка обзора…", {exact:true}).waitFor();
  release();
  await studio.getByText("Обзор временно недоступен", {exact:true}).waitFor();
  await studio.unroute("**/api/admin/workspace?*");
  await openGlobal(studio, "workspace");
  await studio.locator('#panel-workspace[data-ready="true"]').waitFor();
  console.log("PASS empty studio with four real zeros, creation form, loading, dashboard error and recovery");

  f = await ownershipFixture();
  const client = await browser.newPage({viewport:{width:390,height:844}, hasTouch:true});
  const [project] = f.projects, [first] = project.stages;
  await login(client, f.base, f.clients[0].email, f.password);
  await openProject(client, project.id, {client:true});
  await client.locator("#tab-review").click();
  await client.getByText("В этом разделе ещё нет материалов для согласования.", {exact:true}).waitFor();
  const name = "План привязок инженерного оборудования квартиры с расположением розеток, освещения и выключателей";
  const uploaded = await f.api("/api/projects/"+project.id+"/files", {
    name:name+".pdf",category:"result",stageId:first.id,review:true,
    contentType:"application/pdf",data:await drawing("План",1)
  }, f.admin, "POST", 201);
  await f.api("/api/projects/"+project.id+"/files", {
    name:"Следующий план.pdf",category:"result",stageId:first.id,review:true,
    contentType:"application/pdf",data:await drawing("Следующий план",1)
  }, f.admin, "POST", 201);
  await client.reload();
  await client.locator(".ac-sheet canvas").waitFor();
  const revise = button(client, "Нужны правки");
  await revise.focus();
  await client.keyboard.press("Enter");
  const dialog = client.getByRole("dialog", {name:"Нужны правки"});
  const input = dialog.getByLabel("Что нужно изменить?", {exact:true});
  for (let i=0; i<10 && !await input.evaluate(e => e === document.activeElement); i++)
    await client.keyboard.press("Tab");
  assert.ok(await input.evaluate(e => e === document.activeElement), "Поле достижимо клавишей Tab");
  const longComment = "Поднимите розетки до согласованной высоты. ".repeat(45).trim();
  await input.fill(longComment);
  const attachments = ["Кухня.txt","Спальня.txt","Последнее вложение.txt"].map(name => ({
    name, mimeType:"text/plain", buffer:Buffer.from("Пояснение к учебному плану.")
  }));
  await dialog.getByLabel("Прикрепить файлы").setInputFiles(attachments);
  const lastFile = dialog.getByRole("link").filter({hasText:attachments[2].name});
  await lastFile.waitFor();
  await client.setViewportSize({width:390,height:510});
  const status = dialog.locator(".ac-composer-status");
  await status.getByText("Черновик сохранён", {exact:true}).waitFor();
  const done = button(dialog, "Готово и далее");
  await done.scrollIntoViewIfNeeded();
  let box = await done.boundingBox();
  assert.ok(box.height >= 44 && box.y + box.height <= 511);
  async function unobscured(locator) {
    assert.ok(await locator.evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.top >= 0 && box.bottom <= innerHeight+1 && [box.top+2,box.bottom-2].every(y =>
        el.contains(document.elementFromPoint(box.x + box.width/2, y)));
    }), await locator.textContent());
  }
  await lastFile.scrollIntoViewIfNeeded();
  await unobscured(lastFile);
  await unobscured(status);
  await unobscured(done);
  const chrome = await client.context().newCDPSession(client);
  const before = await input.evaluate(e => parseFloat(getComputedStyle(e).fontSize));
  await chrome.send("Page.setFontSizes", {fontSizes:{standard:32}});
  const after = await input.evaluate(e => parseFloat(getComputedStyle(e).fontSize));
  assert.ok(after >= before * 1.99, "Размер текста поля увеличен вдвое");
  await done.scrollIntoViewIfNeeded();
  box = await done.boundingBox();
  assert.ok(box.x >= 0 && box.x+box.width <= 391 && box.y+box.height <= 511, "Кнопка видна при увеличенном тексте");
  await unobscured(status);
  await unobscured(done);
  await client.keyboard.press("Escape");
  await dialog.waitFor({state:"detached"});
  await client.waitForFunction(() => document.activeElement?.closest(".ac-footer, .ac-view-heading"));
  const focused = await client.evaluate(() => document.activeElement.textContent.trim());
  assert.match(focused,/Готово и далее|Нужны правки|Замечания/);
  await chrome.send("Page.setFontSizes", {fontSizes:{standard:16}});
  await client.setViewportSize({width:390,height:844});
  const linkToRemarks = client.locator(".ac-view-heading .ac-remarks-link");
  await linkToRemarks.click();
  await button(client.locator(".ac-draft-note").filter({hasText:"Поднимите розетки"}), "Изменить").click();
  const draftRoute = "**/api/approval-center/projects/" + project.id + "/stages/" + first.id + "/draft";
  const updatedComment = "Проверьте высоту розетки у стола. " + longComment;
  const delay = Promise.withResolvers();
  await client.route(draftRoute, async route => {
    if (route.request().method() !== "PUT") return route.continue();
    await delay.promise;
    await route.fulfill({status:503, json:{error:"Не удалось сохранить черновик. Повторите попытку."}});
  });
  try {
    await input.fill(updatedComment);
    await status.getByText(/Сохраняем/).waitFor();
    await unobscured(status);
  } finally {delay.resolve();}
  await status.getByText(/Не удалось сохранить/).waitFor();
  await unobscured(status);
  assert.equal(await input.inputValue(), updatedComment);
  assert.equal(await dialog.getByRole("link").count(), 3);
  const retry = button(dialog, "Повторить сохранение");
  await retry.waitFor();
  if (process.env.ITD_FOLLOWUP_EXTRAS) {
    await mkdir(process.env.ITD_FOLLOWUP_EXTRAS,{recursive:true});
    await client.screenshot({path:join(process.env.ITD_FOLLOWUP_EXTRAS,"04-save-error-mobile.png"),animations:"disabled"});
  }
  const stagePath = "/api/approval-center/projects/" + project.id + "/stages/" + first.id;
  const state = () => f.api(stagePath, null, f.clients[0].cookie);
  const dbEntry = async () => (await state()).draft.entries.find(e => e.versionId === uploaded.review.versionId);
  assert.equal((await dbEntry()).comment, longComment);
  await client.unroute(draftRoute);
  await retry.click();
  await status.getByText("Черновик сохранён", {exact:true}).waitFor();
  assert.equal((await dbEntry()).comment, updatedComment);
  const heading = client.locator(".ac-view-heading h3");
  const originalHeading = await heading.textContent();
  const permit = Promise.withResolvers();
  const saveStarted = Promise.withResolvers();
  let submissions = 0;
  await client.route(draftRoute, async route => {
    if (!route.request().postDataJSON()?.entries?.some(e => e.decision === "changes_requested")) return route.continue();
    if (++submissions === 1) return route.fulfill({status:503, json:{error:"Не удалось сохранить решение."}});
    saveStarted.resolve();
    await permit.promise;
    return route.continue();
  });
  try {
    await done.click();
    await status.getByText("Не удалось сохранить", {exact:true}).waitFor();
    assert.equal(await heading.textContent(),originalHeading);
    assert.equal(await input.inputValue(),updatedComment);
    assert.equal((await dbEntry()).decision,null);
    await retry.click();
    await Promise.race([saveStarted.promise, client.waitForTimeout(5000).then(()=>{throw Error("Возврат не отправлен на сохранение");})]);
    assert.equal((await dbEntry()).decision, null);
    assert.equal(await heading.textContent(),originalHeading);
  } finally {permit.resolve();}
  await heading.getByText(/Следующий план/).waitFor();
  const entry = await dbEntry();
  assert.equal(entry.decision,"changes_requested");
  assert.equal(entry.attachments.length,3);
  console.log("PASS composer: saving, HTTP 503 on autosave and on decision, text and three files kept, retry saved, next document only after successful PUT");
  console.log("PASS",browser.version(),"empty stage, long title, keyboard opening/Tab/Escape, restored focus:",focused,"; 200% root text, 390×510 reduced viewport, accessible primary button",Math.round(box.height),"px");
} finally {
  await browser.close();
  await f?.close();
  await empty.close();
  await rm(dataDir, {recursive:true,force:true});
}
