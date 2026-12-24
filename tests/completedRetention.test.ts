// 完了済みタスクの削除の期限と「あと N 日」のテスト（依存なし: Node 標準の node:test）。
//
//   npm test
process.env.TZ = 'Asia/Tokyo';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  completedPurgeAt,
  daysUntilPurge,
  type RetentionTarget,
} from '../src/lib/completedRetention.ts';

const DAY = 86_400_000;
const DAYS = 30;
const jst = (s: string): number => Date.parse(`${s}+09:00`);
const START = jst('2027-02-09T00:00:00');

const done = (at: number, extra: Partial<RetentionTarget> = {}): RetentionTarget => ({
  status: 'completed',
  updated_at: at,
  completed_at: at,
  archived_at: null,
  recurrence_rule: null,
  kind: null,
  ...extra,
});

test('開始日より前に期限が来る行は、開始日まで残る', () => {
  const task = done(jst('2026-11-01T10:00:00'));
  assert.equal(completedPurgeAt(task, DAYS, START), START);
  assert.equal(daysUntilPurge(task, START - 30 * DAY, DAYS, START), 30);
});

test('開始日より後に期限が来る行は、完了から 30 日', () => {
  const at = jst('2027-03-01T10:00:00');
  assert.equal(completedPurgeAt(done(at), DAYS, START), at + 30 * DAY);
});

test('期限の前後の「あと N 日」', () => {
  const at = jst('2027-03-01T10:00:00');
  const task = done(at);
  const purgeAt = at + 30 * DAY;
  assert.equal(daysUntilPurge(task, at, DAYS, START), 30);
  assert.equal(daysUntilPurge(task, purgeAt - DAY - 1, DAYS, START), 2);
  assert.equal(daysUntilPurge(task, purgeAt - 1, DAYS, START), 1);
  assert.equal(daysUntilPurge(task, purgeAt, DAYS, START), 0);
  assert.equal(daysUntilPurge(task, purgeAt + 1, DAYS, START), 0);
  assert.equal(daysUntilPurge(task, purgeAt + DAY, DAYS, START), -1);
});

test('completed_at が null・キー無しなら updated_at から数える', () => {
  const at = jst('2027-03-01T10:00:00');
  assert.equal(completedPurgeAt(done(at, { completed_at: null }), DAYS, START), at + 30 * DAY);
  assert.equal(completedPurgeAt({ status: 'completed', updated_at: at }, DAYS, START), at + 30 * DAY);
});

test('completed_at と updated_at は遅いほうから数える', () => {
  const at = jst('2027-03-28T10:00:00');
  const older = done(at, { completed_at: at - 27 * DAY });
  const newer = done(at, { completed_at: at + 2 * DAY });
  assert.equal(completedPurgeAt(older, DAYS, START), at + 30 * DAY);
  assert.equal(completedPurgeAt(newer, DAYS, START), at + 32 * DAY);
});

test('対象外の行は null', () => {
  const at = jst('2027-03-01T10:00:00');
  const excluded: RetentionTarget[] = [
    done(at, { status: 'active' }),
    done(at, { status: 'deleted' }),
    done(at, { recurrence_rule: { type: 'daily' } }),
    done(at, { archived_at: at }),
    done(at, { kind: 'memo' }),
    done(at, { kind: 'project' }),
  ];
  for (const task of excluded) {
    assert.equal(completedPurgeAt(task, DAYS, START), null);
    assert.equal(daysUntilPurge(task, at, DAYS, START), null);
  }
});
