import { LIMITS } from '../lib/constants';
import type { Env } from '../lib/cors';

const DAY_MS = 86_400_000;
/** 削除済みの印（`status = 'deleted'`）を残す日数。 */
const TOMBSTONE_RETENTION_DAYS = 365;

/**
 * 1 文を実行し、消した件数をログに出す。失敗してもログに出すだけで、残りの文を止めない
 * （どの文も翌日の実行でやり直せる）。**ログは件数だけ。題名や同期コードは出さない。**
 */
async function purge(label: string, stmt: D1PreparedStatement): Promise<void> {
  try {
    const result = await stmt.run();
    console.log(`[cleanup] purged ${label}: ${result.meta.changes}`);
  } catch (err) {
    console.error(`[cleanup] failed to purge ${label}:`, err);
  }
}

export async function handleCleanupCron(env: Env, nowMs: number = Date.now()): Promise<void> {
  // 期限切れの完了タスクを行ごと消す。端末は、次に開いたときの照合で手元からも消す
  // （src/lib/sync.ts）。開始日より前は何もしない（導入前からある完了タスクの猶予）。
  //
  // 期限の式は src/lib/completedRetention.ts と同じにすること。条件はどれも外せない:
  //  - recurrence_rule: 繰り返しの completed は「その周期だけ完了」の意味で、アプリを開かない
  //    端末ではサーバー行が completed のまま残り続ける（復活はクライアント専任）。
  //    消すと以後の周期のリマインダーが止まる
  //  - archived_at: アーカイブは自動では消さない
  //  - kind: 旧版の端末ではメモを完了にできる。タスク以外の行は消さない
  if (nowMs >= LIMITS.COMPLETED_PURGE_START_MS) {
    await purge(
      'completed tasks',
      env.DB.prepare(
        `DELETE FROM tasks
         WHERE status = 'completed'
           AND recurrence_rule IS NULL
           AND archived_at IS NULL
           AND kind IS NULL
           AND MAX(COALESCE(completed_at, updated_at), updated_at) < ?`,
      ).bind(nowMs - LIMITS.COMPLETED_RETENTION_DAYS * DAY_MS),
    );
  }

  // 削除済みの印。明示的なユーザー操作なので、繰り返しやアーカイブでも消してよい。
  // **完了行をこの文に含めない**（猶予中の行やアーカイブした行まで消える）。
  await purge(
    'deleted tasks',
    env.DB.prepare(`DELETE FROM tasks WHERE status = 'deleted' AND updated_at < ?`).bind(
      nowMs - TOMBSTONE_RETENTION_DAYS * DAY_MS,
    ),
  );

  // 冪等ガードの記録は 30 日も経てば再送される窓に入ることはないので間引く。
  await purge(
    'sent reminders',
    env.DB.prepare(
      `DELETE FROM sent_reminders
       WHERE sent_at < (strftime('%s', 'now') - 2592000) * 1000`,
    ),
  );

  // タスクも Push 購読も持たないまま 30 日経った users 行を削除する。
  // 同期 push は必要になれば users 行を再作成するので、消しても安全。
  // （かつて pull が探査リクエストのたびに行を作っていた名残の掃除も兼ねる。）
  await purge(
    'unused users',
    env.DB.prepare(
      `DELETE FROM users
       WHERE updated_at < (strftime('%s', 'now') - 2592000) * 1000
         AND NOT EXISTS (SELECT 1 FROM tasks t WHERE t.sync_code = users.sync_code)
         AND NOT EXISTS (SELECT 1 FROM push_subscriptions p WHERE p.sync_code = users.sync_code)`,
    ),
  );
}
