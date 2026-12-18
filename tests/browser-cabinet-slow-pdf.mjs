import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import {
  PDFDocument, concatTransformationMatrix, drawObject, popGraphicsState, pushGraphicsState,
} from "pdf-lib";
import { button, saved } from "./approval-navigation.mjs";
import { openProject } from "./browser-navigation.mjs";
import { ownershipFixture } from "./ownership-fixture.mjs";
import { fixtures } from "./preview-fixtures.mjs";

const { chromium } = await import(process.env.ITD_PLAYWRIGHT_MODULE || "playwright");
const pageCount = 24;
const downloadRate = 512 * 1024;
const uploadRate = 128 * 1024;
const latency = 180;
const materialCount = 40;
const f = await ownershipFixture();
let browser;

async function scannedPdf() {
  const pdf = await PDFDocument.create();
  for (let n = 1; n <= pageCount; n++) {
    const sheet = pdf.addPage([680, 720]);
    // Each sheet really draws its own scanned raster and page label.
    const raster = pdf.context.flateStream(randomBytes(600 * 600), {
      Type: "XObject", Subtype: "Image", Width: 600, Height: 600,
      ColorSpace: "DeviceGray", BitsPerComponent: 8,
    });
    const image = sheet.node.newXObject("Scan", pdf.context.register(raster));
    sheet.pushOperators(pushGraphicsState(), concatTransformationMatrix(600, 0, 0, 600, 40, 40),
      drawObject(image), popGraphicsState());
    sheet.drawText("Test drawing / sheet " + n, { x: 40, y: 670, size: 20 });
  }
  return Buffer.from(await pdf.save());
}

try {
  const file = await scannedPdf();
  const project = f.projects[0], stage = project.stages[0], client = f.clients[0];
  const scope = `/api/approval-center/projects/${project.id}/stages/${stage.id}`;
  const state = () => f.api(scope, null, client.cookie);
  const [, imageType, image] = fixtures[0];
  const files = [];
  for (let i = 1; i <= materialCount; i++) {
    const large = i === 2;
    files.push(await f.api(`/api/projects/${project.id}/files`, {
      name: large ? "Комплект чертежей.pdf" : `Материал ${i}.png`,
      contentType: large ? "application/pdf" : imageType, category: "result",
      stageId: stage.id, review: true, data: (large ? file : image).toString("base64"),
    }, f.admin, "POST", 201));
  }
  const [first, pdf] = files, last = files.at(-1);
  const previewPath = `/api/files/${pdf.id}/preview`;
  browser = await chromium.launch({
    executablePath: process.env.ITD_CHROMIUM || "/usr/bin/chromium", args: ["--no-sandbox"],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(75000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const cdp = await context.newCDPSession(page);
  const row = item => page.locator(`.ac-material[data-material-id="${item.review.materialId}"][data-version="${item.review.versionId}"]`);
  const active = item => row(item).locator('.ac-material-open[aria-current="true"]').waitFor();
  const pages = (data, item) => data.materials.find(m => m.id === item.review.materialId)
    .versions.find(v => v.id === item.review.versionId).viewedPageNumbers;
  async function waitForPage(item, n) {
    const until = Date.now() + 15000;
    while (!pages(await state(), item).includes(n)) {
      assert.ok(Date.now() < until, "Displayed sheet was not registered: " + n);
      await delay(100);
    }
  }
  await page.goto(f.base + "/cabinet");
  await page.locator("#login-email").fill(client.email);
  await page.locator("#login-password").fill(f.password);
  await page.locator("#login-form .primary").click();
  await openProject(page, project.id, { client: true });
  await page.locator("#tab-review").click();
  await active(first);
  await page.getByText("Все страницы просмотрены", { exact: true }).waitFor();
  assert.equal(await page.locator(".ac-material").count(), materialCount);

  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false, latency, downloadThroughput: downloadRate, uploadThroughput: uploadRate,
  });
  // Only the first opening fails. The retry downloads the real bytes from the fixture.
  await page.route(f.base + previewPath, route => route.fulfill({ status: 503, body: "" }), { times: 1 });
  await button(page, "Согласовать и далее").click();
  await active(pdf);
  const status = page.locator(".ac-view-status");
  await status.filter({ hasText: "Не удалось загрузить материал" }).waitFor();
  const before = await state();
  assert.deepEqual(pages(before, pdf), []);
  const draft = before.draft.entries;
  assert.equal(draft.length, 1);
  assert.equal(draft[0].materialId, first.review.materialId);
  assert.equal(draft[0].versionId, first.review.versionId);
  assert.equal(draft[0].decision, "approved");
  const start = performance.now();
  await button(status, "Повторить открытие").click();
  await status.filter({ hasText: "Загрузка…" }).waitFor();
  assert.deepEqual(pages(await state(), pdf), []);
  await page.locator(".ac-sheet canvas").waitFor();
  await waitForPage(pdf, 1);
  const renderMs = Math.round(performance.now() - start);
  assert.ok(renderMs > 0.75 * 1000 * file.length / downloadRate, "Download throttle was not exercised");
  await page.getByLabel("Перейти на страницу").selectOption("17");
  await waitForPage(pdf, 17);
  const sheet = page.locator(".ac-sheet");
  const width = (await sheet.boundingBox()).width;
  await button(page.locator(".ac-view-tools"), "Увеличить масштаб").click();
  assert.ok((await sheet.boundingBox()).width >= width * 1.2);
  await page.getByText("Страница 17 из 24", { exact: true }).waitFor();
  await row(last).locator(".ac-material-open").click();
  await active(last);
  await waitForPage(last, 1);

  // Leave the large document while it is downloading again.
  const pendingRequest = page.waitForRequest(f.base + previewPath);
  await row(pdf).locator(".ac-material-open").click();
  const transfer = await pendingRequest;
  await status.filter({ hasText: "Загрузка…" }).waitFor();
  const cancelled = page.waitForEvent("requestfailed", { predicate: req => req === transfer });
  await row(last).locator(".ac-material-open").click();
  await cancelled;
  await active(last);
  await page.locator(".ac-sheet img").waitFor();
  await saved(page);
  const final = await state();
  assert.deepEqual(pages(final, pdf), [1, 17]);
  assert.deepEqual(pages(final, last), [1]);
  assert.deepEqual(final.draft.entries, draft);
  assert.deepEqual(errors, []);
  console.log("PASS ENV-01", JSON.stringify({
    browser: browser.version(), materials: materialCount, pages: pageCount, pdfBytes: file.length,
    downloadBytesPerSecond: downloadRate, uploadBytesPerSecond: uploadRate, latencyMs: latency,
    retryToFirstPageSavedMs: renderMs, httpError: 503, pageErrors: errors.length,
    viewedPdfPages: pages(final, pdf), savedDecisions: final.draft.entries.length,
  }));
} finally {
  await browser?.close();
  await f.close();
}
