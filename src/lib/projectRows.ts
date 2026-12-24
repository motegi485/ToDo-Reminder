// プロジェクトに関する行の選び方（純粋関数）。`npm test` から直接読むため import を持たない。
//
// プロジェクトの同一性は `project_name` の文字列一致。印（kind = 'project' の行）は「この名前の
// プロジェクトがある」ことだけを表し、中身が 0 行になってもプロジェクトを残すためにある。
// 2 台が同時に作ると同じ名前の印が 2 行できるが、名前で畳むので片づけない。

/** 判定に使う列だけを持つ形。`Task` はそのまま渡せる。 */
export interface ProjectRow {
  project_name: string | null;
  kind?: string | null;
  status: string;
  created_at: number;
}

const isMark = (row: { kind?: string | null }): boolean => row.kind === 'project';

/** この版が知っている種別（タスク・メモ・印）か。知らない種別の行はどの画面にも出さない。 */
const isKnownKind = (row: { kind?: string | null }): boolean =>
  row.kind == null || row.kind === 'memo' || isMark(row);

export interface ProjectRows<T> {
  /** null は未分類（「その他」）。 */
  name: string | null;
  /** タスク（完了済みを含む）とメモ。印は入れない。 */
  rows: T[];
  /** 印も含めた最古の作成時刻。印があるので、行が消えても表示順が変わらない。 */
  oldestCreatedAt: number;
}

/** 一覧に出すプロジェクト = 削除されていない行（印・タスク・メモ）が 1 つ以上ある名前。 */
export function groupByProject<T extends ProjectRow>(rows: readonly T[]): ProjectRows<T>[] {
  const groups = new Map<string | null, ProjectRows<T>>();
  for (const row of rows) {
    if (row.status === 'deleted' || !isKnownKind(row)) continue;
    // 名前の無い印で「その他」を作らない。
    if (isMark(row) && row.project_name === null) continue;
    let group = groups.get(row.project_name);
    if (!group) {
      group = { name: row.project_name, rows: [], oldestCreatedAt: row.created_at };
      groups.set(row.project_name, group);
    }
    group.oldestCreatedAt = Math.min(group.oldestCreatedAt, row.created_at);
    if (!isMark(row)) group.rows.push(row);
  }
  return [...groups.values()];
}

/** 削除されていない行があるのに印が無い名前と、その印に入れる作成時刻。 */
export function missingMarks(rows: readonly ProjectRow[]): { name: string; createdAt: number }[] {
  const marked = new Set(
    rows.filter((row) => isMark(row) && row.status !== 'deleted').map((row) => row.project_name),
  );
  const missing: { name: string; createdAt: number }[] = [];
  for (const { name, oldestCreatedAt } of groupByProject(rows)) {
    if (name !== null && !marked.has(name)) missing.push({ name, createdAt: oldestCreatedAt });
  }
  return missing;
}

export interface ProjectContents {
  active: number;
  done: number;
  archived: number;
  memo: number;
  total: number;
}

/** 削除の確認画面に出す件数。`rows` は groupByProject の rows（印と削除済みを含まない）。 */
export function countContents(
  rows: readonly (ProjectRow & { archived_at?: number | null; recurrence_rule?: unknown })[],
): ProjectContents {
  const counts = { active: 0, done: 0, archived: 0, memo: 0, total: rows.length };
  for (const row of rows) {
    if (row.kind === 'memo') counts.memo++;
    else if (row.status !== 'completed') counts.active++;
    // 繰り返しはアーカイブできない（完了済み画面の分け方と同じ）。
    else if (row.archived_at != null && !row.recurrence_rule) counts.archived++;
    else counts.done++;
  }
  return counts;
}

/** 'keep' = プロジェクトだけ削除（中身は「その他」へ）、'purge' = 中身ごと削除。 */
export type DeleteProjectMode = 'keep' | 'purge';

interface WritableRow extends ProjectRow {
  id: string;
  updated_at: number;
}

/**
 * 行ごとに異なる `updated_at` を、元の新旧の順を保って付ける。
 *
 * 元の値より必ず大きくする。時計が進んだ端末から受け取った行（未来の時刻）に今の時刻を書くと、
 * サーバーの LWW に負けて、その行だけ変更が取り消される。
 */
function stamp<T extends WritableRow>(rows: readonly T[], now: number, change: Change<T>): T[] {
  let at = now - 1;
  return [...rows]
    .sort((a, b) => a.updated_at - b.updated_at)
    .map((row) => {
      at = Math.max(at, row.updated_at) + 1;
      return { ...row, ...change(row), updated_at: at };
    });
}

type Change<T> = (row: T) => Partial<ProjectRow> & { title?: string };

/**
 * 中身を先、印を最後にして書く（印の `updated_at` を最大にする）。
 *
 * 送信は `updated_at` の古い順に何回かに分かれる（sync.ts の pushInChunks）。印が先に届いた状態で
 * 途切れると、その間に開いた別の端末が「行はあるのに印が無い」と見て古い名前の印を作り直し、
 * 残りが届いた後も空のプロジェクトが残る。
 */
function stampMarksLast<T extends WritableRow>(rows: readonly T[], now: number, change: Change<T>): T[] {
  const contents = stamp(rows.filter((row) => !isMark(row)), now, change);
  const marksFrom = contents.reduce((max, row) => Math.max(max, row.updated_at + 1), now);
  return [...contents, ...stamp(rows.filter(isMark), marksFrom, change)];
}

/** プロジェクトの削除で書く行。`rows` はその名前の全行（印を含む）。 */
export function deletionWrites<T extends WritableRow>(
  rows: readonly T[],
  mode: DeleteProjectMode,
  now: number,
): T[] {
  return stampMarksLast(
    rows.filter((row) => row.status !== 'deleted'),
    now,
    (row) => (mode === 'keep' && !isMark(row) ? { project_name: null } : { status: 'deleted' }),
  );
}

/** 名前の変更で書く行。`rows` は元の名前の全行（印と削除済みを含む）。印は title も合わせる。 */
export function renameWrites<T extends WritableRow>(rows: readonly T[], newName: string, now: number): T[] {
  return stampMarksLast(rows, now, (row) =>
    isMark(row) ? { project_name: newName, title: newName } : { project_name: newName },
  );
}

/** 「元に戻す」のための控え。 */
export interface DeletedRow {
  id: string;
  /** 書く前の値。 */
  status: string;
  project_name: string | null;
  /** 削除で書いた `updated_at`。 */
  written_at: number;
}

/**
 * プロジェクトの削除を取り消すときに書く行。`current` は今の行。
 * 削除の後に変わった行（別の端末の編集を受け取った行など）と、消えた行には触らない。
 *
 * ふつうは、削除とは逆に印が先になる（中身だけが先に届くと、別の端末が同じ名前の印をもう 1 行作る）。
 * ただし中身の時刻は印に合わせて進めない。印が未来の時刻のとき（時計が進んだ端末の行があった
 * とき）に中身まで未来になると、その直後の編集がサーバーの LWW に負ける。その場合は印のほうが
 * 後になり、送信が途切れた間に別の端末が印をもう 1 行作ることがある（一覧では 1 つに見える）。
 */
export function undoWrites<T extends WritableRow>(
  deleted: readonly DeletedRow[],
  current: readonly (T | undefined)[],
  now: number,
): T[] {
  const before = new Map(deleted.map((row) => [row.id, row]));
  const untouched = current.filter(
    (row): row is T => row !== undefined && before.get(row.id)?.written_at === row.updated_at,
  );
  const restore = (row: T) => {
    const { status, project_name } = before.get(row.id)!;
    return { status, project_name };
  };
  const marks = stamp(untouched.filter(isMark), now, restore);
  const contents = stamp(untouched.filter((row) => !isMark(row)), now + marks.length, restore);
  return [...marks, ...contents];
}
