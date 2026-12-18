import assert from "node:assert/strict";
import { drawing } from "./approval-demo.mjs";
import { action } from "./approval-navigation.mjs";
import { openProject } from "./browser-navigation.mjs";
import { ownershipFixture } from "./ownership-fixture.mjs";

const { chromium } = await import(process.env.ITD_PLAYWRIGHT_MODULE || "playwright");
const fixture = await ownershipFixture();
const [project] = fixture.projects;
const [stage] = project.stages;
const [client] = fixture.clients;
const scope = `/api/approval-center/projects/${project.id}/stages/${stage.id}`;
const state = () => fixture.api(scope, null, client.cookie);
let browser;

async function upload(number, changes = {}) {
  return fixture.api(`/api/projects/${project.id}/files`, {
    name: `План квартиры, версия ${number}.pdf`,
    contentType: "application/pdf",
    category: "result",
    stageId: stage.id,
    review: true,
    data: await drawing("План квартиры", 2, number > 1),
    ...changes,
  }, fixture.admin, "POST", 201);
}

async function requestCorrection(pageNumber, text, x) {
  const { materials: [material], draft } = await state();
  const version = material.currentVersion;
  await fixture.api(`/api/approval-center/versions/${version.id}/view`,
    { page: pageNumber }, client.cookie);
  const saved = await fixture.api(scope + "/draft", {
    expectedRevision: draft.revision,
    position: {},
    entries: [{
      materialId: material.id, versionId: version.id, expectedRevision: version.revision,
      decision: "changes_requested", comment: "",
      markers: [{ page: pageNumber, x, y: 0.4, body: text }],
    }],
  }, client.cookie, "PUT");
  await fixture.api(scope + "/submit", {
    expectedRevision: saved.revision, operationId: "source-comparison-" + version.id, confirm: true,
  }, client.cookie);
  return (await state()).materials[0].notes.find(note => note.body === text);
}

try {
  const first = await upload(1);
  const a = await requestCorrection(2, "Уточнить ширину проёма", 0.25);
  const second = await upload(2, {
    materialId: first.review.materialId, expectedVersionId: first.review.versionId,
    correctionReport: { description: "Промежуточный план", resolutions: [
      { noteId: a.id, fixed: false, explanation: "Проём ещё не исправлен." },
    ] },
  });
  const b = await requestCorrection(1, "Перенести розетку", 0.65);
  const third = await upload(3, {
    materialId: first.review.materialId, expectedVersionId: second.review.versionId,
    correctionReport: { description: "Оба замечания исправлены", resolutions: [
      { noteId: a.id, fixed: true, explanation: "Указана ширина проёма." },
      { noteId: b.id, fixed: true, explanation: "Розетка перенесена." },
    ] },
  });
  const { materials: [material] } = await state();
  assert.deepEqual(material.notes.map(n => [n.versionId, n.correctionVersionId]), [
    [first.review.versionId, third.review.versionId],
    [second.review.versionId, third.review.versionId],
  ]);
  browser = await chromium.launch({ executablePath: process.env.ITD_CHROMIUM, headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  page.setDefaultTimeout(9000);
  await page.goto(fixture.base + "/cabinet");
  await page.locator("#login-email").fill(client.email);
  await page.locator("#login-password").fill(fixture.password);
  await page.locator("#login-form button[type=submit]").click();
  await openProject(page, project.id, { client: true });
  await page.locator("#tab-review").click();
  await page.locator(".ac-sheet canvas").waitFor();
  await action(page, "Было / Стало");
  const picker = page.getByLabel("Проверяемое замечание");
  await picker.waitFor();
  for (const [note, sourceVersion] of [[a, 1], [b, 2]]) {
    const option = picker.locator(`option[value="${note.id}"]`);
    assert.equal(await option.textContent(), `Замечание №${note.number} · лист ${note.page} · v${sourceVersion}`);
  }
  const original = page.locator(".ac-compare-side").first();
  const correction = page.locator(".ac-compare-side").last();
  for (const [note, sourceVersion] of [[a, 1], [b, 2], [a, 1]]) {
    await picker.selectOption(String(note.id));
    await original.getByRole("heading", { name: "Было · v" + sourceVersion, exact: true }).waitFor();
    await original.getByText(`Страница ${note.page} из 2`, { exact: true }).waitFor();
    const pin = original.locator(".ac-sheet .ac-pin.is-located");
    await pin.waitFor();
    assert.ok(Math.abs((await pin.evaluate(el => parseFloat(el.style.left))) / 100 - note.x) < 0.001);
    await correction.getByRole("heading", { name: "Стало · v3", exact: true }).waitFor();
    await page.locator(".ac-compare-context").getByText(note.body, { exact: true }).waitFor();
  }
  console.log("Three versions, two source sheets and both original markers verified.");
} finally {
  await browser?.close();
  await fixture.close();
}
