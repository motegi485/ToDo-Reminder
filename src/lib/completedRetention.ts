// 完了済みタスクの削除の期限（project_knowledge/requirements/completed-tasks.md 4.1）。
//
// `npm test` から直接読むため import を持たない。保持日数と開始日は引数で受け取る
// （呼び出し側は CONSTANTS.COMPLETED_RETENTION_DAYS / COMPLETED_PURGE_START_MS を渡す）。
// **サーバーの掃除の条件と同じ式にすること。**

const DAY_MS = 86_400_000;

/** 判定に使う列だけを持つ形。`Task` はそのまま渡せる。 */
export interface RetentionTarget {
  status: string;
  updated_at: number;
  completed_at?: number | null;
  archived_at?: number | null;
  recurrence_rule?: unknown;
  kind?: string | null;
}

/**
 * 削除の期限（ms）。自動削除の対象外（完了でない・繰り返し・アーカイブ・`kind` のある行）は null。
 *
 *   期限 = max( max(completed_at ?? updated_at, updated_at) + 保持日数, 開始日 )
 */
export function completedPurgeAt(
  task: RetentionTarget,
  retentionDays: number,
  purgeStartMs: number,
): number | null {
  if (task.status !== 'completed') return null;
  if (task.recurrence_rule != null || task.archived_at != null || task.kind != null) return null;
  const last = Math.max(task.completed_at ?? task.updated_at, task.updated_at);
  return Math.max(last + retentionDays * DAY_MS, purgeStartMs);
}

/** 「あと N 日」の N。0 以下は期限を過ぎている（まもなく削除）。対象外は null。 */
export function daysUntilPurge(
  task: RetentionTarget,
  now: number,
  retentionDays: number,
  purgeStartMs: number,
): number | null {
  const purgeAt = completedPurgeAt(task, retentionDays, purgeStartMs);
  if (purgeAt === null) return null;
  // `+ 0` は Math.ceil が返す -0 を 0 にするため。
  return Math.ceil((purgeAt - now) / DAY_MS) + 0;
}
