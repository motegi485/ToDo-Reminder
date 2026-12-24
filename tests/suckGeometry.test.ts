// 吸い込みの座標計算のテスト（依存なし: Node 標準の node:test）。
//
//   npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SUCK_STEPS, suckPose, type SuckPlan, type SuckPose } from '../src/lib/suckGeometry.ts';

const near = (actual: number, expected: number, label = '', tolerance = 1e-6) =>
  assert.ok(Math.abs(actual - expected) < tolerance, `${label} ${actual} ≠ ${expected}`);

// 下向き = 下のナビ（390px 幅）、上向き = サイドバー（1280px 幅）。
const down: SuckPlan = {
  x: 16, y: 213, width: 358, height: 53, radius: 14, dotX: 28, dotY: 27, targetX: 146, targetY: 810,
};
const up: SuckPlan = {
  x: 384, y: 700, width: 736, height: 260, radius: 14, dotX: 28, dotY: 27, targetX: 37, targetY: 130,
};
const plans: [string, SuckPlan][] = [
  ['下向き', down],
  ['上向き', up],
  ['真横', { ...down, targetY: down.y + down.dotY }],
  ['行き先と同じ位置', { ...down, targetX: down.x + down.dotX, targetY: down.y + down.dotY }],
  ['粒より小さいカード', { ...down, width: 20, height: 10, dotX: 10, dotY: 5 }],
];
const poses = (plan: SuckPlan): SuckPose[] =>
  Array.from({ length: SUCK_STEPS + 1 }, (_, i) => suckPose(i / SUCK_STEPS, plan));

for (const [name, plan] of plans) {
  test(`${name}: 最初のコマは元のカードと一致する`, () => {
    const s = suckPose(0, plan);
    near(s.x, plan.x);
    near(s.y, plan.y);
    near(s.width, plan.width);
    near(s.height, plan.height);
    near(s.radius, plan.radius);
    near(s.layerX, 0);
    near(s.layerY, 0);
    near(s.scale, 1);
    near(s.rest, 1);
    near(s.dot, 0);
  });

  test(`${name}: 移動の終わりで 34px の丸い粒になり、中心がアイコンの中心に重なる`, () => {
    const s = suckPose(0.8, plan);
    near(s.width, 34);
    near(s.height, 34);
    near(s.radius, 17);
    near(s.x + s.width / 2, plan.targetX);
    near(s.y + s.height / 2, plan.targetY);
    // チェックの丸も粒の中心にある。
    near(s.x + s.layerX + plan.dotX, plan.targetX);
    near(s.y + s.layerY + plan.dotY, plan.targetY);
    // まだ沈んでいない。
    near(s.scale, 1);
    near(s.dot, 1);
    near(s.rest, 0);
  });

  test(`${name}: 最後の 2 割は動かずに沈み、最後のコマで大きさが 0 になる`, () => {
    for (const s of poses(plan).slice(Math.ceil(SUCK_STEPS * 0.8))) {
      near(s.x + s.width / 2, plan.targetX);
      near(s.y + s.height / 2, plan.targetY);
    }
    near(suckPose(1, plan).scale, 0);
  });

  test(`${name}: 壊れた値や負の大きさが出ず、着く前に消えない`, () => {
    let last = 1;
    for (const [i, s] of poses(plan).entries()) {
      for (const [key, value] of Object.entries(s)) assert.ok(Number.isFinite(value), `${i} ${key}`);
      assert.ok(s.width > 0 && s.height > 0 && s.radius > 0, `${i} 大きさ`);
      assert.ok(s.rest >= 0 && s.rest <= 1 && s.dot >= 0 && s.dot <= 1, `${i} 濃さ`);
      assert.ok(s.scale >= 0 && s.scale <= last, `${i} 縮尺`);
      if (i <= SUCK_STEPS * 0.8) near(s.scale, 1, `${i} 縮尺`);
      last = s.scale;
    }
  });
}

test('出だしは、行き先と反対の向きへ持ち上がる', () => {
  const lifts = (plan: SuckPlan) => poses(plan).map((s) => s.y + s.layerY - plan.y);
  assert.ok(Math.min(...lifts(down)) < 0);
  assert.ok(Math.max(...lifts(up)) > 0);
});

test('承認された試作と同じ値になる', () => {
  // 試作の pose() を同じ入力で計算した値: [u, x, y, 幅, 高さ, 角丸, 縮尺]
  const expected: [SuckPlan, number[][]][] = [
    [down, [
      [0.25, 26.273, 228.201, 264.444, 47.514, 14.866, 1],
      [0.55, 94.905, 581.431, 73.729, 36.33, 16.632, 1],
      [0.95, 129, 793, 34, 34, 17, 0.438],
    ]],
    [up, [
      [0.25, 361.084, 689.544, 533.295, 194.742, 14.866, 1],
      [0.55, 139.043, 331.633, 120.079, 61.712, 16.632, 1],
      [0.95, 20, 113, 34, 34, 17, 0.438],
    ]],
  ];
  for (const [plan, rows] of expected) {
    for (const [u, ...values] of rows) {
      const s = suckPose(u, plan);
      [s.x, s.y, s.width, s.height, s.radius, s.scale].forEach((v, i) => near(v, values[i], `u=${u}`, 0.001));
    }
  }
});
