// プロジェクトの行の選び方のテスト（依存なし: Node 標準の node:test）。
//
//   npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  countContents,
  deletionWrites,
  groupByProject,
  missingMarks,
  renameWrites,
  undoWrites,
  type DeletedRow,
} from '../src/lib/projectRows.ts';

const T = Date.parse('2027-03-01T10:00:00+09:00');

interface Row {
  id: string;
  project_name: string | null;
  kind: string | null;
  status: string;
  created_at: number;
  updated_at: number;
  archived_at: number | null;
  recurrence_rule: unknown;
}

const task = (id: string, project_name: string | null, patch: Partial<Row> = {}): Row => ({
  id,
  project_name,
  kind: null,
  status: 'active',
  created_at: T,
  updated_at: T,
  archived_at: null,
  recurrence_rule: null,
  ...patch,
});
const memo = (id: string, name: string | null, patch: Partial<Row> = {}) => task(id, name, { kind: 'memo', ...patch });
const mark = (id: string, name: string | null, patch: Partial<Row> = {}) => task(id, name, { kind: 'project', ...patch });

const names = (rows: Row[]) => groupByProject(rows).map((g) => g.name);
const byId = (rows: Row[]) => Object.fromEntries(rows.map((r) => [r.id, r]));

test('一覧に出すのは、削除されていない印・タスク・メモが 1 つ以上ある名前', () => {
  assert.deepEqual(names([mark('m', '空'), task('a', '仕事', { status: 'completed' }), memo('b', 'メモだけ'), task('c', null)]), ['空', '仕事', 'メモだけ', null]);
  assert.deepEqual(names([mark('m', '消した', { status: 'deleted' }), task('a', '消した', { status: 'deleted' })]), []);
});

test('旧版で完了にされた印も、プロジェクトがあることを表す', () => {
  assert.deepEqual(names([mark('m', '空', { status: 'completed' })]), ['空']);
  assert.deepEqual(missingMarks([mark('m', '空', { status: 'completed' })]), []);
});

test('知らない種別の行と、名前の無い印は、グループを作らず中身にも入れない', () => {
  assert.deepEqual(names([task('x', '未来', { kind: 'future' }), mark('m', null)]), []);
  assert.deepEqual(missingMarks([task('x', '未来', { kind: 'future' })]), []);
  const [group] = groupByProject([mark('m', '仕事'), task('x', '仕事', { kind: 'future' }), task('a', '仕事')]);
  assert.deepEqual(group!.rows.map((r) => r.id), ['a']);
});

test('同じ名前の印が 2 行あっても 1 つに畳み、最古の作成時刻は印も含めて決める', () => {
  const groups = groupByProject([mark('m1', '仕事', { created_at: T - 5 }), task('a', '仕事'), mark('m2', '仕事')]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0]!.oldestCreatedAt, T - 5);
});

test('kind の無い既存の行はタスクとして扱う', () => {
  const { kind: _none, ...old } = task('a', '仕事');
  assert.deepEqual(names([old as Row]), ['仕事']);
  assert.deepEqual(missingMarks([old]), [{ name: '仕事', createdAt: T }]);
});

test('印が無い名前だけに作り、作成時刻はその名前の最古の値にする', () => {
  const rows = [
    task('a', '仕事', { created_at: T + 1 }),
    memo('b', '仕事', { created_at: T - 9 }),
    task('old', '仕事', { created_at: T - 99, status: 'deleted' }),
    task('c', '家のこと'),
    mark('m', '家のこと'),
    task('d', null),
    mark('gone', '消した', { status: 'deleted' }),
  ];
  assert.deepEqual(missingMarks(rows), [{ name: '仕事', createdAt: T - 9 }]);
});

test('削除済みの印しか無く、中身が残っている名前には作る', () => {
  assert.deepEqual(missingMarks([mark('m', '仕事', { status: 'deleted' }), task('a', '仕事')]), [{ name: '仕事', createdAt: T }]);
});

test('件数: 旧版で完了にされたメモはメモ、アーカイブの値が残った繰り返しと未完了は数え分ける', () => {
  const rows = [
    task('a', '仕事'),
    task('left', '仕事', { archived_at: T }),
    task('b', '仕事', { status: 'completed' }),
    task('r', '仕事', { status: 'completed', archived_at: T, recurrence_rule: { type: 'daily' } }),
    task('c', '仕事', { status: 'completed', archived_at: T }),
    memo('d', '仕事'),
    memo('e', '仕事', { status: 'completed' }),
  ];
  assert.deepEqual(countContents(rows), { active: 2, done: 2, archived: 1, memo: 2, total: 7 });
  assert.equal(countContents([]).total, 0);
});

const contents = (): Row[] => [
  mark('m1', '仕事', { updated_at: T - 100 }),
  task('done', '仕事', { status: 'completed', updated_at: T - 50 }),
  task('arc', '仕事', { status: 'completed', archived_at: T - 40, updated_at: T - 60 }),
  memo('memo', '仕事', { updated_at: T - 10 }),
  task('gone', '仕事', { status: 'deleted', updated_at: T - 5 }),
  mark('m2', '仕事', { updated_at: T - 1 }),
];

test('プロジェクトだけ削除: 印は両方とも削除し、中身は名前だけを外す', () => {
  const written = byId(deletionWrites(contents(), 'keep', T));
  assert.deepEqual(Object.keys(written).sort(), ['arc', 'done', 'm1', 'm2', 'memo']);
  assert.deepEqual([written.m1!.status, written.m2!.status], ['deleted', 'deleted']);
  assert.deepEqual([written.m1!.project_name, written.m2!.project_name], ['仕事', '仕事']);
  for (const id of ['done', 'arc', 'memo']) assert.equal(written[id]!.project_name, null);
  const { updated_at: _a, project_name: _b, ...rest } = written.arc!;
  const { updated_at: _c, project_name: _d, ...original } = contents()[2]!;
  assert.deepEqual(rest, original);
});

test('中身ごと削除: 完了済み・アーカイブ・メモも削除し、名前は残す', () => {
  const written = deletionWrites(contents(), 'purge', T);
  assert.equal(written.length, 5);
  assert.ok(written.every((r) => r.status === 'deleted' && r.project_name === '仕事'));
});

/** 送信と同じ順（updated_at の昇順）に並べた id。 */
const sendOrder = (rows: Row[]) => [...rows].sort((a, b) => a.updated_at - b.updated_at).map((r) => r.id);

test('削除と名前の変更: 中身は元の順を保ち、印は最後に送られる', () => {
  for (const mode of ['keep', 'purge'] as const) {
    const written = deletionWrites(contents(), mode, T);
    assert.deepEqual(sendOrder(written), ['arc', 'done', 'memo', 'm1', 'm2']);
    assert.deepEqual(written.map((r) => r.updated_at), [T, T + 1, T + 2, T + 3, T + 4]);
  }
  // 名前の変更は削除済みの行も対象にする。
  assert.deepEqual(sendOrder(renameWrites(contents(), '会社', T)), ['arc', 'done', 'memo', 'gone', 'm1', 'm2']);
});

test('削除と名前の変更: 未来の時刻の行や印があっても、元の値より必ず大きく、印は最後のまま', () => {
  const futureRow = [...contents(), task('future', '仕事', { updated_at: T + 60_000 })];
  const futureMark = [...contents(), mark('future', '仕事', { updated_at: T + 60_000 })];
  for (const rows of [futureRow, futureMark]) {
    const before = byId(rows);
    for (const written of [deletionWrites(rows, 'keep', T), deletionWrites(rows, 'purge', T), renameWrites(rows, '会社', T)]) {
      for (const row of written) assert.ok(row.updated_at > before[row.id]!.updated_at, row.id);
      assert.equal(new Set(written.map((r) => r.updated_at)).size, written.length);
      const kinds = [...written].sort((a, b) => a.updated_at - b.updated_at).map((r) => r.kind === 'project');
      assert.deepEqual(kinds, [...kinds].sort(), '印が最後');
      // 未来の時刻に引きずられるのは、その行と印だけ。
      for (const id of ['arc', 'done', 'memo']) assert.ok(byId(written)[id]!.updated_at < T + 10, id);
    }
  }
});

test('名前の変更: 名前と印の title だけを書き換え、削除済みの行も含める', () => {
  const rows = contents().map((r) => ({ ...r, title: r.kind === 'project' ? '仕事' : r.id }));
  const written = renameWrites(rows, '会社', T);
  assert.equal(written.length, rows.length);
  for (const row of written) {
    const { updated_at: _a, ...rest } = row;
    const { updated_at: _b, ...original } = rows.find((r) => r.id === row.id)!;
    assert.deepEqual(rest, { ...original, project_name: '会社', title: row.kind === 'project' ? '会社' : row.id });
  }
});

test('元に戻す: 印が先に送られる。印が未来の時刻でも、中身の時刻は未来にしない', () => {
  const save = (rows: Row[], written: Row[]): DeletedRow[] =>
    written.map((r) => ({ id: r.id, status: byId(rows)[r.id]!.status, project_name: '仕事', written_at: r.updated_at }));
  const deleted = deletionWrites(contents(), 'keep', T);
  assert.deepEqual(sendOrder(undoWrites(save(contents(), deleted), deleted, T + 1000)), ['m1', 'm2', 'arc', 'done', 'memo']);

  const rows = [...contents(), task('future', '仕事', { updated_at: T + 60_000 })];
  const written = deletionWrites(rows, 'keep', T);
  const undone = byId(undoWrites(save(rows, written), written, T + 1000));
  for (const row of written) assert.ok(undone[row.id]!.updated_at > row.updated_at, row.id);
  for (const id of ['arc', 'done', 'memo']) assert.ok(undone[id]!.updated_at < T + 1010, id);
});

test('元に戻す: 書いた値のままの行だけを、元の状態と名前へ戻す', () => {
  for (const mode of ['keep', 'purge'] as const) {
    const before = byId(contents());
    const written = deletionWrites(contents(), mode, T);
    const saved: DeletedRow[] = written.map((r) => ({ id: r.id, status: before[r.id]!.status, project_name: before[r.id]!.project_name, written_at: r.updated_at }));
    // memo は別の端末の編集を受け取り、m2 は消えた。
    const current = written.map((r) => (r.id === 'm2' ? undefined : r.id === 'memo' ? { ...r, updated_at: r.updated_at + 9 } : r));
    // 押したときの時計が戻っていても、削除より新しい値で書く。
    const undone = byId(undoWrites(saved, current, T - 1000));
    assert.deepEqual(Object.keys(undone).sort(), ['arc', 'done', 'm1']);
    for (const row of Object.values(undone)) {
      const { updated_at, ...rest } = row;
      const { updated_at: _old, ...original } = before[row.id]!;
      assert.deepEqual(rest, original);
      assert.ok(updated_at > written.find((w) => w.id === row.id)!.updated_at);
    }
  }
});
