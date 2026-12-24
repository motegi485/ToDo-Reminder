import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import {
  Bell,
  CalendarClock,
  CalendarPlus,
  Check,
  ChevronDown,
  Clock,
  MoreVertical,
  Pencil,
  Repeat,
  Trash2,
} from 'lucide-react';
import { accentForTask } from './accentColor';
import { QuantitativeProgress } from './QuantitativeProgress';
import { SubtaskList } from './SubtaskList';
import { stopCardDrag } from './stopCardDrag';
import { normalizeSubtasks } from '@/lib/subtasks';
import { DueDateSheet } from './DueDateSheet';
import { SnoozeSheet } from './SnoozeSheet';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { completeTask, deleteTask, restoreTask, setQuantitativeValue } from '@/lib/taskRepo';
import { endDeparture } from '@/lib/completionEvents';
import { scheduleFlight } from '@/lib/completionFlight';
import { showToast } from '@/components/ui/Toast';
import { haptic } from '@/hooks/useHaptic';
import { FLY_OUT_MS, useSwipeAction } from '@/hooks/useSwipeAction';
import { prefersReducedMotion } from '@/lib/motion';
import { formatDuePill, formatReminderAbsolute, formatReminderOffset } from '@/lib/format';
import type { Task } from '@/types';

// 完了のチェックを見せてから、カードを一覧から外すまでの時間。
const CHECK_SHOWN_MS = 380;
// 「動きを減らす」設定では吸い込みを出さないので、短くする。
const CHECK_SHOWN_REDUCED_MS = 200;

// 削除の取り消しトーストの表示時間。既定の 3 秒より長くして押す余裕を作る。
const UNDO_TOAST_MS = 5000;

interface Props {
  task: Task;
  onEdit?: (task: Task) => void;
  hideMenu?: boolean;
  showProjectLabel?: boolean;
  /**
   * 完了になり、一覧から外れるまでの間か。true になったら、チェックを見せてから
   * 「完了済み」のアイコンへ吸い込ませる。
   */
  departing?: boolean;
  // ドラッグ並べ替え用（SortableTaskCard から注入）。未指定なら従来どおりの静的カード。
  dragRef?: (el: HTMLElement | null) => void;
  dragStyle?: CSSProperties;
  dragHandleProps?: Record<string, unknown>;
  isDragging?: boolean;
}

export function TaskCard({
  task,
  onEdit,
  hideMenu,
  showProjectLabel,
  departing = false,
  dragRef,
  dragStyle,
  dragHandleProps,
  isDragging,
}: Props) {
  const accent = accentForTask(task);
  const [menuOpen, setMenuOpen] = useState(false);
  const [dueSheetOpen, setDueSheetOpen] = useState(false);
  const [snoozeSheetOpen, setSnoozeSheetOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // 未完了のサブタスクを残したまま親を完了させようとしたときの確認。
  const [confirmComplete, setConfirmComplete] = useState(false);
  // サブタスクの展開状態。**永続化しない**（毎回折りたたみで開く）。
  // 一覧の情報密度を上げないことがこの機能の目的なので、既定は常に畳んだ状態にする。
  const [expanded, setExpanded] = useState(false);
  const [showQuantModal, setShowQuantModal] = useState(false);
  const [completionDraft, setCompletionDraft] = useState('');
  // 完了を書き込んでいる間の楽観表示。書き込む前の版を持ち、行が新しくなったら効かなくなる
  // （完了の後は departing が引き継ぐ。元に戻したときに残らない）。
  const [pendingVersion, setPendingVersion] = useState<number | null>(null);
  const pending = pendingVersion === task.updated_at;
  const [animateCheck, setAnimateCheck] = useState(false);
  // アクションラベル 1 つぶんの実幅(px)。文字サイズ設定で変わるため実測する。
  const [actionLabelWidth, setActionLabelWidth] = useState(0);
  const measureActionLabel = useCallback((el: HTMLSpanElement | null) => {
    if (el) setActionLabelWidth(el.offsetWidth);
  }, []);
  const menuRef = useRef<HTMLDivElement>(null);
  const quantInputRef = useRef<HTMLInputElement>(null);
  // カードを操作して完了にしたときの、チェックを見せ始めた時刻。
  const checkedAt = useRef<number | null>(null);
  // 右スワイプで完了にしたか。指を離した位置から、待たずに吸い込む。
  const swiped = useRef(false);
  // カード面を静止位置へ戻す（useSwipeAction の close）。
  const swipeCloseRef = useRef<() => void>(() => {});

  useEffect(() => {
    if (!menuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (!menuRef.current) return;
      if (!menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  // このカードが描くのは、未完了のタスクと、完了して一覧から外れる途中のタスク。
  // 数量の入力画面で目標に達したときは、画面が閉じてからチェックを見せる。
  const leaving = departing && !showQuantModal;
  const showChecked = pending || leaving;
  const dimClass = showChecked ? 'opacity-60' : 'opacity-100';
  // サブタスクは必ず正規化してから読む。pull はサーバー応答をそのまま Dexie へ入れるため、
  // 別バージョンのクライアントが書いた形や壊れた値がここまで届きうる（src/lib/subtasks.ts）。
  const subtasks = normalizeSubtasks(task.subtasks);
  const doneCount = subtasks?.filter((s) => s.done).length ?? 0;
  // 未完了の子を残したままの完了は「確認してから」。
  const hasUnfinishedSubtasks = subtasks !== null && doneCount < subtasks.length;
  const due = task.due_date ? formatDuePill(task.due_date, new Date(), true) : null;
  const dueToneClass = due
    ? {
        overdue: 'bg-red-50 text-red-600 dark:bg-red-950/40 dark:text-red-400',
        today: 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-400',
        normal: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
      }[due.tone]
    : '';
  const dueToneHoverClass = due
    ? {
        overdue: 'hover:bg-red-100 dark:hover:bg-red-950/60',
        today: 'hover:bg-amber-100 dark:hover:bg-amber-950/60',
        normal: 'hover:bg-slate-200 dark:hover:bg-slate-700',
      }[due.tone]
    : '';
  const recurrenceLabel = task.recurrence_rule
    ? { daily: '毎日', weekly: '毎週', monthly: '毎月' }[task.recurrence_rule.type]
    : null;
  // リマインダー表示: 繰り返し → N分前 / 非繰り返し → 絶対時刻。
  const reminderLabel = task.recurrence_rule
    ? task.reminder_offset !== null
      ? formatReminderOffset(task.reminder_offset)
      : null
    : task.reminder_time
      ? formatReminderAbsolute(task.reminder_time)
      : null;

  /**
   * active なシンプルタスクの完了。**先に保存する**ので、途中で画面を移っても完了は失われない。
   * 保存された行は一覧に「退場中」（departing）として残り、続きは下の effect が受け持つ。
   */
  const startCompletion = (bySwipe: boolean) => {
    if (pending || departing) return;
    haptic('success');
    setPendingVersion(task.updated_at);
    checkedAt.current = performance.now();
    swiped.current = bySwipe;
    if (!bySwipe && !prefersReducedMotion()) setAnimateCheck(true);
    completeTask(task.id).catch(() => {
      setPendingVersion(null);
      checkedAt.current = null;
      swiped.current = false;
      swipeCloseRef.current();
      showToast('保存に失敗しました', 'error');
    });
  };

  // 退場: チェックを見せてから、カード面の写しを飛ばして一覧から外す。
  useLayoutEffect(() => {
    const surface = swipe.surfaceRef.current;
    if (!leaving || !surface) return;
    const reduced = prefersReducedMotion();
    // サブタスクや数量で完了になったときは、ここで初めてチェックが入る。
    if (checkedAt.current === null) {
      checkedAt.current = performance.now();
      if (!reduced) setAnimateCheck(true);
    }
    const shownMs = reduced ? CHECK_SHOWN_REDUCED_MS : swiped.current ? 0 : CHECK_SHOWN_MS;
    const cancel = scheduleFlight({
      id: task.id,
      surface,
      delayMs: Math.max(0, checkedAt.current + shownMs - performance.now()),
      leave: () => endDeparture(task.id),
    });
    return () => {
      // カードが残ったまま退場でなくなった（元に戻した）ときのために、見た目と控えも戻す。
      cancel();
      checkedAt.current = null;
      swiped.current = false;
      setAnimateCheck(false);
      swipeCloseRef.current();
      endDeparture(task.id);
    };
    // swipe は毎レンダー作り直されるが、surfaceRef は不変。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leaving, task.id]);

  // 退場が終わる前にカードが消えた（画面の移動、絞り込み、グループを畳む）とき、控えを残さない。
  // 残すと、一覧を開き直したときに、完了した行がもう一度現れる。
  useEffect(() => () => endDeparture(task.id), [task.id]);

  const handleCheck = () => {
    if (openQuantModal()) return;
    // 未完了のサブタスクが残っているなら、完了させる前に一度確認する。
    if (hasUnfinishedSubtasks) {
      setConfirmComplete(true);
      return;
    }
    startCompletion(false);
  };

  /** 定量タスクなら進捗モーダルを開いて true を返す（完了とは限らないため別扱い）。 */
  const openQuantModal = (): boolean => {
    if (task.type !== 'quantitative') return false;
    if (departing) return true;
    setCompletionDraft('');
    setShowQuantModal(true);
    requestAnimationFrame(() => quantInputRef.current?.focus());
    return true;
  };

  const quantDelta = Number(completionDraft);
  const quantDeltaValid = Number.isFinite(quantDelta) && quantDelta > 0;

  const handleQuantCommit = async () => {
    if (!quantDeltaValid) return;
    const newVal = (task.current_value ?? 0) + Math.floor(quantDelta);
    try {
      await setQuantitativeValue(task.id, newVal);
    } catch {
      showToast('保存に失敗しました', 'error');
    } finally {
      setShowQuantModal(false);
    }
  };

  const handleDelete = async () => {
    setConfirmDelete(false);
    setMenuOpen(false);
    await deleteTask(task.id);
  };

  // 右スワイプ = 完了。カードは指を離した位置で止め、そこから吸い込ませる。
  // 定量タスクは完了とは限らない（進捗モーダルが開くだけ）ので、その場に戻す。
  const handleSwipeRight = () => {
    if (openQuantModal()) return;
    // 未完了のサブタスクが残っている場合、カードはその場に戻してから確認する
    // （commitRightBehavior が 'spring' なので useSwipeAction 側が既に戻している）。
    if (hasUnfinishedSubtasks) {
      setConfirmComplete(true);
      return;
    }
    startCompletion(true);
  };

  // 「延期」は単発タスクのリマインダーだけを先送りする操作なので、
  //  - 繰り返しタスク: reminder_time が周期境界から導出されるため出さない（taskRepo.snoozeTask）
  //  - リマインダー無し: 先送りする対象が無い
  // ぶんだけ左パネルが 1 段（削除のみ）に減る。
  const canSnooze = task.recurrence_rule === null && task.reminder_time !== null;
  const leftPanelWidth = actionLabelWidth * (canSnooze ? 2 : 1);

  const swipe = useSwipeAction({
    onCommitRight: handleSwipeRight,
    // カードがその場に残る操作は 'spring'（静止位置へ戻す）。
    //  - 未完了の定量タスク: 進捗モーダルが開くだけで、完了するとは限らない
    //  - 未完了の子が残るタスク: 確認ダイアログが開く。キャンセルされうる
    commitRightBehavior:
      task.type === 'quantitative' || hasUnfinishedSubtasks ? 'spring' : 'hold',
    leftPanelWidth,
    disabled: isDragging,
  });
  swipeCloseRef.current = swipe.close;

  // 「延期」はシートを開くだけ（カードはその場に残す）。閉じるとパネルも畳む。
  const handleSwipeSnooze = () => {
    swipe.close();
    setSnoozeSheetOpen(true);
  };

  // 左スワイプ = 削除。ソフト削除なので確認ダイアログではなく取り消しトーストで受ける。
  // カードは左へ抜けさせてから書き込む。
  const handleSwipeDelete = () => {
    swipe.flyOut('left');
    window.setTimeout(() => {
      void deleteTask(task.id)
        .then(() => {
          showToast('削除しました', 'info', {
            durationMs: UNDO_TOAST_MS,
            action: { label: '取り消す', onAction: () => void restoreTask(task.id, 'active') },
          });
        })
        .catch(() => {
          swipeCloseRef.current();
          showToast('削除に失敗しました', 'error');
        });
    }, prefersReducedMotion() ? 0 : FLY_OUT_MS);
  };

  // 根 div は @dnd-kit の setNodeRef とスワイプの受け口を兼ねる（中間 DOM を挟むと
  // useFlipReorder の「一覧の直下の data-task-id」対応が壊れるため）。
  const swipeRootRef = swipe.rootRef;
  const setRootRef = useCallback(
    (el: HTMLDivElement | null) => {
      swipeRootRef.current = el;
      dragRef?.(el);
    },
    [dragRef, swipeRootRef],
  );

  return (
    <div
      {...dragHandleProps}
      ref={setRootRef}
      data-task-id={task.id}
      style={dragStyle}
      className={[
        'relative rounded-[14px] shadow-card dark:shadow-none',
        // 横はスワイプで使うのでブラウザに渡さない。縦スクロールは従来どおり。
        'touch-pan-y',
        // 切り抜きはスワイプ中だけ。常時付けると三点メニューのドロップダウンが切れる。
        swipe.visible ? 'overflow-hidden' : '',
        // ドラッグ中は少し持ち上げて掴んでいる感を出す（他カードより前面へ）
        isDragging ? 'z-10 opacity-80 shadow-lg' : '',
        // 完了した後は、一覧から外れるまで操作を受け付けない
        pending || departing ? 'pointer-events-none' : '',
      ].join(' ')}
    >
      {/* スワイプで現れるアクション層。左端（完了）と右端（削除）を同時に敷き、
          カード面がどちらへ動いたかで露出する側が決まる。方向を state で持たなくて済む。 */}
      {/* アクション層は必ず「ずれている方向の片方だけ」を敷く。左右を同時に敷くと、
          カード面が大きくずれたときに両方が露出し、押しても何も起きない領域ができる。 */}

      {/* 右スワイプ = 完了。iOS はハプティクスが鳴らないため、
          しきい値到達はアイコンの拡大（視覚）で必ず伝える。 */}
      {swipe.visible && swipe.direction === 'right' && (
        <div
          aria-hidden
          className="absolute inset-0 flex items-center rounded-[14px] bg-brand-600 dark:bg-brand-500"
        >
          <span
            className={[
              'flex items-center gap-1.5 pl-5 text-white',
              'transition-transform duration-150 motion-reduce:transition-none',
              swipe.armed ? 'scale-110' : 'scale-100',
            ].join(' ')}
          >
            <Check className="h-5 w-5" strokeWidth={2.5} />
            <span className="text-[0.8125rem] font-medium">完了</span>
          </span>
        </div>
      )}

      {/* 左スワイプ = 延期 / 削除。しきい値を超えても即実行せず、ここへスナップしてから
          タップして確定する（破壊的な操作ほど段を増やす）。
          **露出しうる領域の全体をボタンにする。** ラベルの矩形だけを当たり判定にすると、
          スナップ位置より深くスワイプしたときに反応しない帯ができる。深く引いたぶんの余白は
          内側（左）のアクションが引き受ける。
          スワイプが始まってから描画したのでは最初の 1 フレームぶん指に追従できないので、
          常に置いて invisible で隠す（visibility:hidden はレイアウトを保つので幅を測れる）。 */}
      <div
        className={[
          'absolute inset-0 flex items-stretch justify-end overflow-hidden rounded-[14px]',
          swipe.visible && swipe.direction === 'left' ? '' : 'invisible',
        ].join(' ')}
      >
        {canSnooze && (
          <button
            type="button"
            tabIndex={swipe.opened ? 0 : -1}
            aria-hidden={!swipe.opened}
            onTouchStart={stopCardDrag}
            onClick={handleSwipeSnooze}
            className="flex flex-1 justify-end bg-sky-700 text-white dark:bg-sky-800"
          >
            <span className="flex w-[5.5rem] flex-col items-center justify-center gap-1">
              <Clock aria-hidden className="h-5 w-5" />
              <span className="text-[0.75rem] font-medium">延期</span>
            </span>
          </button>
        )}
        <button
          type="button"
          tabIndex={swipe.opened ? 0 : -1}
          aria-hidden={!swipe.opened}
          onTouchStart={stopCardDrag}
          onClick={handleSwipeDelete}
          className={[
            'flex justify-end bg-red-600 text-white dark:bg-red-700',
            // 延期が無いときは削除が余白も引き受ける
            canSnooze ? 'shrink-0' : 'flex-1',
          ].join(' ')}
        >
          {/* 幅は文字サイズ設定で変わるためラベルを実測し、スナップ位置に使う。 */}
          <span
            ref={measureActionLabel}
            className="flex w-[5.5rem] flex-col items-center justify-center gap-1"
          >
            <Trash2 aria-hidden className="h-5 w-5" />
            <span className="text-[0.75rem] font-medium">削除</span>
          </span>
        </button>
      </div>

      {/* カード面。translateX はこの層に当てる（根の transform は @dnd-kit が使う）。
          静止時は transform を残さない（内側の fixed 要素の containing block が変わるため）。 */}
      <div
        ref={swipe.surfaceRef}
        className="relative rounded-[14px] bg-white dark:bg-[#1c1c1e] py-3.5 px-4"
      >
        {/* パネルが開いている間は、カード面へのタップを「閉じる」に振り替える
            （ずれた位置のチェックや期限ピルを誤って押させない）。 */}
        {swipe.opened && (
          <button
            type="button"
            aria-label="操作を閉じる"
            onTouchStart={stopCardDrag}
            onClick={() => swipe.close()}
            className="absolute inset-0 z-10 rounded-[14px]"
          />
        )}
        {/* 1 行目: チェック・本文・2/4・期限ピル・メニュー。サブタスクのチェックリストは
            この行の外（下）に置く。本文列は右側の 2/4・期限ピル・メニューに幅を譲るため、
            390px 幅で期限つきのタスクだと 100px 程度まで狭くなり、その列にチェックリストを
            入れると 1〜2 文字ごとに折り返して読めない。 */}
        <div className="flex items-start gap-3">
          <div
            className={`flex items-start gap-3 min-w-0 flex-1 transition-opacity duration-300 ${dimClass}`}
          >
            {/* 丸チェックボックス（アクセント色） */}
            <button
              type="button"
              // 吸い込みで、写しが縮んでいく芯（completionFlight.ts）
              data-completion-dot
              aria-label="完了にする"
              onTouchStart={stopCardDrag}
              onClick={handleCheck}
              onAnimationEnd={() => setAnimateCheck(false)}
              className={[
                'relative mt-0.5 h-6 w-6 shrink-0 rounded-full border-2 flex items-center justify-center',
                // 視覚は 24px のまま、当たり判定だけ擬似要素で広げる（誤タップ対策）
                "before:absolute before:-inset-2 before:rounded-full before:content-['']",
                'transition-[background-color,border-color,transform] active:scale-90',
                showChecked ? `${accent.bg} border-transparent` : `${accent.border} bg-transparent`,
                animateCheck ? 'task-cb-pop' : '',
              ].join(' ')}
            >
              {showChecked && (
                <svg viewBox="0 0 16 16" className="h-3.5 w-3.5 text-white">
                  <path
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M3 8.5l3 3 7-7"
                    className={animateCheck ? 'task-cb-draw' : undefined}
                    style={animateCheck ? { strokeDasharray: 22, strokeDashoffset: 22 } : undefined}
                  />
                </svg>
              )}
            </button>

            {/* 本文 */}
            <div className="min-w-0 flex-1">
              <div
                className={[
                  'text-[0.9375rem] leading-snug break-words',
                  showChecked
                    ? 'text-slate-400 dark:text-slate-500'
                    : 'text-slate-900 dark:text-slate-100',
                ].join(' ')}
              >
                {task.title}
              </div>

              {/* サブタスクの進捗バー。件数（2/4）はカード右上に置くため、ここは細いバーだけ。
                  定量タスクのバー（h-1.5・数値がバーの上）と高さと数値の位置で見分けられるようにする
                  （サブタスクは simple 限定なので同じカードに 2 本並ぶことはないが、一覧では混在する）。 */}
              {subtasks && (
                <div className="mt-1.5 h-1 overflow-hidden rounded-full bg-slate-200 dark:bg-slate-700">
                  <div
                    className={`h-full ${accent.bg} transition-[width] duration-300 ease-out motion-reduce:transition-none`}
                    style={{ width: `${(doneCount / subtasks.length) * 100}%` }}
                  />
                </div>
              )}

              {/* 定量タスク：数値（タップ編集可）＋全幅バー。期限は右端の期限ピルへ一本化した。 */}
              {task.type === 'quantitative' && <QuantitativeProgress task={task} />}

              {/* 繰り返し / リマインダー（アイコン付き・1行にまとめる） */}
              {(recurrenceLabel || reminderLabel) && (
                <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[0.75rem] text-slate-500 dark:text-slate-400">
                  {recurrenceLabel && (
                    <span className="inline-flex items-center gap-1">
                      <Repeat aria-hidden className="h-3 w-3" />
                      {recurrenceLabel}
                    </span>
                  )}
                  {recurrenceLabel && reminderLabel && <span aria-hidden>·</span>}
                  {reminderLabel && (
                    <span className="inline-flex items-center gap-1">
                      <Bell aria-hidden className="h-3 w-3" />
                      <span className="sr-only">リマインダー </span>
                      {reminderLabel}
                    </span>
                  )}
                </div>
              )}

              {/* プロジェクトラベル（従来どおり） */}
              {showProjectLabel && task.project_name && (
                <div className="mt-0.5 text-[0.6875rem] text-slate-400">{task.project_name}</div>
              )}
            </div>
          </div>

          {/* サブタスクの進捗と開閉。**展開の導線はこのボタンだけにする。**
              カード面のタップはスワイプ（横）と長押しドラッグ（@dnd-kit）の起点を兼ねており、
              そこへ展開を足すと、スワイプを途中でやめただけで誤って開くようになる。 */}
          {subtasks && (
            <button
              type="button"
              aria-expanded={expanded}
              aria-label={`サブタスク ${subtasks.length} 件中 ${doneCount} 件完了。${expanded ? '折りたたむ' : '展開する'}`}
              onTouchStart={stopCardDrag}
              onClick={(e) => {
                e.stopPropagation();
                setExpanded((v) => !v);
              }}
              className={[
                'mt-0.5 shrink-0 self-start inline-flex items-center gap-0.5 rounded-full py-0.5 pl-1.5 pr-0.5',
                'text-[0.75rem] tabular-nums whitespace-nowrap transition-colors',
                'text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800',
                showChecked ? 'opacity-60' : '',
              ].join(' ')}
            >
              {doneCount}/{subtasks.length}
              <ChevronDown
                aria-hidden
                className={[
                  'h-4 w-4 transition-transform duration-200 motion-reduce:transition-none',
                  expanded ? 'rotate-180' : '',
                ].join(' ')}
              />
            </button>
          )}

          {/* 期限ピル（本文の右・三点メニューの左）。期限は表示専用メタデータ。
              カレンダーアイコンで「期限」だと一目で分かるようにする（リマインダーの Bell と語彙を分ける）。 */}
          {due &&
            (hideMenu ? (
              <span
                className={[
                  'mt-0.5 shrink-0 self-start inline-flex items-center gap-1 rounded-full px-2 py-0.5',
                  'text-[0.75rem] tabular-nums whitespace-nowrap',
                  dueToneClass,
                  showChecked ? 'opacity-60' : '',
                ].join(' ')}
              >
                <CalendarClock aria-hidden className="h-3 w-3 shrink-0" />
                <span className="sr-only">期限 </span>
                {due.text}
              </span>
            ) : (
              <button
                type="button"
                aria-label="期限を変更"
                onTouchStart={stopCardDrag}
                onClick={(e) => {
                  e.stopPropagation();
                  setDueSheetOpen(true);
                }}
                className={[
                  'relative mt-0.5 shrink-0 self-start inline-flex items-center gap-1 rounded-full px-2 py-0.5',
                  'text-[0.75rem] tabular-nums whitespace-nowrap transition-colors',
                  // 当たり判定を縦にわずかに広げる（見た目は不変）
                  "before:absolute before:-inset-y-1.5 before:-inset-x-0.5 before:content-['']",
                  dueToneClass,
                  dueToneHoverClass,
                  showChecked ? 'opacity-60' : '',
                ].join(' ')}
              >
                <CalendarClock aria-hidden className="h-3 w-3 shrink-0" />
                {due.text}
              </button>
            ))}

          {!hideMenu && (
            <div ref={menuRef} className="relative">
              <button
                type="button"
                aria-label="メニュー"
                onTouchStart={stopCardDrag}
                onClick={(e) => {
                  e.stopPropagation();
                  setMenuOpen((v) => !v);
                }}
                className="p-2 -m-2 rounded hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-400"
              >
                <MoreVertical className="h-[1.125rem] w-[1.125rem]" />
              </button>
              {menuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 top-full mt-1 z-50 min-w-[150px] origin-top-right menu-in rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg py-1 text-[0.9375rem]"
                >
                  {/* 期限なし・非繰り返しのみ「期限を設定」を出す（期限ありは右ピルから、繰り返しは排他のため出さない） */}
                  {task.due_date === null && !task.recurrence_rule && (
                    <button
                      type="button"
                      role="menuitem"
                      className="flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
                      onClick={() => {
                        setMenuOpen(false);
                        setDueSheetOpen(true);
                      }}
                    >
                      <CalendarPlus aria-hidden className="h-4 w-4 text-slate-400 dark:text-slate-500" />
                      期限を設定
                    </button>
                  )}
                  {/* スワイプを唯一の操作経路にしない。延期もスワイプと同じ条件でここに出す。 */}
                  {canSnooze && (
                    <button
                      type="button"
                      role="menuitem"
                      className="flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
                      onClick={() => {
                        setMenuOpen(false);
                        setSnoozeSheetOpen(true);
                      }}
                    >
                      <Clock aria-hidden className="h-4 w-4 text-slate-400 dark:text-slate-500" />
                      延期
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    className="flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
                    onClick={() => {
                      setMenuOpen(false);
                      onEdit?.(task);
                    }}
                  >
                    <Pencil aria-hidden className="h-4 w-4 text-slate-400 dark:text-slate-500" />
                    編集
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-red-600 hover:bg-red-50 dark:hover:bg-red-900/30"
                    onClick={() => {
                      setMenuOpen(false);
                      setConfirmDelete(true);
                    }}
                  >
                    <Trash2 aria-hidden className="h-4 w-4" />
                    削除
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
        {/* /1 行目 */}

        {/* サブタスクのチェックリスト。カードの幅いっぱい（チェックボックスの幅ぶん字下げ）を
            使い、1 行目の本文列の幅に縛られない。
            grid-template-rows の 0fr→1fr で、中身の高さを測らずに開閉できる。
            畳んだ状態でも DOM に残すことで、閉じる側もアニメーションする。
            並び順の変化ではないため useFlipReorder（一覧の直下の data-task-id を見る）
            は走らず、下のカードはこの高さ変化に自然に追従する。 */}
        {subtasks && (
          <div
            className={[
              'grid transition-[grid-template-rows] duration-300 ease-out motion-reduce:transition-none',
              expanded ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]',
            ].join(' ')}
          >
            <div className="overflow-hidden">
              {/* pl-9 = チェックボックス（h-6 w-6）+ gap-3。本文の左端に揃える。 */}
              <div className={`pl-9 transition-opacity duration-300 ${dimClass}`}>
                {/* 畳んでいる間も DOM に残る（閉じる側もアニメーションさせるため）ので、
                    expanded を渡して中のボタンを tab 順から外させる。 */}
                <SubtaskList
                  taskId={task.id}
                  subtasks={subtasks}
                  accent={accent}
                  expanded={expanded}
                />
              </div>
            </div>
          </div>
        )}
      </div>
      {/* /カード面 */}

      {/* 進捗モーダルは body へ portal する。カード面には translateX が載りうるため、
          ここに置いたままだと fixed の containing block がカードになり位置が壊れる。 */}
      {showQuantModal && createPortal(
        <div
          className="fixed inset-0 z-40 bg-black/40 flex items-center justify-center"
          onClick={() => setShowQuantModal(false)}
          role="dialog"
          aria-modal="true"
          aria-label="進捗を記録"
          onKeyDown={(e) => { if (e.key === 'Escape') setShowQuantModal(false); }}
        >
          <div
            className="m-4 max-w-sm w-full rounded-2xl bg-white dark:bg-slate-900 p-5 space-y-4 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="text-sm font-medium text-slate-900 dark:text-slate-100">進捗を記録</div>
            <div className="flex gap-4 text-sm text-slate-600 dark:text-slate-400">
              <span>現在値: <span className="font-medium text-slate-900 dark:text-slate-100">{task.current_value ?? 0}</span></span>
              <span>目標値: <span className="font-medium text-slate-900 dark:text-slate-100">{task.target_value ?? 0}</span></span>
            </div>
            <div className="flex items-center gap-2">
              <label className="text-sm text-slate-600 dark:text-slate-400 shrink-0">追加する量:</label>
              <input
                ref={quantInputRef}
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                value={completionDraft}
                onChange={(e) => setCompletionDraft(e.target.value.replace(/[^0-9]/g, ''))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') { e.preventDefault(); void handleQuantCommit(); }
                  else if (e.key === 'Escape') setShowQuantModal(false);
                }}
                className="flex-1 min-w-0 px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-sm"
                placeholder="0"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className="px-3 py-1.5 rounded-lg text-sm bg-slate-100 dark:bg-slate-800"
                onClick={() => setShowQuantModal(false)}
              >
                キャンセル
              </button>
              <button
                type="button"
                disabled={!quantDeltaValid}
                className={`px-3 py-1.5 rounded-lg text-sm text-white ${accent.bg} disabled:opacity-40 disabled:cursor-not-allowed`}
                onClick={() => void handleQuantCommit()}
              >
                記録
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
      <ConfirmDialog
        open={confirmDelete}
        title={`「${task.title}」を削除しますか？`}
        confirmLabel="削除"
        destructive
        onConfirm={handleDelete}
        onCancel={() => setConfirmDelete(false)}
      />
      {/* 未完了の子を残したままの完了。子は書き換えず、親の status だけを進める
          （子を巻き込んで完了にすると、未完了へ戻したときに元の状態を復元できない）。 */}
      <ConfirmDialog
        open={confirmComplete}
        title={`未完了のサブタスクが ${subtasks ? subtasks.length - doneCount : 0} 件あります`}
        description="このタスクを完了にしますか？ サブタスクのチェックはそのまま残ります。"
        confirmLabel="完了にする"
        onConfirm={() => {
          setConfirmComplete(false);
          startCompletion(false);
        }}
        onCancel={() => setConfirmComplete(false)}
      />
      <DueDateSheet open={dueSheetOpen} onClose={() => setDueSheetOpen(false)} task={task} />
      <SnoozeSheet open={snoozeSheetOpen} onClose={() => setSnoozeSheetOpen(false)} task={task} />
    </div>
  );
}
