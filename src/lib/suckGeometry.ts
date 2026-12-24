// 完了したカードの写しが「完了済み」のアイコンへ吸い込まれる動きの座標計算
// （project_knowledge/requirements/completed-tasks.md 6.3）。
//
// 数値と式は、利用者が承認した試作のもの。import を持たない純粋関数に保つ（tests から直接読む）。

/** 全体の時間(ms)。 */
export const SUCK_MS = 720;
/** 分割数。キーフレームは両端を含めて SUCK_STEPS + 1 枚。 */
export const SUCK_STEPS = 36;

// 前の 8 割で移動し、残りでアイコンの真上から沈む。
const TRAVEL = 0.8;
// 移動のこの割合までに、カードから丸い粒へ縮み終える。
const SHRINK_BY = 0.88;
// 粒の直径(px)。
const GRAIN = 34;
// 出だしの弧の高さ(px)。
const ARC = 30;

export interface SuckPlan {
  /** カード面の左上（画面の座標）と大きさ、角丸。 */
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
  /** チェックの丸の中心（カード面の左上からの距離）。縮む芯になる。 */
  dotX: number;
  dotY: number;
  /** 吸い込み先の中心（画面の座標）。 */
  targetX: number;
  targetY: number;
}

export interface SuckPose {
  /** 切り取る箱の左上（画面の座標）、大きさ、角丸、縮尺（箱の中心が基準）。 */
  x: number;
  y: number;
  width: number;
  height: number;
  radius: number;
  scale: number;
  /** 箱の中で、カードの中身をずらす量。 */
  layerX: number;
  layerY: number;
  /** 丸以外の中身の濃さ。最初の濃さに掛ける割合（1 → 0）。 */
  rest: number;
  /** 丸の濃さの進み。最初の濃さから 1 までの割合（0 → 1）。 */
  dot: number;
}

/** 進み具合 u（0〜1）のときの姿。 */
export function suckPose(u: number, plan: SuckPlan): SuckPose {
  const travel = Math.min(1, u / TRAVEL);
  // 位置: 行きも着きもゆるやかな加減速。
  const p = travel < 0.5 ? 2 * travel * travel : 1 - Math.pow(-2 * travel + 2, 2) / 2;
  // 大きさ: 移動より早く縮み終える。
  const s = Math.min(1, travel / SHRINK_BY);
  const shrink = s * s * (3 - 2 * s);

  // 箱の左上から見た、丸の中心。
  const dotX = plan.dotX + (GRAIN / 2 - plan.dotX) * shrink;
  const dotY = plan.dotY + (GRAIN / 2 - plan.dotY) * shrink;

  // 丸の中心が通る道（二次ベジェ）。行き先と反対の向きへ少し持ち上げてから進む。
  const startX = plan.x + plan.dotX;
  const startY = plan.y + plan.dotY;
  const controlX = startX + (plan.targetX - startX) * 0.1;
  const controlY = startY + (plan.targetY >= startY ? -ARC : ARC);
  const q = 1 - p;
  const centerX = q * q * startX + 2 * q * p * controlX + p * p * plan.targetX;
  const centerY = q * q * startY + 2 * q * p * controlY + p * p * plan.targetY;

  const sink = u <= TRAVEL ? 0 : (u - TRAVEL) / (1 - TRAVEL);
  return {
    x: centerX - dotX,
    y: centerY - dotY,
    width: plan.width + (GRAIN - plan.width) * shrink,
    height: plan.height + (GRAIN - plan.height) * shrink,
    radius: plan.radius + (GRAIN / 2 - plan.radius) * shrink,
    scale: 1 - sink * sink,
    layerX: dotX - plan.dotX,
    layerY: dotY - plan.dotY,
    rest: Math.max(0, 1 - shrink * 1.5),
    dot: Math.min(1, shrink * 3),
  };
}
