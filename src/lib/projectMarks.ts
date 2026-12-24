import { db } from './db';
import { generateId } from './id';
import { missingMarks } from './projectRows';
import { storage } from './storage';
import type { Task } from '@/types';

/**
 * プロジェクトの印（`kind = 'project'` の `tasks` の 1 行）を作る。
 *
 * どちらの関数も、`tasks` を書ける Dexie のトランザクションの中から呼ぶこと。sync.ts が読むので、
 * ここから sync.ts・taskRepo.ts を import しない。
 */

function buildMark(name: string, createdAt: number, syncCode: string, updatedAt: number): Task {
  return {
    id: generateId(),
    sync_code: syncCode,
    // 名前の正は project_name。title は旧版の表示と D1 の NOT NULL のためで、この版は読まない。
    title: name,
    project_name: name,
    // 'active' なら、サーバーの掃除（30 日・365 日）に掛からない。
    // リマインダーが無いので、通知の対象にもならない。
    type: 'simple',
    status: 'active',
    current_value: null,
    target_value: null,
    due_date: null,
    reminder_offset: null,
    reminder_time: null,
    recurrence_rule: null,
    sort_order: null,
    created_at: createdAt,
    updated_at: updatedAt,
    tz_offset: null,
    color: null,
    kind: 'project',
    memo_type: null,
    memo_value: null,
    subtasks: null,
    completed_at: null,
    archived_at: null,
  };
}

/** `rows` にある名前のうち、印が無いものに作る。作ったら true。 */
export async function addMissingMarks(rows: Task[], syncCode: string): Promise<boolean> {
  const missing = missingMarks(rows);
  if (missing.length === 0) return false;
  // push カーソルより古い値では送られない（端末の時計が戻ったとき）。
  const updatedAt = Math.max(Date.now(), storage.getLastPushedAt() + 1);
  await db.tasks.bulkAdd(
    missing.map(({ name, createdAt }) => buildMark(name, createdAt, syncCode, updatedAt)),
  );
  return true;
}

/** 行を保存した後に呼ぶ。保存先のプロジェクトに印が無ければ作る。 */
export async function ensureProjectMark(name: string | null): Promise<void> {
  if (name === null) return;
  const rows = await db.tasks.where('project_name').equals(name).toArray();
  await addMissingMarks(rows, storage.getSyncCode() ?? '');
}
