// この端末の操作でタスクが未完了 → 完了になったときの知らせ
// （project_knowledge/requirements/completed-tasks.md 6.3）。
//
// 出すのは taskRepo の completeTask / toggleSubtask / setQuantitativeValue だけ。
// 同期の取り込みはこれらを通らないので、他の端末の完了では出ない。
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
