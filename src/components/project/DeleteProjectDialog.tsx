import { useRef } from 'react';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Modal } from '@/components/ui/Modal';
import { showToast } from '@/components/ui/Toast';
import { deleteProject, undoDeleteProject, type DeletedProject } from '@/lib/projectRepo';
import { countContents, type DeleteProjectMode } from '@/lib/projectRows';
import type { Task } from '@/types';

interface Props {
  open: boolean;
  name: string;
  /** プロジェクトの中身（完了済み・アーカイブ・メモを含む）。 */
  rows: Task[];
  onClose: () => void;
}

// 削除の「元に戻す」を出しておく時間。タスクの削除と揃える。
const UNDO_TOAST_MS = 5000;

const CHOICE_BUTTON =
  'flex min-h-[3.625rem] w-full flex-col items-start justify-center gap-0.5 rounded-lg px-3.5 py-2 text-left';

function undo(deleted: DeletedProject): void {
  void undoDeleteProject(deleted)
    .then((restored) => {
      // 削除の後に変わった行（別の端末の編集を受け取った行など）は戻さない。
      if (restored === 0) showToast('元に戻せませんでした（削除の後に変更されています）', 'warn');
      else if (restored < deleted.rows.length) {
        showToast('一部は元に戻せませんでした（削除の後に変更されています）', 'warn');
      }
    })
    .catch(() => showToast('保存に失敗しました', 'error'));
}

export function DeleteProjectDialog({ open, name, rows, onClose }: Props) {
  const busy = useRef(false);
  const counts = countContents(rows);
  const title = `「${name}」を削除しますか？`;

  const run = async (mode: DeleteProjectMode) => {
    if (busy.current) return;
    busy.current = true;
    try {
      const deleted = await deleteProject(name, mode);
      if (deleted) {
        showToast(`「${name}」を削除しました`, 'info', {
          durationMs: UNDO_TOAST_MS,
          action: { label: '元に戻す', onAction: () => undo(deleted) },
        });
      }
      onClose();
    } catch (err) {
      console.error('[deleteProject] failed:', err);
      showToast('削除に失敗しました', 'error');
    } finally {
      busy.current = false;
    }
  };

  if (counts.total === 0) {
    return (
      <ConfirmDialog
        open={open}
        title={title}
        confirmLabel="削除"
        destructive
        onCancel={onClose}
        // 押すまでの間に別の端末から中身が届いても、消さずに「その他」へ移す。
        onConfirm={() => void run('keep')}
      />
    );
  }

  const columns = [
    ['未完了', counts.active],
    ['完了済み', counts.done],
    ['アーカイブ', counts.archived],
    ['メモ', counts.memo],
  ] as const;

  return (
    <Modal open={open} onClose={onClose} ariaLabel="プロジェクトの削除">
      <div className="space-y-4 p-5">
        <h2 className="break-words text-base font-semibold">{title}</h2>
        <dl className="grid grid-cols-[repeat(4,minmax(max-content,1fr))] divide-x divide-slate-300 whitespace-nowrap border-y border-slate-400 dark:divide-slate-700 dark:border-slate-600">
          {columns.map(([label, count]) => (
            <div key={label} className="py-2.5 pl-2.5 first:pl-0">
              <dt className="text-xs text-slate-600 dark:text-slate-400">{label}</dt>
              <dd className="text-[1.375rem] font-bold leading-tight tabular-nums">
                {count}
                <span className="ml-0.5 text-xs font-normal text-slate-600 dark:text-slate-400">件</span>
              </dd>
            </div>
          ))}
        </dl>
        <p className="text-sm text-slate-600 dark:text-slate-300">
          中のタスクをどうするか選んでください。
        </p>
        <div className="space-y-2">
          <button
            type="button"
            onClick={() => void run('keep')}
            className={`${CHOICE_BUTTON} bg-brand-600 text-white hover:bg-brand-700 dark:bg-brand-400 dark:text-slate-900 dark:hover:bg-brand-300`}
          >
            <span className="text-[0.9375rem] font-semibold">プロジェクトだけ削除</span>
            <span className="text-[0.8125rem]">中の {counts.total} 件は「その他」へ移す</span>
          </button>
          <button
            type="button"
            onClick={() => void run('purge')}
            className={`${CHOICE_BUTTON} bg-red-600 text-white hover:bg-red-700`}
          >
            <span className="text-[0.9375rem] font-semibold">中身ごと削除</span>
            <span className="text-[0.8125rem]">
              {counts.total} 件すべてを削除（アーカイブとメモも含む）
            </span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[2.875rem] w-full rounded-lg border border-slate-400 bg-white text-[0.9375rem] font-semibold text-slate-900 hover:bg-slate-100 dark:border-slate-500 dark:bg-transparent dark:text-slate-100 dark:hover:bg-slate-800"
          >
            キャンセル
          </button>
        </div>
      </div>
    </Modal>
  );
}
