import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, Inbox, MoreVertical, Pencil, Trash2 } from 'lucide-react';
import {
  DndContext,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { SortableTaskCard } from '@/components/task/SortableTaskCard';
import { SortableMemoCard } from '@/components/memo/SortableMemoCard';
import { CardErrorFallback } from '@/components/task/CardErrorFallback';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import { DeleteProjectDialog } from './DeleteProjectDialog';
import { RenameProjectDialog } from './RenameProjectDialog';
import { isDepartingRow, sortTasksInGroup } from '@/lib/sort';
import { reorderTask } from '@/lib/taskRepo';
import { finishFlips } from '@/hooks/useFlipReorder';
import { holdFlights } from '@/lib/completionFlight';
import { isExpanded, toggleExpanded } from '@/lib/projectExpansion';
import { isMemo, type Task } from '@/types';

interface Props {
  name: string | null;
  tasks: Task[];
  /** 完了にした直後で、まだ一覧に残しておく行の id（completionEvents.ts）。 */
  departures: ReadonlySet<string>;
  onEdit: (task: Task) => void;
  isFirstGroup: boolean;
  /** 'accordion'（既定・現行動作） | 'filtered'（常時展開・chevron 非表示） */
  variant?: 'accordion' | 'filtered';
}

const SYNC_EVENT = 'todo:project-states-changed';

export function ProjectGroup({
  name,
  tasks,
  departures,
  onEdit,
  isFirstGroup,
  variant = 'accordion',
}: Props) {
  const [open, setOpen] = useState<boolean>(() => isExpanded(name));
  const [menuOpen, setMenuOpen] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  // ドラッグ確定直後の楽観的 active 並び順。DB(live query)が追いつくまでの一瞬だけ使い、
  // スナップバック/二重アニメを防ぐ。DB 由来の並びが変わったら破棄する（下の effect で reconcile）。
  const [overrideActiveIds, setOverrideActiveIds] = useState<string[] | null>(null);
  const overrideBaseRef = useRef<string>('');
  const menuRef = useRef<HTMLDivElement>(null);

  // マウス=8px ドラッグで即開始 / タッチ=200ms 長押しで開始（スクロール誤爆を避ける） / キーボード対応。
  // PointerSensor はタッチでも即発火し長押しを無効化するため使わない。
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 8 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  useEffect(() => {
    const handler = () => setOpen(isExpanded(name));
    window.addEventListener(SYNC_EVENT, handler);
    return () => window.removeEventListener(SYNC_EVENT, handler);
  }, [name]);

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

  const handleToggle = () => setOpen(toggleExpanded(name));

  const isUncategorized = name === null;

  // 一覧に出す行（未完了のタスクとメモ）を effective 降順（手動並べ替え可）に並べる。
  // メモはタスクと混ざったまま同じ並べ替え空間に入る。完了したタスクは出さないが、
  // この端末で完了にした直後の行だけは、吸い込みが始まるまで同じ位置に残る（退場中）。
  const activeTasks = sortTasksInGroup(tasks, departures);
  const isDeparting = (t: Task) => isDepartingRow(t, departures);
  // 見出しの「残り N」はタスクだけを数える。メモは完了の概念を持たない。
  const remaining = activeTasks.filter((t) => !isMemo(t) && !isDeparting(t)).length;
  const sortedActiveIds = activeTasks.map((t) => t.id);
  const activeIdsKey = sortedActiveIds.join('|');

  // 楽観的 override は「id 集合が一致するとき」だけ採用する（完了/新規で集合が変わったら無視）。
  const overrideUsable =
    overrideActiveIds !== null &&
    overrideActiveIds.length === sortedActiveIds.length &&
    overrideActiveIds.every((id) => sortedActiveIds.includes(id));
  const displayActiveIds = overrideUsable ? (overrideActiveIds as string[]) : sortedActiveIds;

  const activeById = new Map(activeTasks.map((t) => [t.id, t]));
  const displayActive = displayActiveIds.map((id) => activeById.get(id)).filter(Boolean) as Task[];

  // DB 由来の active 並びが override 設定時から変わったら（＝永続化が反映された）override を破棄する。
  useEffect(() => {
    if (overrideActiveIds === null) return;
    if (activeIdsKey !== overrideBaseRef.current) setOverrideActiveIds(null);
  }, [activeIdsKey, overrideActiveIds]);

  const handleDragEnd = (e: DragEndEvent) => {
    setIsDragging(false);
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const current = displayActiveIds;
    const oldIndex = current.indexOf(active.id as string);
    const newIndex = current.indexOf(over.id as string);
    if (oldIndex < 0 || newIndex < 0) return;
    const newArr = arrayMove(current, oldIndex, newIndex);
    // 楽観的に即描画（この時点の DB 順をスナップショットして reconcile 基準にする）。
    overrideBaseRef.current = activeIdsKey;
    setOverrideActiveIds(newArr);
    // 表示は降順なので above=1つ上(より大)、below=1つ下(より小)。退場中の行は隣に数えない。
    const staying = newArr.filter((id) => !isDeparting(activeById.get(id)!));
    const at = staying.indexOf(active.id as string);
    const aboveId = staying[at - 1] ?? null;
    const belowId = staying[at + 1] ?? null;
    // 永続化に失敗したら楽観 override を捨てて DB の並び（＝元の順）へ戻す。
    void reorderTask(active.id as string, aboveId, belowId).catch(() => setOverrideActiveIds(null));
  };

  // ドラッグ中〜ドロップ確定（override が生きている間）は @dnd-kit の settle に一任する。
  // その間は一覧の補間（useFlipReorder）を止め、完了したカードも外さずに待たせて、
  // transform の奪い合い・二重アニメを避ける。
  const reordering = isDragging || overrideActiveIds !== null;
  useLayoutEffect(() => (reordering ? holdFlights() : undefined), [reordering]);

  const effectiveOpen = variant === 'filtered' ? true : open;

  const nameContent = (
    <>
      {isUncategorized && (
        <Inbox className="h-[1.125rem] w-[1.125rem] shrink-0 text-slate-400 dark:text-slate-500" />
      )}
      <span
        className={
          isUncategorized ? 'text-slate-500 dark:text-slate-400' : 'text-slate-900 dark:text-slate-100'
        }
      >
        {name ?? 'その他'}
      </span>
    </>
  );

  return (
    <section
      data-flip-id={JSON.stringify(name)}
      className={
        variant === 'filtered'
          ? ''
          : `mt-7 first:mt-1 ${
              isUncategorized && !isFirstGroup
                ? 'pt-5 border-t border-dashed border-slate-200 dark:border-slate-700'
                : ''
            }`
      }
    >
      <div className="flex items-center gap-1.5 px-0.5 pb-3">
        {variant === 'filtered' ? (
          <h2 className="flex min-w-0 flex-1 items-center gap-1.5 text-[1.375rem] font-bold tracking-tight">
            {nameContent}
            <span className="flex-1" />
            <span className="text-sm font-normal text-slate-500 dark:text-slate-400">
              残り {remaining}
            </span>
          </h2>
        ) : (
          <button
            type="button"
            onClick={handleToggle}
            className="flex min-w-0 flex-1 items-center gap-2 text-left"
          >
            <h2 className="flex items-center gap-1.5 text-[1.375rem] font-bold tracking-tight">
              {nameContent}
            </h2>
            <ChevronDown
              className={`h-5 w-5 shrink-0 text-slate-400 dark:text-slate-500 transition-transform duration-200 ${open ? 'rotate-180' : ''}`}
            />
            <span className="flex-1" />
            <span className="text-sm text-slate-500 dark:text-slate-400">残り {remaining}</span>
          </button>
        )}

        {name !== null && (
          <div ref={menuRef} className="relative">
            <button
              type="button"
              aria-label="プロジェクトメニュー"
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
                className="absolute right-0 top-full mt-1 z-50 min-w-[150px] origin-top-right menu-in whitespace-nowrap rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg py-1 text-[0.9375rem]"
              >
                <button
                  type="button"
                  role="menuitem"
                  className="flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-slate-100 dark:hover:bg-slate-800"
                  onClick={() => {
                    setMenuOpen(false);
                    setRenameOpen(true);
                  }}
                >
                  <Pencil aria-hidden className="h-4 w-4 text-slate-400 dark:text-slate-500" />
                  名前を変更
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-red-600 hover:bg-red-50 dark:hover:bg-red-900/30"
                  onClick={() => {
                    setMenuOpen(false);
                    setDeleteOpen(true);
                  }}
                >
                  <Trash2 aria-hidden className="h-4 w-4" />
                  プロジェクトを削除
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {effectiveOpen && (
        <div data-flip-list className="space-y-2.5">
          {activeTasks.length === 0 && (
            <p className="flex h-10 items-center border-t border-slate-300 px-0.5 text-sm text-slate-600 dark:border-slate-700 dark:text-slate-400">
              未完了のタスクはありません
            </p>
          )}
          {/* DndContext/SortableContext は DOM を描かないので、data-flip-list の直下は
              data-task-id を持つカード群のまま（FLIP 無傷）。 */}
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragStart={() => {
              finishFlips();
              setIsDragging(true);
            }}
            onDragEnd={handleDragEnd}
            onDragCancel={() => setIsDragging(false)}
          >
            <SortableContext items={displayActiveIds} strategy={verticalListSortingStrategy}>
              {/* タスクとメモは同じ列に混在する。種別はカードの見た目
                  （丸チェック / コピーアイコン）で区別し、並べ替えは両方に効く。 */}
              {displayActive.map((t) => (
                // カード 1 枚の例外で一覧ごと落とさない。境界は通常時 children を
                // そのまま返すので、一覧の直下は data-task-id を持つカードのまま（FLIP 無傷）。
                <ErrorBoundary
                  key={t.id}
                  label={`card:${t.id}`}
                  resetKey={String(t.updated_at)}
                  fallback={(_e, reset) => <CardErrorFallback task={t} onRetry={reset} />}
                >
                  {isMemo(t) ? (
                    <SortableMemoCard memo={t} onEdit={onEdit} />
                  ) : (
                    <SortableTaskCard task={t} onEdit={onEdit} departing={isDeparting(t)} />
                  )}
                </ErrorBoundary>
              ))}
            </SortableContext>
          </DndContext>
        </div>
      )}

      {renameOpen && name !== null && (
        <RenameProjectDialog open={renameOpen} currentName={name} onClose={() => setRenameOpen(false)} />
      )}
      {deleteOpen && name !== null && (
        <DeleteProjectDialog
          open={deleteOpen}
          name={name}
          rows={tasks}
          onClose={() => setDeleteOpen(false)}
        />
      )}
    </section>
  );
}

export function emitProjectStatesChanged(): void {
  window.dispatchEvent(new CustomEvent(SYNC_EVENT));
}
