import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ownershipFixture } from "./tests/ownership-fixture.mjs";
import { fixtures } from "./tests/preview-fixtures.mjs";

test("only the original client's exact retry replays a returned correction without files", async t => {
  const f = await ownershipFixture();
  t.after(() => f.close());
  const [project] = f.projects, [stage] = project.stages;
  const [client, other] = f.clients;
  const scope = `/api/approval-center/projects/${project.id}/stages/${stage.id}`;
  const note = async () => (await f.api(scope, null, client.cookie)).materials[0].notes[0];
  const [name, contentType, bytes] = fixtures[0];
  const upload = extra => f.api(`/api/projects/${project.id}/files`, {
    name, contentType, data: bytes.toString("base64"), category: "result", stageId: stage.id, ...extra,
  }, f.admin, "POST", 201);
  const { review: original } = await upload({ review: true });
  const draft = await f.api(scope + "/draft", {
    expectedRevision: 0, position: {}, entries: [{
      materialId: original.materialId, versionId: original.versionId, expectedRevision: original.revision,
      decision: "changes_requested", comment: "",
      markers: [{ page: 1, x: 0.3, y: 0.4, body: "Уточнить высоту" }],
    }],
  }, client.cookie, "PUT");
  await f.api(scope + "/submit", {
    expectedRevision: draft.revision, confirm: true, operationId: randomUUID(),
  }, client.cookie);
  const { id } = await note();
  const fix = (expectedVersionId, explanation) => upload({
    materialId: original.materialId, expectedVersionId,
    correctionReport: { description: explanation, resolutions: [{ noteId: id, fixed: true, explanation }] },
  });
  const v2 = await fix(original.versionId, "1000 мм");
  await f.api(`/api/approval-center/versions/${v2.review.versionId}/view`, {page:1, confirm:true}, client.cookie);
  const state = () => f.api(scope, null, client.cookie);
  const approval = {
    materialId: original.materialId, versionId: v2.review.versionId, expectedRevision: v2.review.revision,
    decision: "approved", comment: "", markers: [],
  };
  const save = async entry => f.api(scope + "/draft", {
    expectedRevision: (await state()).draft.revision, position: {}, entries: [entry],
  }, client.cookie, "PUT");
  const prepared = await save(approval);
  const path = `/api/approval-center/notes/${id}/events`;
  const request = {
    type: "reopened", body: "Требуется 1100 мм", attachments: [],
    expectedRevision: (await note()).revision, versionId: v2.review.versionId,
  };
  await f.api(path, { ...request, body: "  " }, client.cookie, "POST", 400);
  await f.api(path, request, client.cookie);
  const returned = await note();
  assert.equal(returned.status, "reopened");
  assert.equal(returned.revision, request.expectedRevision + 1);
  assert.equal(returned.history.at(-1).versionId, request.versionId);
  assert.equal(returned.versionId, original.versionId);
  assert.deepEqual(await f.api(path, request, client.cookie), { ok: true, replayed: true });
  await f.api(path, request, other.cookie, "POST", 403);
  await f.api(path, request, f.admin, "POST", 403);
  await f.api(path, { ...request, body: "Другой текст" }, client.cookie, "POST", 409);
  await f.api(path, { ...request, type: "reply" }, client.cookie, "POST", 409);
  assert.deepEqual(await note(), returned);

  // An old approval from a second tab must not silently override this return.
  const pending = await state();
  assert.deepEqual(pending.conflicts, [original.materialId]);
  await f.api(scope + "/submit", {
    expectedRevision: prepared.revision, confirm: true, operationId: randomUUID(),
  }, client.cookie, "POST", 409);
  assert.equal((await state()).packages.length, 1);
  const workspace = () => f.api("/api/admin/workspace?timeZone=Europe%2FMoscow", null, f.admin);
  assert.equal((await workspace()).attention[0].lastClientMessage.body, request.body);
  assert.equal((await workspace()).waiting.length, 0);
  const active = pending.materials[0].currentVersion.file.review.reopenedEventId;
  assert.equal(active, returned.history.at(-1).id);
  await save({ ...approval, acceptedReopen: active });
  assert.deepEqual((await state()).conflicts, []);
  await save({ ...approval, decision: "changes_requested", comment: request.body });
  assert.deepEqual((await state()).conflicts, []);
  await fix(request.versionId, "1100 мм");
  assert.equal((await workspace()).attention.length, 0);
  assert.equal((await workspace()).waiting[0].versionNumber, 3);
  const corrected = await note();
  await f.api(path, request, client.cookie, "POST", 409);
  // Even the latest note revision cannot authorize a return against an archived file.
  await f.api(path, { ...request, expectedRevision: corrected.revision }, client.cookie, "POST", 409);
  assert.deepEqual(await note(), corrected);
  assert.equal(corrected.status, "fixed");
  assert.equal(f.rows("SELECT id FROM review_events WHERE type='annotation_reopened'").length, 1);
});
