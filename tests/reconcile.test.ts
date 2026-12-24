// 照合で消す行の選び方のテスト（依存なし: Node 標準の node:test）。
//
//   npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  changedDuringSwitch,
  confirmedVersions,
  idsToPurge,
  isConfirmed,
  isUnchangedSince,
  missingFromServer,
  notStored,
  type ReconcileRow,
} from '../src/lib/reconcile.ts';

const T = Date.parse('2027-03-01T10:00:00+09:00');

const confirmed = (id: string, at = T): ReconcileRow => ({
  id,
  updated_at: at,
  synced_updated_at: at,
});

/** 控え（要求の前の行）・応答の id・今の行から、消す id を求める。sync.ts の pull と同じ順。 */
function purge(before: ReconcileRow[], serverIds: string[], now: ReconcileRow[] = before): string[] {
  const snapshot = confirmedVersions(before);
  const byId = new Map(now.map((r) => [r.id, r]));
  return idsToPurge(
    snapshot,
    missingFromServer(snapshot, serverIds).map((id) => byId.get(id)),
  );
}

test('受け取ったままの行だけが確認済み', () => {
  assert.equal(isConfirmed(confirmed('a')), true);
  assert.equal(isConfirmed({ id: 'a', updated_at: T }), false);
  // 編集で進んだ場合も、時計が戻った端末の編集で値が下がった場合も、確認済みではない。
  assert.equal(isConfirmed({ id: 'a', updated_at: T + 1, synced_updated_at: T }), false);
  assert.equal(isConfirmed({ id: 'a', updated_at: T - 1, synced_updated_at: T }), false);
});

test('確認済みで応答に無い行だけを消す', () => {
  assert.deepEqual(purge([confirmed('gone'), confirmed('kept')], ['kept']), ['gone']);
});

test('応答が空なら確認済みの行をすべて消し、未送信の行は残す', () => {
  const rows: ReconcileRow[] = [
    confirmed('a'),
    confirmed('b'),
    { id: 'never-synced', updated_at: T },
    { id: 'edited', updated_at: T + 1, synced_updated_at: T },
    { id: 'edited-with-old-clock', updated_at: T - 86_400_000, synced_updated_at: T },
  ];
  assert.deepEqual(purge(rows, []), ['a', 'b']);
});

test('一度も同期していない端末では何も消さない', () => {
  assert.deepEqual(purge([{ id: 'a', updated_at: T }, { id: 'b', updated_at: T }], []), []);
});

test('要求の後に編集された行は残す', () => {
  const edited: ReconcileRow = { id: 'a', updated_at: T + 5, synced_updated_at: T };
  assert.deepEqual(purge([confirmed('a')], [], [edited]), []);
});

test('要求の後に別の版を受け取った行は、確認済みでも残す', () => {
  assert.deepEqual(purge([confirmed('a')], [], [confirmed('a', T + 5)]), []);
});

test('要求の後に別タブが作って受信まで終えた行は、控えに無いので残す', () => {
  const now = [confirmed('a'), confirmed('new', T + 5)];
  assert.deepEqual(purge([confirmed('a')], ['a'], now), []);
  // 今の行をそのまま渡しても、控えに無い id は選ばない。
  assert.deepEqual(idsToPurge(confirmedVersions([confirmed('a')]), [confirmed('new', T + 5)]), []);
});

test('既に消えている行は無視する', () => {
  assert.deepEqual(purge([confirmed('a')], [], []), []);
});

test('控えた版のまま変わっていない確認済みの行だけが、応答の古い版で置き換えてよい', () => {
  const snapshot = confirmedVersions([confirmed('a'), { id: 'unsent', updated_at: T }]);
  assert.equal(isUnchangedSince(snapshot, confirmed('a')), true);
  assert.equal(isUnchangedSince(snapshot, undefined), false);
  // 要求の後の編集・別の版の受信・未送信・控えに無い行。
  assert.equal(isUnchangedSince(snapshot, { id: 'a', updated_at: T + 1, synced_updated_at: T }), false);
  assert.equal(isUnchangedSince(snapshot, confirmed('a', T + 1)), false);
  assert.equal(isUnchangedSince(snapshot, { id: 'unsent', updated_at: T }), false);
  assert.equal(isUnchangedSince(snapshot, confirmed('new')), false);
});

const row = (id: string, at = T): ReconcileRow => ({ id, updated_at: at });
const ids = (rows: ReconcileRow[]) => rows.map((r) => r.id);

test('切替: 新しいコードに同じ版か新しい版がある行は保存済み', () => {
  assert.deepEqual(notStored([row('same'), row('newer')], [row('same'), row('newer', T + 1)]), []);
});

test('切替: 新しいコードに無い行と、古い版しか無い行は未保存', () => {
  assert.deepEqual(ids(notStored([row('a'), row('none'), row('older')], [row('a'), row('older', T - 1)])), ['none', 'older']);
  assert.deepEqual(ids(notStored([row('a')], [])), ['a']);
  assert.deepEqual(notStored([], []), []);
});

test('切替: 間に作った行と編集した行だけを残し、最初に読んだ版のままの行は残さない', () => {
  const before = [row('same'), row('edited'), row('local-deleted')];
  const current = [row('same'), row('edited', T + 5), row('created', T + 6), row('local-deleted')];
  assert.deepEqual(ids(changedDuringSwitch(before, current, [row('same'), row('edited')])), ['edited', 'created']);
});

test('切替: 間に編集した行でも、サーバーの版が同じか新しければサーバーを採る', () => {
  const current = [row('newer', T + 5), row('equal', T + 5), row('clock-back', T - 5)];
  const server = [row('newer', T + 9), row('equal', T + 5), row('clock-back')];
  assert.deepEqual(changedDuringSwitch([row('newer'), row('equal'), row('clock-back')], current, server), []);
});
