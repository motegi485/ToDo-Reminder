import type { SortOrder, FontSize } from '@/types';

export const CONSTANTS = {
  SYNC_CODE_LENGTH: 12,
  SYNC_CODE_CHARS: 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789',
  TITLE_MAX_LENGTH: 200,
  PROJECT_NAME_MAX_LENGTH: 30,
  // メモの値。**workers/lib/constants.ts の LIMITS.MEMO_VALUE_MAX_LENGTH と同値に保つこと**
  // （片方だけ変えると「一部のメモだけ同期されない」状態になる）。
  MEMO_VALUE_MAX_LENGTH: 500,
  // 1 タスクが持てるサブタスクの最大数。展開したカードが画面を埋め尽くさない範囲。
  SUBTASK_MAX_COUNT: 20,
  // サブタスクのタイトル。親の TITLE_MAX_LENGTH（200）より短い: 子は「手順」であって
  // タスク名ではなく、カード内の 1 行に収める前提のため。
  SUBTASK_TITLE_MAX_LENGTH: 100,
  // subtasks を JSON 文字列化した後の長さ（JavaScript の UTF-16 コード単位）。
  // **workers/lib/constants.ts の LIMITS.SUBTASKS_MAX_BYTES と同値に保つこと。**
  //
  // 20 件 × 100 文字の素の JSON は約 3,400 コード単位だが、タイトルが全て `"` の
  // 最悪ケースでは JSON エスケープで約 5,380 まで膨らむ。4096 にすると
  // 「クライアントの上限（20×100）を満たす入力がサーバーで invalid として
  // 黙って落ちる」状態が作れてしまうため、そこに届かない値を選ぶ。
  SUBTASKS_MAX_BYTES: 6144,
  REMINDER_MIN_OFFSET_MIN: 5,
  REMINDER_MIN_LEAD_TIME_MIN: 5,
  // 完了したタスクを残す日数と、削除を始める日時（これより前は何も消さない）。
  // **workers/lib/constants.ts の LIMITS の同名の値と同値に保つこと。**
  // 開始日は 2027-01-24 0:00 JST（本番への反映日 2026-12-25 の 30 日後。反映より前からある
  // 完了タスクの猶予）。変えるときは 2 か所とも同じ値にする。
  COMPLETED_RETENTION_DAYS: 30,
  COMPLETED_PURGE_START_MS: Date.UTC(2027, 0, 23, 15),
  SYNC_INTERVAL_MS: 5 * 60 * 1000,
  LOCAL_NOTIFY_INTERVAL_MS: 30 * 1000,
  PROJECT_RESERVED_KEY: '__UNCATEGORIZED__',
  BREAKPOINT_LG_PX: 1024,
  // フィードバック用 Google フォームの URL（未設定の間はボタンを無効化）。
  // クエリは付けない: `?usp=publish-editor` はフォームの編集画面から「公開」した
  // ときに付く内部パラメータで、共有用の正規 URL ではない。
  // 例: 'https://docs.google.com/forms/d/e/xxxxxxxxxxxxxxxxxxxxxxxxxxxx/viewform'
  FEEDBACK_FORM_URL: '',
} as const;

export const REMINDER_PRESETS = [
  { label: '30分前', value: 30 },
  { label: '1時間前', value: 60 },
  { label: '1日前', value: 1440 },
] as const;

export const SORT_OPTIONS: ReadonlyArray<{ value: SortOrder; label: string }> = [
  { value: 'created_desc', label: '新しい順' },
  { value: 'created_asc', label: '古い順' },
  { value: 'count_asc', label: '少ない順' },
  { value: 'count_desc', label: '多い順' },
  { value: 'name_asc', label: '五十音順' },
] as const;

export const FONT_SIZE_OPTIONS: ReadonlyArray<{ value: FontSize; label: string }> = [
  { value: 'sm', label: '小' },
  { value: 'md', label: '中' },
  { value: 'lg', label: '大' },
  { value: 'xl', label: '特大' },
] as const;
