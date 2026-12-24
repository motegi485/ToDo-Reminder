// 完了したカードの写しを作り、「完了済み」のアイコンへ吸い込ませる処理
// （project_knowledge/requirements/completed-tasks.md 6.3）。座標は suckGeometry.ts。
//
// 完了の保存とは独立している。ここで何が起きても（途中で画面を移る、写しを作れない）、
// 失われるのは演出だけ。
import { prefersReducedMotion } from './motion';
import { SUCK_MS, SUCK_STEPS, suckPose, type SuckPlan, type SuckPose } from './suckGeometry';

// 置き場のアイコンは、粒が消えた後もこの時間だけ戻りの動きを続ける。
const BIN_TAIL_MS = 220;
// finish が来ないとき（裏に回った画面など）に片づけるまでの余裕。
const FINISH_GRACE_MS = 200;
// 下のナビ（z-30）より上、ダイアログ（z-40）と通知（z-50）より下。
const LAYER_Z = '35';
// カード面の rounded-[14px] と同値。
const CARD_RADIUS = 14;

export interface FlightRequest {
  id: string;
  /** 写しの元になるカード面。 */
  surface: HTMLElement;
  /** この時間だけ待ってから飛ばす(ms)。 */
  delayMs: number;
  /** 写しを置いた直後（写しを作らない場合も）に呼ぶ。元のカードを一覧から外す。 */
  leave: () => void;
}

interface Job extends FlightRequest {
  timer: number;
  ready: boolean;
}

interface Flight {
  id: string;
  abort: () => void;
}

const jobs: Job[] = [];
let active: Flight | null = null;
let holds = 0;

/** カードを一覧から外して写しを飛ばす予約をする。戻り値を呼ぶと、飛ぶ前なら取り消す。 */
export function scheduleFlight(request: FlightRequest): () => void {
  const job: Job = { ...request, timer: 0, ready: false };
  job.timer = window.setTimeout(() => {
    job.ready = true;
    pump();
  }, request.delayMs);
  jobs.push(job);
  return () => drop(job);
}

/** 完了を元に戻したとき: 予約を取り消し、飛んでいる写しを消す。 */
export function cancelFlight(id: string): void {
  jobs.filter((j) => j.id === id).forEach(drop);
  if (active?.id === id) active.abort();
}

/** 並べ替えの間は、カードを一覧から外さずに待つ。戻り値を呼ぶと再開する。 */
export function holdFlights(): () => void {
  let held = true;
  holds++;
  return () => {
    if (!held) return;
    held = false;
    holds--;
    pump();
  };
}

export function flightsHeld(): boolean {
  return holds > 0;
}

export function isFlying(): boolean {
  return active !== null;
}

function drop(job: Job): void {
  window.clearTimeout(job.timer);
  const i = jobs.indexOf(job);
  if (i >= 0) jobs.splice(i, 1);
}

/** 用意のできたものから 1 件ずつ飛ばす。前の写しが着くまで、次のカードは一覧で待つ。 */
function pump(): void {
  while (active === null && holds === 0) {
    const job = jobs.find((j) => j.ready);
    if (!job) return;
    drop(job);
    try {
      active = launch(job);
    } catch (err) {
      console.error(err);
    }
    job.leave();
  }
}

/** 写しを作って動かす。作れないとき（吸い込み先が無い、動きを減らす設定など）は null。 */
function launch({ id, surface }: Job): Flight | null {
  if (prefersReducedMotion() || !surface.isConnected || typeof surface.animate !== 'function') {
    return null;
  }
  const bin = findBin();
  const dot = surface.querySelector<HTMLElement>('[data-completion-dot]');
  const card = surface.getBoundingClientRect();
  if (!bin || !dot || card.width === 0 || card.height === 0) return null;

  const dotRect = dot.getBoundingClientRect();
  const binRect = bin.getBoundingClientRect();
  const plan: SuckPlan = {
    x: card.left,
    y: card.top,
    width: card.width,
    height: card.height,
    radius: CARD_RADIUS,
    dotX: dotRect.left + dotRect.width / 2 - card.left,
    dotY: dotRect.top + dotRect.height / 2 - card.top,
    targetX: binRect.left + binRect.width / 2,
    targetY: binRect.top + binRect.height / 2,
  };
  const ghost = buildGhost(surface, dot, card);
  document.body.appendChild(ghost.stage);

  const poses = Array.from({ length: SUCK_STEPS + 1 }, (_, i) => suckPose(i / SUCK_STEPS, plan));
  const play = (el: HTMLElement, frame: (pose: SuckPose) => Keyframe) =>
    el.animate(
      poses.map((pose, i) => ({ ...frame(pose), offset: i / SUCK_STEPS })),
      { duration: SUCK_MS, easing: 'linear', fill: 'forwards' },
    );
  const flight = play(ghost.wrap, (s) => ({ transform: `translate(${px(s.x)}, ${px(s.y)})` }));
  play(ghost.box, (s) => ({
    width: px(s.width),
    height: px(s.height),
    borderRadius: px(s.radius),
    transform: `scale(${s.scale.toFixed(4)})`,
  }));
  play(ghost.layer, (s) => ({ transform: `translate(${px(s.layerX)}, ${px(s.layerY)})` }));
  for (const { el, opacity } of ghost.rest) {
    play(el, (s) => ({ opacity: (opacity * s.rest).toFixed(3) }));
  }
  play(ghost.dot.el, (s) => ({
    opacity: (ghost.dot.opacity + (1 - ghost.dot.opacity) * s.dot).toFixed(3),
  }));
  const swell = swellBin(bin);

  let done = false;
  const end = () => {
    if (done) return;
    done = true;
    window.clearTimeout(timer);
    ghost.stage.remove();
    active = null;
    pump();
  };
  const timer = window.setTimeout(end, SUCK_MS + FINISH_GRACE_MS);
  flight.onfinish = end;
  return {
    id,
    abort: () => {
      swell.cancel();
      end();
    },
  };
}

/** 表示されているほうのナビの「完了済み」アイコン。画面の外なら null。 */
function findBin(): HTMLElement | null {
  for (const el of document.querySelectorAll<HTMLElement>('[data-completed-bin]')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue; // 表示されていないほうのナビ
    if (r.left >= 0 && r.top >= 0 && r.right <= window.innerWidth && r.bottom <= window.innerHeight) {
      return el;
    }
  }
  return null;
}

let binBusyUntil = 0;

/**
 * 置き場のアイコンを、粒が届くところで一度だけふくらませて戻す（弾ませない）。
 * 続けて飛ばしたときは、前の戻りが終わってから始める（重ねると途中の大きさから跳ぶ）。
 * 始まりを遅らせても、ふくらむ時刻は変わらない。
 */
function swellBin(bin: HTMLElement): Animation {
  const total = SUCK_MS + BIN_TAIL_MS;
  const now = performance.now();
  const lead = Math.min(BIN_TAIL_MS, Math.max(0, binBusyUntil - now));
  binBusyUntil = now + total;
  const at = (ratio: number) => (ratio * total - lead) / (total - lead);
  // 下のナビの、選択中のタブと同じ色（brand-600 / ダークは brand-300）。
  const color = document.documentElement.classList.contains('dark') ? '#8FBEB9' : '#3D7C77';
  return bin.animate(
    [
      { transform: 'scale(1)', offset: 0 },
      { transform: 'scale(1)', offset: at(0.5), easing: 'ease-out' },
      { transform: 'scale(1.2)', color, offset: at(0.64) },
      { transform: 'scale(1.2)', color, offset: at(0.78), easing: 'ease-in-out' },
      { transform: 'scale(1)', offset: 1 },
    ],
    { duration: total - lead, delay: lead },
  );
}

interface Faded {
  el: HTMLElement;
  /** 元のカードで見えていた濃さ。 */
  opacity: number;
}

interface Ghost {
  /** 画面に固定した層。 */
  stage: HTMLElement;
  /** 位置を動かす外枠。 */
  wrap: HTMLElement;
  /** 大きさと角丸を変えて中身を切り取る箱。 */
  box: HTMLElement;
  /** 箱の中で中身をずらす層。 */
  layer: HTMLElement;
  dot: Faded;
  /** 丸以外の中身。 */
  rest: Faded[];
}

function buildGhost(surface: HTMLElement, dot: HTMLElement, card: DOMRect): Ghost {
  const clone = surface.cloneNode(true) as HTMLElement;
  const cloneDot = clone.querySelector<HTMLElement>('[data-completion-dot]')!;
  // 濃さは元のカードから読む（複製は、画面に置くまで計算された値を持たない）。
  const restOpacity = siblingsUpTo(dot, surface).map((el) => shownOpacity(el, surface));
  const rest = siblingsUpTo(cloneDot, clone).map((el, i) => ({ el, opacity: restOpacity[i] }));

  for (const el of [clone, ...clone.querySelectorAll<HTMLElement | SVGElement>('*')]) {
    // data-task-id が残ると、?task= の検索と並べ替えの補間が写しを拾う。
    el.removeAttribute('id');
    el.removeAttribute('data-task-id');
    el.classList.remove('task-cb-pop', 'task-cb-draw');
    el.style.removeProperty('stroke-dasharray');
    el.style.removeProperty('stroke-dashoffset');
    el.style.transition = 'none';
  }
  // 濃さは丸とそれ以外に直接付けるので、間の要素の薄さは外す。
  for (let el = cloneDot.parentElement; el && el !== clone; el = el.parentElement) {
    el.style.opacity = '1';
  }
  // スワイプでずれた分は、外枠の位置に含まれている。
  clone.style.transform = '';

  const stage = createDiv({
    position: 'fixed',
    inset: '0',
    zIndex: LAYER_Z,
    overflow: 'hidden',
    pointerEvents: 'none',
  });
  stage.dataset.completionGhost = '';
  stage.setAttribute('aria-hidden', 'true');
  stage.inert = true;
  const wrap = createDiv({ position: 'absolute', left: '0', top: '0' });
  // 暗い配色では、カードと背景の明るさが近く、暗い影も見えない。縁を明るい線にして、
  // 写しがほかのカードの上を通る間も輪郭が分かるようにする。
  const dark = document.documentElement.classList.contains('dark');
  const box = createDiv({
    position: 'relative',
    overflow: 'hidden',
    background: getComputedStyle(surface).backgroundColor,
    boxShadow: dark
      ? '0 0 0 1px rgba(255,255,255,.22), 0 8px 18px rgba(0,0,0,.55)'
      : '0 0 0 1px rgba(15,23,42,.1), 0 8px 18px rgba(15,23,42,.2)',
  });
  const layer = createDiv({
    position: 'absolute',
    left: '0',
    top: '0',
    width: px(card.width),
    height: px(card.height),
  });
  layer.appendChild(clone);
  box.appendChild(layer);
  wrap.appendChild(box);
  stage.appendChild(wrap);
  return { stage, wrap, box, layer, dot: { el: cloneDot, opacity: shownOpacity(dot, surface) }, rest };
}

/** from から root まで上りながら、途中の兄弟をすべて集める（＝ from 以外の中身）。 */
function siblingsUpTo(from: HTMLElement, root: HTMLElement): HTMLElement[] {
  const found: HTMLElement[] = [];
  for (let el = from; el !== root && el.parentElement; el = el.parentElement) {
    for (const sibling of el.parentElement.children) {
      if (sibling !== el) found.push(sibling as HTMLElement);
    }
  }
  return found;
}

/** root の中での見かけの濃さ（間の要素の opacity を掛け合わせたもの）。 */
function shownOpacity(from: HTMLElement, root: HTMLElement): number {
  let opacity = 1;
  for (let el: HTMLElement | null = from; el && el !== root; el = el.parentElement) {
    opacity *= Number(getComputedStyle(el).opacity);
  }
  return opacity;
}

function createDiv(style: Partial<CSSStyleDeclaration>): HTMLElement {
  const el = document.createElement('div');
  Object.assign(el.style, style);
  return el;
}

function px(value: number): string {
  return `${value.toFixed(2)}px`;
}
