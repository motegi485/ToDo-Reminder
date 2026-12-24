import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { CircleCheckBig } from 'lucide-react';
import { CompletedRow } from '@/components/task/CompletedRow';
import { CardErrorFallback } from '@/components/task/CardErrorFallback';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { showToast } from '@/components/ui/Toast';
import { useFlipReorder } from '@/hooks/useFlipReorder';
import { useSyncStatus } from '@/hooks/useSyncStatus';
import { db } from '@/lib/db';
import { CONSTANTS } from '@/lib/constants';
import { uncompleteTask } from '@/lib/taskRepo';
import type { Task } from '@/types';

type Tab = 'done' | 'archive';

// 通知から開いた行が見つからないときに諦めるまでの時間（ListPage と同じ）。
const FOCUS_TIMEOUT_MS = 20000;

const NO_REOPENED: ReadonlyMap<string, Task> = new Map();

/** 完了済みのタスクを 2 つの一覧に分ける。メモや知らない種別の行は出さない。 */
function split(rows: Task[]): Record<Tab, Task[]> {
  const tasks = rows.filter((t) => t.kind == null);
  // 繰り返しはアーカイブできない。値が残っていても完了済みの側に出す。
  const isArchived = (t: Task) => t.archived_at != null && !t.recurrence_rule;
  return {
    done: tasks
      .filter((t) => !isArchived(t))
      .sort((a, b) => (b.completed_at ?? b.updated_at) - (a.completed_at ?? a.updated_at)),
    archive: tasks.filter(isArchived).sort((a, b) => (b.archived_at ?? 0) - (a.archived_at ?? 0)),
  };
}

// カードの根まで含めて強調・スクロールしてから外す。
function scrollToTaskWhenReady(id: string, attempts = 20): void {
  requestAnimationFrame(() => {
    const el = document.querySelector(`[data-task-id="${CSS.escape(id)}"]`);
    if (!el) {
      if (attempts > 0) scrollToTaskWhenReady(id, attempts - 1);
      return;
    }
    el.scrollIntoView({ block: 'center' });
    el.classList.add('task-focus-highlight');
    window.setTimeout(() => el.classList.remove('task-focus-highlight'), 2000);
  });
}

export default function CompletedPage() {
  const [tab, setTab] = useState<Tab>('done');
  const [searchParams, setSearchParams] = useSearchParams();
  // undefined = IndexedDB 読込中。
  const rows = useLiveQuery(() => db.tasks.where('status').equals('completed').toArray(), []);
  // 一度も同期に成功していない端末では自動で削除しないので、残り日数を出さない。
  const synced = useSyncStatus().lastOkAt !== null;
  const lists = rows === undefined ? undefined : split(rows);

  // チェックを外した行の控え（id → 外す前の行）。保存して DB の「完了」から消えた後も、
  // 吸い込みが始まるまで同じ位置に描くために持つ。
  const [reopened, setReopened] = useState(NO_REOPENED);
  const forgetReopened = (id: string) =>
    setReopened((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Map(prev);
      next.delete(id);
      return next;
    });
  // 先に保存する。途中で画面を移っても、戻した操作は失われない。
  const handleReopen = (task: Task) => {
    setReopened((prev) => new Map(prev).set(task.id, task));
    uncompleteTask(task.id).catch(() => {
      forgetReopened(task.id);
      showToast('保存に失敗しました', 'error');
    });
  };
  // 控えた後に行が変わって、完了のまま届いた（同期の取り込みなど）ときは、控えを捨てて普通の行に戻す。
  useEffect(() => {
    for (const row of rows ?? []) {
      const kept = reopened.get(row.id);
      if (kept && kept.updated_at !== row.updated_at) forgetReopened(row.id);
    }
  }, [rows, reopened]);
  // 控えは表示中の一覧のもの。切り替えたら捨てる（残すと、開き直したときに行がもう一度現れる）。
  const changeTab = (next: Tab) => {
    setReopened(NO_REOPENED);
    setTab(next);
  };

  // 通知タップのディープリンク（/done?task=<id>）: 該当する側を開いてスクロールし、強調する。
  const focusTaskId = searchParams.get('task');
  const focusTab: Tab | null = !focusTaskId
    ? null
    : lists?.done.some((t) => t.id === focusTaskId)
      ? 'done'
      : lists?.archive.some((t) => t.id === focusTaskId)
        ? 'archive'
        : null;
  useEffect(() => {
    if (!focusTaskId) return;
    const clear = () => setSearchParams({}, { replace: true });
    if (focusTab === null) {
      const timer = window.setTimeout(clear, FOCUS_TIMEOUT_MS);
      return () => window.clearTimeout(timer);
    }
    changeTab(focusTab);
    scrollToTaskWhenReady(focusTaskId);
    clear();
    // setSearchParams は毎レンダー変わるため依存に含めない。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusTaskId, focusTab]);

  // DB からは消えていて、控えだけで描いている行（退場中）。件数には数えない。
  const liveIds = new Set(rows?.map((t) => t.id));
  const departing = [...reopened.values()].filter((t) => !liveIds.has(t.id));
  const shown =
    rows === undefined ? [] : departing.length > 0 ? split([...rows, ...departing])[tab] : lists![tab];

  const pageRef = useRef<HTMLDivElement>(null);
  useFlipReorder(pageRef, JSON.stringify(shown.map((t) => t.id)), tab);

  return (
    <div ref={pageRef} className="pb-4">
      <header data-flip-id="header" className="mb-4 flex items-center gap-3">
        <span
          aria-hidden="true"
          className="flex-none flex h-9 w-9 items-center justify-center rounded-xl
                     bg-brand-600 text-white dark:bg-brand-400 dark:text-slate-900"
        >
          <CircleCheckBig className="h-[1.125rem] w-[1.125rem]" />
        </span>
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl font-semibold leading-tight tracking-tight">完了済み</h1>
          <p className="mt-0.5 text-xs leading-tight text-slate-500 dark:text-slate-400">
            {lists
              ? `完了済み ${lists.done.length}件・アーカイブ ${lists.archive.length}件`
              : '\u00A0'}
          </p>
        </div>
      </header>

      {lists && (
        <>
          <div data-flip-id="tabs" className="mb-3">
            <SegmentedControl<Tab>
              block
              ariaLabel="表示する一覧"
              value={tab}
              onChange={changeTab}
              options={[
                { value: 'done', label: `完了済み ${lists.done.length}` },
                { value: 'archive', label: `アーカイブ ${lists.archive.length}` },
              ]}
            />
          </div>

          <p
            data-flip-id="note"
            className="mx-0.5 mb-3 text-[0.8125rem] leading-relaxed text-slate-600 dark:text-slate-400"
          >
            {tab === 'archive'
              ? 'アーカイブしたタスクは自動では削除されません。'
              : synced
                ? `完了から ${CONSTANTS.COMPLETED_RETENTION_DAYS} 日たつと自動で削除されます。残したいものはアーカイブへ。チェックを外すと一覧に戻ります。`
                : 'チェックを外すと一覧に戻ります。'}
          </p>

          {shown.length === 0 ? (
            <p className="mt-12 text-center text-sm text-slate-500 dark:text-slate-400">
              {tab === 'done' ? '完了済みのタスクはありません' : 'アーカイブしたタスクはありません'}
            </p>
          ) : (
            <div data-flip-id="list">
              <div data-flip-list className="space-y-2.5">
                {shown.map((t) => (
                  <ErrorBoundary
                    key={t.id}
                    label={`completed:${t.id}`}
                    resetKey={String(t.updated_at)}
                    fallback={(_e, reset) => <CardErrorFallback task={t} onRetry={reset} />}
                  >
                    <CompletedRow
                      task={t}
                      archived={tab === 'archive'}
                      showDays={synced}
                      reopened={reopened.get(t.id)?.updated_at === t.updated_at}
                      departing={!liveIds.has(t.id)}
                      onReopen={handleReopen}
                      onDeparted={forgetReopened}
                    />
                  </ErrorBoundary>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
