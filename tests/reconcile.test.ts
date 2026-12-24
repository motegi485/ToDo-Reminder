// 照合で消す行の選び方のテスト（依存なし: Node 標準の node:test）。
//
//   npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  confirmedVersions,
  idsToPurge,
  isConfirmed,
  missingFromServer,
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
