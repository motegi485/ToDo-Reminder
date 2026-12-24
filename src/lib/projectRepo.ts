import { db } from './db';
import { ensureProjectMark } from './projectMarks';
import { deletionWrites, undoWrites, type DeletedRow, type DeleteProjectMode } from './projectRows';
import { ensurePushedFrom, scheduleSync } from './sync';
import type { Task } from '@/types';

/** 「元に戻す」に渡す控え。 */
export interface DeletedProject {
  name: string;
  rows: DeletedRow[];
}

/** 書いた行を次の push で必ず送る（端末の時計が戻っていても漏らさない）。 */
function pushWritten(written: Task[]): void {
  ensurePushedFrom(Math.min(...written.map((t) => t.updated_at)));
  scheduleSync();
}

/**
 * プロジェクトを削除する。対象は、その名前の削除されていない全行（同じ名前の印が 2 行あれば両方）。
 *
 *  - 'keep': 中身を「その他」へ移す。`status`・`completed_at`・`archived_at`・`sort_order` は変えない
 *  - 'purge': 中身も削除する（完了済み・アーカイブ・メモを含む）
 *
 * 完了ログは触らない（レポートの内訳は、完了した時点の名前のまま残す）。
 *
 * @returns 対象の行が無ければ（別の端末が先に削除したなど）null。
 */
export async function deleteProject(
  name: string,
  mode: DeleteProjectMode,
): Promise<DeletedProject | null> {
  let before: Task[] = [];
  let written: Task[] = [];
  // 注意: このトランザクション内に非 Dexie の await を足さないこと（途中オートコミットで破損する）。
  await db.transaction('rw', db.tasks, async () => {
    before = await db.tasks.where('project_name').equals(name).toArray();
    written = deletionWrites(before, mode, Date.now());
    await db.tasks.bulkPut(written);
  });
  if (written.length === 0) return null;
  pushWritten(written);
  const original = new Map(before.map((t) => [t.id, t]));
  return {
    name,
    rows: written.map(({ id, updated_at }) => {
      const { status, project_name } = original.get(id)!;
      return { id, status, project_name, written_at: updated_at };
    }),
  };
}

/**
 * deleteProject を取り消す。削除の後に変わった行（別の端末の編集を受け取った行など）には触らない。
 * @returns 戻した行数（印を含む）。
 */
export async function undoDeleteProject(deleted: DeletedProject): Promise<number> {
  let written: Task[] = [];
  await db.transaction('rw', db.tasks, async () => {
    const current = await db.tasks.bulkGet(deleted.rows.map((row) => row.id));
    written = undoWrites(deleted.rows, current, Date.now());
    if (written.length === 0) return;
    await db.tasks.bulkPut(written);
    // 中身だけが戻り、印が戻らないことがある（通知が出ている間に同期コードを切り替えたなど）。
    await ensureProjectMark(deleted.name);
  });
  if (written.length > 0) pushWritten(written);
  return written.length;
}
