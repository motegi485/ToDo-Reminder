import type { SortOrder, Task } from '@/types';

export interface SortableProjectGroup {
  name: string | null;
  remaining: number;
  oldestCreatedAt: number;
}

/**
 * プロジェクトの表示順比較（表示順設定を適用）。
 * 同値の場合は 0 を返す。タイブレークは呼び出し側（useProjectGroups）が
 * 前回の表示順を優先して行うため、ここでは行わない
 * （残りタスク数などが同点になっただけで意図せず並び替わって見えるのを防ぐため）。
 */
export function compareProjectGroups(
  a: SortableProjectGroup,
  b: SortableProjectGroup,
  order: SortOrder,
): number {
  switch (order) {
    case 'created_desc':
      return b.oldestCreatedAt - a.oldestCreatedAt;
    case 'created_asc':
      return a.oldestCreatedAt - b.oldestCreatedAt;
    case 'count_asc':
      return a.remaining - b.remaining;
    case 'count_desc':
      return b.remaining - a.remaining;
    case 'name_asc':
      return (a.name ?? '').localeCompare(b.name ?? '', 'ja');
  }
}

/** 手動並べ替えの表示順キー。sort_order が未設定（従来データ）なら created_at にフォールバックする。 */
export function taskOrderKey(t: Task): number {
  return t.sort_order ?? t.created_at;
}

/**
 * 一覧に出す行か。出すのは「未完了のタスク」と「削除されていないメモ」
 * （旧版で完了にされたメモも出す。status だけで絞るとどの画面にも出なくなる）。
 * 完了したタスクは完了済み画面に出る。
 */
export function isListedRow(t: Task): boolean {
  if (t.kind === 'memo') return t.status !== 'deleted';
  return t.kind == null && t.status === 'active';
}

/**
 * プロジェクト内の一覧の行と表示順。
 * effective（sort_order ?? created_at）の降順。手動ドラッグで並べ替え可能、
 * 新規タスクは常に最上部（createTask が最大 effective より大きい値を割り当てる）。
 */
export function sortTasksInGroup(tasks: Task[]): Task[] {
  return tasks.filter(isListedRow).sort((a, b) => taskOrderKey(b) - taskOrderKey(a));
}
