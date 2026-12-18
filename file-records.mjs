import { decorateReviewFiles } from "./material-review.mjs";

// One projection for the project aggregate and the scoped file API.
export function projectFiles(db, projectId, user, scope) {
  const scoped = scope !== undefined;
  const rows = db
    .prepare(
      `SELECT f.id,f.projectId,f.name,f.contentType,f.category,f.stageId,f.size
       FROM files f WHERE f.projectId=?
       ${scoped ? "AND f.stageId IS ?" : ""}
       ${user.role === "admin" ? "" : "AND EXISTS(SELECT 1 FROM review_versions v WHERE v.fileId=f.id)"}
       ORDER BY f.id`,
    )
    .all(projectId, ...(scoped ? [scope] : []));
  return decorateReviewFiles(db, rows);
}
