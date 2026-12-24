import { useLayoutEffect, useRef, type RefObject } from 'react';
import { flightsHeld, isFlying } from '@/lib/completionFlight';
import { prefersReducedMotion } from '@/lib/motion';

const SLIDE_MS = 420;
const SLIDE_EASE = 'cubic-bezier(.2,.7,.3,1)';
// カードが吸い込みで飛び立ったときは、少し待ってから詰める。
const AFTER_FLIGHT_DELAY_MS = 140;

interface Tops {
  /** 区切り（data-flip-id）の、画面での上端。 */
  blocks: Map<string, number>;
  /** カードの、区切りの上端からの距離。キーは「区切り + カードの id」。 */
  cards: Map<string, number>;
}

const running = new Set<Animation>();

/**
 * 動いている補間を終わりの位置へ飛ばす。ドラッグの開始時にも呼び、
 * @dnd-kit が書く transform を補間が上書きしないようにする。
 */
export function finishFlips(): void {
  running.forEach((a) => a.cancel());
  running.clear();
}

/**
 * 一覧全体の並びが変わったとき、変わる前後の位置の差を FLIP で埋める。
 * transform / opacity のみを Web Animations API で動かすため、レイアウトを伴わずコンポジタで完結する。
 *
 * 動かす単位は 2 段ある。
 *  - 区切り: rootRef 配下の `data-flip-id` を持つ要素（見出し、チップ、プロジェクトのグループ）
 *  - カード: 区切りの中の `data-flip-list` の**直接の子**で、`data-task-id` を持つもの
 *
 * カードは区切りからの距離で比べるので、上のグループが縮むと下のグループは 1 つの塊で動く。
 * 区切りは画面での位置で比べる。一覧の一番下まで送った状態でカードが減ると、ページが短くなって
 * スクロール位置が引き戻され、一覧そのものが動くため（その分も補間しないと、上のカードが跳ぶ）。
 *
 * 変わる前の位置は、並びが変わった描画の中（DOM が書き換わる直前）で測る。前回の並び替えの
 * ときの位置を使い回すと、その間のスクロールやサブタスクの開閉の分までずれる。
 *
 * @param key   描画するグループとカードの並び。これが変わったときだけ動く。
 * @param scope 絞り込みと表示順の設定。これが変わった回は、一覧を組み替えただけなので動かさない。
 */
export function useFlipReorder(rootRef: RefObject<HTMLElement>, key: string, scope: string): void {
  const committed = useRef({ key, scope });
  const before = useRef<Tops | null>(null);
  if (key !== committed.current.key && rootRef.current) before.current = measure(rootRef.current);

  useLayoutEffect(() => {
    const first = before.current;
    const sameScope = committed.current.scope === scope;
    before.current = null;
    committed.current = { key, scope };
    const root = rootRef.current;
    if (!root || !first) return;
    // first には動いている途中の位置が入っているので、ここで止めても、そこから続きが始まる。
    finishFlips();
    // ドラッグ中〜ドロップの確定までは @dnd-kit に一任する。
    if (!sameScope || flightsHeld() || prefersReducedMotion()) return;
    slide(root, first, isFlying() ? AFTER_FLIGHT_DELAY_MS : 0);
  }, [key, scope, rootRef]);
}

type Visit = (el: HTMLElement, id: string, top: number) => void;

function eachPart(root: HTMLElement, onBlock: Visit, onCard: Visit): void {
  for (const block of root.querySelectorAll<HTMLElement>('[data-flip-id]')) {
    const blockId = block.dataset.flipId!;
    const blockTop = block.getBoundingClientRect().top;
    onBlock(block, blockId, blockTop);
    const list = block.querySelector('[data-flip-list]');
    if (!list) continue;
    for (const card of list.children as HTMLCollectionOf<HTMLElement>) {
      const id = card.dataset.taskId;
      if (id) onCard(card, `${blockId}\n${id}`, card.getBoundingClientRect().top - blockTop);
    }
  }
}

function measure(root: HTMLElement): Tops {
  const tops: Tops = { blocks: new Map(), cards: new Map() };
  eachPart(
    root,
    (_el, id, top) => tops.blocks.set(id, top),
    (_el, id, top) => tops.cards.set(id, top),
  );
  return tops;
}

function slide(root: HTMLElement, first: Tops, delay: number): void {
  // 全部を測ってから動かす（動かし始めると、残りの測定に補間の分が混ざる）。
  const moves: { el: HTMLElement; dy: number }[] = [];
  const collect =
    (tops: Map<string, number>): Visit =>
    (el, id, top) => {
      const from = tops.get(id);
      // 新しく現れたものは動かさない。
      if (from !== undefined && Math.abs(from - top) >= 1) moves.push({ el, dy: from - top });
    };
  eachPart(root, collect(first.blocks), collect(first.cards));

  const viewport = window.innerHeight;
  for (const { el, dy } of moves) {
    const animation =
      Math.abs(dy) > viewport * 1.4
        ? // 長距離（移動先が画面外想定）はスライドさせず軽いフェードに切替
          el.animate([{ opacity: 0.2 }, { opacity: 1 }], { duration: 280, easing: 'ease' })
        : el.animate(
            [{ transform: `translateY(${dy}px)` }, { transform: 'translateY(0)' }],
            { duration: SLIDE_MS, delay, easing: SLIDE_EASE, fill: 'backwards' },
          );
    running.add(animation);
    animation.onfinish = () => running.delete(animation);
  }
}
