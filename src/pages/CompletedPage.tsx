import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { CircleCheckBig } from 'lucide-react';
import { CompletedRow } from '@/components/task/CompletedRow';
import { CardErrorFallback } from '@/components/task/CardErrorFallback';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import { SegmentedControl } from '@/components/ui/SegmentedControl';
import { useSyncStatus } from '@/hooks/useSyncStatus';
import { db } from '@/lib/db';
import { CONSTANTS } from '@/lib/constants';
import type { Task } from '@/types';

type Tab = 'done' | 'archive';

// 通知から開いた行が見つからないときに諦めるまでの時間（ListPage と同じ）。
const FOCUS_TIMEOUT_MS = 20000;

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
    setTab(focusTab);
    scrollToTaskWhenReady(focusTaskId);
    clear();
    // setSearchParams は毎レンダー変わるため依存に含めない。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusTaskId, focusTab]);

  const shown = lists?.[tab] ?? [];

  return (
    <div className="pb-4">
      <header className="mb-4 flex items-center gap-3">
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
          <div className="mb-3">
            <SegmentedControl<Tab>
              block
              ariaLabel="表示する一覧"
              value={tab}
              onChange={setTab}
              options={[
                { value: 'done', label: `完了済み ${lists.done.length}` },
                { value: 'archive', label: `アーカイブ ${lists.archive.length}` },
              ]}
            />
          </div>

          <p className="mx-0.5 mb-3 text-[0.8125rem] leading-relaxed text-slate-600 dark:text-slate-400">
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
            <div className="space-y-2.5">
              {shown.map((t) => (
                <ErrorBoundary
                  key={t.id}
                  label={`completed:${t.id}`}
                  resetKey={String(t.updated_at)}
                  fallback={(_e, reset) => <CardErrorFallback task={t} onRetry={reset} />}
                >
                  <CompletedRow task={t} archived={tab === 'archive'} showDays={synced} />
                </ErrorBoundary>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
