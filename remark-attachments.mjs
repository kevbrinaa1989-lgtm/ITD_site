import { createHash, randomBytes } from "node:crypto";
import { closeSync, fsyncSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { decodeUpload } from "./upload-content.mjs";

const descriptor = ({id, name, size, contentType}) => ({id, name, size, contentType});
const descriptorsIn = entries => entries.flatMap(e =>
  [...(e.attachments || []), ...e.markers.flatMap(n => n.attachments || [])]);
const publicationColumns = new Set(["eventId", "noteId", "noteEventId"]);

export function createRemarkAttachments({db, folder, review, fail}) {
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  db.exec(`
    CREATE TABLE IF NOT EXISTS approval_remark_attachments (
      id INTEGER PRIMARY KEY AUTOINCREMENT, versionId INTEGER NOT NULL REFERENCES review_versions(id),
      authorId INTEGER NOT NULL REFERENCES users(id), operationId TEXT NOT NULL,
      name TEXT NOT NULL, contentType TEXT NOT NULL, size INTEGER NOT NULL, digest TEXT NOT NULL,
      path TEXT UNIQUE, createdAt INTEGER NOT NULL, savedInDraft INTEGER NOT NULL DEFAULT 0,
      discarded INTEGER NOT NULL DEFAULT 0, eventId INTEGER REFERENCES review_events(id),
      noteId INTEGER REFERENCES approval_notes(id), noteEventId INTEGER REFERENCES approval_note_events(id),
      sortOrder INTEGER, UNIQUE(authorId,operationId),
      CHECK ((noteId IS NULL AND noteEventId IS NULL) OR eventId IS NOT NULL)
    );
    CREATE INDEX IF NOT EXISTS remark_attachment_events ON approval_remark_attachments(eventId,sortOrder);
    CREATE INDEX IF NOT EXISTS remark_attachment_notes ON approval_remark_attachments(noteId,sortOrder);
    CREATE INDEX IF NOT EXISTS remark_attachment_note_history ON approval_remark_attachments(noteEventId,sortOrder);
    CREATE INDEX IF NOT EXISTS remark_attachment_staging ON approval_remark_attachments(createdAt)
      WHERE eventId IS NULL AND savedInDraft=0 AND discarded=0;
    CREATE TRIGGER IF NOT EXISTS published_remark_attachments_no_update BEFORE UPDATE ON approval_remark_attachments
      WHEN OLD.eventId IS NOT NULL BEGIN SELECT RAISE(ABORT,'Published attachment is immutable'); END;
    CREATE TRIGGER IF NOT EXISTS published_remark_attachments_no_delete BEFORE DELETE ON approval_remark_attachments
      WHEN OLD.eventId IS NOT NULL BEGIN SELECT RAISE(ABORT,'Published attachment is immutable'); END;
  `);
  function accessVersion(versionId, user) {
    const v = get(`SELECT m.projectId FROM review_versions v
      JOIN review_materials m ON m.id=v.materialId WHERE v.id=?`, versionId);
    if (!v) fail(404, "Версия не найдена");
    review.access(v.projectId, user, fail);
  }
  function find(id) {
    return get("SELECT * FROM approval_remark_attachments WHERE id=?", id);
  }
  function removeBlob(path) {
    if (!/^[a-f0-9]{48}$/.test(path)) throw new Error("Некорректный путь вложения");
    try { unlinkSync(join(folder, path)); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  // Commit retirement before unlinking. Interrupted cleanup can safely run again.
  function clearDiscarded() {
    for (const f of all("SELECT id,path FROM approval_remark_attachments WHERE discarded=1 AND path IS NOT NULL")) {
      removeBlob(f.path);
      run("UPDATE approval_remark_attachments SET path=NULL WHERE id=?", f.id);
    }
  }
  function upload(versionId, user, b) {
    if (Object.keys(b).some(k => !["operationId","name","contentType","data"].includes(k)) ||
        typeof b.operationId !== "string" || !b.operationId.trim() || b.operationId.length > 100)
      fail(400, "Не указан идентификатор загрузки");
    accessVersion(versionId, user);
    const bytes = decodeUpload(b, fail);
    const digest = createHash("sha256").update(bytes).digest("hex");
    // Only abandoned uploads still outside a saved draft or comment expire.
    run(`UPDATE approval_remark_attachments SET discarded=1
      WHERE eventId IS NULL AND savedInDraft=0 AND discarded=0 AND createdAt<?`, Date.now() - 7 * 86400000);
    clearDiscarded();
    let written;
    try {
      return review.transaction(() => {
        const old = get("SELECT * FROM approval_remark_attachments WHERE authorId=? AND operationId=?", user.id, b.operationId);
        if (old) {
          if (old.discarded || old.versionId !== versionId || old.name !== b.name ||
              old.contentType !== b.contentType || old.digest !== digest)
            fail(409, "Эта загрузка отменена или её данные изменились. Выберите файл заново.");
          return descriptor(old);
        }
        const path = randomBytes(24).toString("hex");
        const id = run(`INSERT INTO approval_remark_attachments
          (versionId,authorId,operationId,name,contentType,size,digest,path,createdAt) VALUES(?,?,?,?,?,?,?,?,?)`,
          versionId, user.id, b.operationId, b.name, b.contentType, bytes.length, digest, path, Date.now()).lastInsertRowid;
        const fd = openSync(join(folder, path), "wx", 0o600);
        written = path;
        try {
          writeFileSync(fd, bytes);
          fsyncSync(fd);
        } finally { closeSync(fd); }
        return descriptor(find(id));
      });
    } catch (error) {
      if (written) removeBlob(written);
      throw error;
    }
  }
  function attachedTo(column, parentId) {
    if (!publicationColumns.has(column)) throw new Error("Неизвестная связь вложения");
    return all(`SELECT id,name,size,contentType FROM approval_remark_attachments WHERE ${column}=? ORDER BY sortOrder`, parentId);
  }
  function checkedRows(items, versionId, user, seen = new Set()) {
    if (!Array.isArray(items)) fail(400, "Нужен список вложений замечания");
    if (items.length && user.role !== "client") fail(403, "Вложения добавляет клиент проекта");
    return items.map(item => {
      if (!Number.isSafeInteger(item?.id) || item.id < 1 || seen.has(item.id))
        fail(400, "Некорректное или повторяющееся вложение");
      seen.add(item.id);
      const f = find(item.id);
      if (!f || f.discarded || f.authorId !== user.id || f.versionId !== versionId)
        fail(404, "Вложение недоступно для этого замечания");
      return f;
    });
  }
  function draftFiles(items, versionId, user, seen) {
    return checkedRows(items, versionId, user, seen).map(f => {
      if (f.eventId !== null) fail(409, "Вложение уже отправлено");
      return descriptor(f);
    });
  }
  function replaceDraft(previous, next) {
    const kept = new Set(descriptorsIn(next).map(f => f.id));
    for (const {id} of descriptorsIn(previous)) {
      if (!kept.delete(id))
        run("UPDATE approval_remark_attachments SET discarded=1,savedInDraft=0 WHERE id=? AND eventId IS NULL", id);
    }
    for (const id of kept) {
      const claimed = run(`UPDATE approval_remark_attachments SET savedInDraft=1
        WHERE id=? AND savedInDraft=0 AND eventId IS NULL AND discarded=0`, id);
      if (!claimed.changes) fail(409, "Вложение уже сохранено в другом черновике. Прикрепите файл заново.");
    }
  }
  function immediate(items, versionId, user) {
    const files = checkedRows(items === undefined ? [] : items, versionId, user);
    if (files.some(f => f.savedInDraft)) fail(409, "Вложение уже добавлено к черновику решения");
    const prior = files.find(f => f.eventId !== null);
    if (prior) {
      const sent = attachedTo("eventId", prior.eventId);
      if (sent.length !== files.length || files.some((f, i) => sent[i].id !== f.id))
        fail(409, "Состав ранее отправленного сообщения изменился");
    }
    return {files, prior};
  }
  function publish(files, eventId, {noteId=null, noteEventId=null} = {}) {
    for (const [order, f] of (files || []).entries()) {
      const result = run(`UPDATE approval_remark_attachments SET eventId=?,noteId=?,noteEventId=?,sortOrder=?,savedInDraft=0
        WHERE id=? AND discarded=0 AND eventId IS NULL`, eventId, noteId, noteEventId, order, f.id);
      if (!result.changes) fail(409, "Вложение изменилось. Обновите замечание.");
    }
  }
  async function handle({req,res,path,method,user,body,json}) {
    let match = path.match(/^\/api\/approval-center\/versions\/(\d+)\/attachments$/);
    if (match && method === "POST") {
      if (user.role !== "client") fail(403, "Вложения добавляет клиент проекта");
      accessVersion(+match[1], user);
      review.throttle(user, fail);
      const input = await body(req);
      json(res, 201, {attachment: upload(+match[1], user, input)});
      return true;
    }
    match = path.match(/^\/api\/approval-center\/attachments\/(\d+)(\/download)?$/);
    if (!match) return false;
    const f = find(+match[1]);
    if (!f) fail(404, "Вложение не найдено");
    accessVersion(f.versionId, user);
    if (!f.eventId && f.authorId !== user.id) fail(404, "Вложение не найдено");
    if (!match[2] && method === "DELETE") {
      if (f.eventId || f.authorId !== user.id) fail(403, "Отправленное вложение сохраняется в истории");
      if (f.savedInDraft) fail(409, "Уберите вложение из черновика и сохраните его");
      run("UPDATE approval_remark_attachments SET discarded=1 WHERE id=?", f.id);
      clearDiscarded();
      json(res, 200, {ok:true});
      return true;
    }
    if (match[2] && method === "GET") {
      if (f.discarded || !f.path || !/^[a-f0-9]{48}$/.test(f.path)) fail(404, "Вложение не найдено");
      const bytes = readFileSync(join(folder, f.path));
      res.writeHead(200, {
        "Content-Type": f.contentType,
        "Content-Disposition": `attachment; filename="download.${f.name.split(".").pop().toLowerCase()}"; filename*=UTF-8''${encodeURIComponent(f.name).replace(/'/g, "%27")}`,
        "Cache-Control": "no-store",
        "Content-Length": bytes.length,
      });
      res.end(bytes);
      return true;
    }
    fail(405, "Метод не поддерживается");
  }
  return {handle, draftFiles, replaceDraft, clearDiscarded, immediate, publish, attachedTo};
}
