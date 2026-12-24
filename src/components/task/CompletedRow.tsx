import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { Archive, Trash2 } from 'lucide-react';
import { accentForTask } from './accentColor';
import { archiveTask, deleteTask, restoreTask, unarchiveTask } from '@/lib/taskRepo';
import { daysUntilPurge } from '@/lib/completedRetention';
import { CHECK_SHOWN_MS, CHECK_SHOWN_REDUCED_MS, scheduleFlight } from '@/lib/completionFlight';
import { CONSTANTS } from '@/lib/constants';
import { showToast } from '@/components/ui/Toast';
import { haptic } from '@/hooks/useHaptic';
import { FLY_OUT_MS, useSwipeAction } from '@/hooks/useSwipeAction';
import { prefersReducedMotion } from '@/lib/motion';
import type { Task } from '@/types';

// 削除の取り消しトーストの表示時間。TaskCard と揃える。
const UNDO_TOAST_MS = 5000;
// 残りがこの日数以下なら色を変える。
const SOON_DAYS = 3;

const OUTLINE_BUTTON = [
  // 見た目は 40px、当たり判定は擬似要素で上下に広げる。
  "relative mr-1.5 h-10 min-w-[44px] shrink-0 before:absolute before:inset-x-0 before:-inset-y-1 before:content-['']",
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-2.5',
  'border border-slate-400 bg-white text-[0.8125rem] font-semibold text-slate-900 hover:bg-slate-100',
  'dark:border-slate-500 dark:bg-transparent dark:text-slate-100 dark:hover:bg-slate-800',
].join(' ');

interface Props {
  task: Task;
  /** アーカイブ側の行か。 */
  archived: boolean;
  /** 残り日数を出すか（一度も同期に成功していない端末では出さない）。 */
  showDays: boolean;
  /** チェックを外した後か（保存中と、一覧から外れるまでの間）。 */
  reopened: boolean;
  /** 未完了への保存が済み、画面から外れる途中か。true になったら「リスト」のアイコンへ吸い込ませる。 */
  departing: boolean;
  /** チェックを外した。保存は呼び出し側が行う。 */
  onReopen: (task: Task) => void;
  /** 吸い込みが始まった。行を一覧から外す。 */
  onDeparted: (id: string) => void;
}

export function CompletedRow({
  task,
  archived,
  showDays,
  reopened,
  departing,
  onReopen,
  onDeparted,
}: Props) {
  const accent = accentForTask(task);
  const busy = useRef(false);
  // チェックを外した時刻。
  const reopenedAt = useRef(0);
  // アクションラベルの実幅(px)。文字サイズ設定で変わるため実測する。
  const [actionLabelWidth, setActionLabelWidth] = useState(0);
  const measureActionLabel = useCallback((el: HTMLSpanElement | null) => {
    if (el) setActionLabelWidth(el.offsetWidth);
  }, []);

  // 右スワイプは無し（戻すのはチェック）。左スワイプ = 削除。
  const swipe = useSwipeAction({ leftPanelWidth: actionLabelWidth });
  const swipeCloseRef = useRef<() => void>(() => {});
  swipeCloseRef.current = swipe.close;

  /** 書き込みの二重実行を防ぎつつ実行する。 */
  const run = async (write: () => Promise<unknown>) => {
    if (busy.current || reopened) return;
    busy.current = true;
    try {
      await write();
    } catch {
      showToast('保存に失敗しました', 'error');
    } finally {
      busy.current = false;
    }
  };

  const handleReopen = () => {
    if (busy.current || reopened) return;
    haptic('select');
    reopenedAt.current = performance.now();
    onReopen(task);
  };

  // 退場: チェックが外れたところを見せてから、カード面の写しを飛ばして一覧から外す（TaskCard と同じ）。
  useLayoutEffect(() => {
    const surface = swipe.surfaceRef.current;
    if (!departing || !surface) return;
    const shownMs = prefersReducedMotion() ? CHECK_SHOWN_REDUCED_MS : CHECK_SHOWN_MS;
    return scheduleFlight({
      target: 'list',
      surface,
      delayMs: Math.max(0, reopenedAt.current + shownMs - performance.now()),
      leave: () => onDeparted(task.id),
    });
    // swipe は毎レンダー作り直されるが surfaceRef は不変。onDeparted は state の更新だけを行う。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [departing, task.id]);

  const handleSwipeDelete = () => {
    swipe.flyOut('left');
    window.setTimeout(
      () => {
        void deleteTask(task.id)
          .then(() => {
            showToast('削除しました', 'info', {
              durationMs: UNDO_TOAST_MS,
              action: { label: '取り消す', onAction: () => void restoreTask(task.id, 'completed') },
            });
          })
          .catch(() => {
            swipeCloseRef.current();
            showToast('削除に失敗しました', 'error');
          });
      },
      prefersReducedMotion() ? 0 : FLY_OUT_MS,
    );
  };

  const projectName = task.project_name ?? 'その他';
  // 繰り返しとアーカイブは対象外（null）。
  const days =
    showDays && !archived
      ? daysUntilPurge(
          task,
          Date.now(),
          CONSTANTS.COMPLETED_RETENTION_DAYS,
          CONSTANTS.COMPLETED_PURGE_START_MS,
        )
      : null;
  const soon = days !== null && days <= SOON_DAYS;
  const note = archived
    ? '自動では削除されません'
    : task.recurrence_rule
      ? '繰り返し・次の周期に戻ります'
      : days === null
        ? null
        : days <= 0
          ? 'まもなく削除'
          : `あと ${days} 日で削除`;

  return (
    <div
      ref={swipe.rootRef}
      data-task-id={task.id}
      className={[
        'relative touch-pan-y rounded-[14px] shadow-card dark:shadow-none',
        swipe.visible ? 'overflow-hidden' : '',
        // 戻した後は、一覧から外れるまで操作を受け付けない
        reopened ? 'pointer-events-none' : '',
      ].join(' ')}
    >
      <div
        className={[
          'absolute inset-0 flex items-stretch justify-end overflow-hidden rounded-[14px]',
          swipe.visible && swipe.direction === 'left' ? '' : 'invisible',
        ].join(' ')}
      >
        <button
          type="button"
          tabIndex={swipe.opened ? 0 : -1}
          aria-hidden={!swipe.opened}
          onClick={handleSwipeDelete}
          className="flex flex-1 justify-end bg-red-600 text-white dark:bg-red-700"
        >
          <span
            ref={measureActionLabel}
            className="flex w-[5.5rem] flex-col items-center justify-center gap-1"
          >
            <Trash2 aria-hidden className="h-5 w-5" />
            <span className="text-[0.75rem] font-medium">削除</span>
          </span>
        </button>
      </div>

      <div
        ref={swipe.surfaceRef}
        className="relative flex items-center gap-3 rounded-[14px] bg-white py-1.5 pl-4 pr-1.5 dark:bg-[#1c1c1e]"
      >
        {swipe.opened && (
          <button
            type="button"
            aria-label="操作を閉じる"
            onClick={() => swipe.close()}
            className="absolute inset-0 z-10 rounded-[14px]"
          />
        )}

        {archived ? (
          <span aria-hidden className="flex h-6 w-6 shrink-0 items-center justify-center">
            <Archive className="h-5 w-5 text-brand-500 dark:text-brand-400" />
          </span>
        ) : (
          // 視覚は 24px のまま、当たり判定は 44px。
          <button
            type="button"
            aria-label={`「${task.title}」を未完了に戻す`}
            onClick={handleReopen}
            className="-m-[10px] flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-full active:scale-90"
          >
            <span
              // 吸い込みで、写しが縮んでいく芯（completionFlight.ts）
              data-completion-dot
              className={[
                'flex h-6 w-6 items-center justify-center rounded-full border-2',
                'transition-[background-color,border-color]',
                reopened
                  ? `${accent.border} bg-transparent task-cb-pop`
                  : `${accent.bg} border-transparent`,
              ].join(' ')}
            >
              {!reopened && (
                <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0 text-white" aria-hidden>
                  <path
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M3 8.5l3 3 7-7"
                  />
                </svg>
              )}
            </span>
          </button>
        )}

        <div className="min-w-0 flex-1 py-2">
          <div
            className={[
              'break-words text-[0.9375rem] leading-snug transition-colors duration-300',
              reopened ? 'text-slate-900 dark:text-slate-100' : 'text-slate-600 dark:text-slate-300',
            ].join(' ')}
          >
            {task.title}
          </div>
          <div
            className={[
              'mt-0.5 break-words text-[0.75rem]',
              soon ? 'text-amber-700 dark:text-amber-400' : 'text-slate-500 dark:text-slate-400',
            ].join(' ')}
          >
            {note === null ? projectName : `${projectName}・${note}`}
          </div>
        </div>

        {archived ? (
          <button
            type="button"
            aria-label={`「${task.title}」のアーカイブを解除する`}
            onClick={() => void run(() => unarchiveTask(task.id))}
            className={OUTLINE_BUTTON}
          >
            解除
          </button>
        ) : (
          !task.recurrence_rule && (
            <button
              type="button"
              onClick={() => void run(() => archiveTask(task.id))}
              className={OUTLINE_BUTTON}
            >
              <Archive aria-hidden className="h-[1.125rem] w-[1.125rem]" />
              アーカイブ
            </button>
          )
        )}
      </div>
    </div>
  );
}
