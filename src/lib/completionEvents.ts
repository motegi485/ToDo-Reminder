// この端末の操作でタスクが未完了 → 完了になったときの知らせと、一覧からの退場
// （project_knowledge/requirements/completed-tasks.md 6.3）。
//
// 出すのは taskRepo の completeTask / toggleSubtask / setQuantitativeValue だけ。
// 同期の取り込みはこれらを通らないので、他の端末の完了では知らせも退場も起きない。
import type { Task } from '@/types';

export interface CompletionEvent {
  /** 完了前の行。「元に戻す」（undoCompletion）でこの内容へ戻す。 */
  before: Task;
  /** 完了直後の行。 */
  after: Task;
}

type Listener = (event: CompletionEvent) => void;

const listeners = new Set<Listener>();

/** 購読する。戻り値を呼ぶと解除する。 */
export function subscribeCompletions(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 保存が確定した後に呼ぶ。受け口の例外は保存の失敗として扱わせない。 */
export function emitCompletion(event: CompletionEvent): void {
  for (const listener of listeners) {
    try {
      listener(event);
    } catch (err) {
      console.error(err);
    }
  }
}

/* ---------- 退場中 ---------- */

// 一覧は、ここに控えた id の行を、完了になっても同じ位置に残して「退場中」として描く。
// 一覧（live query）の再描画と完了の知らせはどちらが先か決まっていないので、
// 保存の**前**に控えておき、完了にならなければ取り下げる。
//
// 同じ行への操作が重なっても（サブタスクを続けて押すなど）、先に終わったほうが
// 後の分を取り下げないように、件数で持つ。
const holdCounts = new Map<string, number>();
const departureListeners = new Set<() => void>();
let departures: ReadonlySet<string> = new Set();

function publishDepartures(): void {
  departures = new Set(holdCounts.keys());
  departureListeners.forEach((listener) => listener());
}

/** 一覧が購読する。誰も購読していない（一覧が画面に無い）間は、何も控えない。 */
export function subscribeDepartures(listener: () => void): () => void {
  departureListeners.add(listener);
  return () => {
    departureListeners.delete(listener);
    if (departureListeners.size === 0) {
      holdCounts.clear();
      departures = new Set();
    }
  };
}

/** 控えている行の id。変わらない限り同じ参照を返す。 */
export function getDepartures(): ReadonlySet<string> {
  return departures;
}

/** 完了になりうる操作の入口で控える。完了にならなかったら、戻り値を呼んで取り下げる。 */
export function holdDeparture(id: string): () => void {
  if (departureListeners.size === 0) return () => {};
  const count = holdCounts.get(id) ?? 0;
  holdCounts.set(id, count + 1);
  if (count === 0) publishDepartures();
  return () => {
    const current = holdCounts.get(id);
    if (current === undefined) return;
    if (current > 1) holdCounts.set(id, current - 1);
    else endDeparture(id);
  };
}

/** 退場を終える（完了した行なら、一覧から外れる）。 */
export function endDeparture(id: string): void {
  if (holdCounts.delete(id)) publishDepartures();
}
