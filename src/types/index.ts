export type TaskType = 'simple' | 'quantitative';
export type TaskStatus = 'active' | 'completed' | 'deleted';

/**
 * 行の種別。null はタスク（既存行はすべて null）。
 * タスク・メモ・プロジェクトの印は同じ tasks ストア／テーブルに同居し、この値だけで区別する。
 */
export type RowKind = 'memo' | 'project';

/** メモの種類。アイコン・入力キーボード・マスクの有無を決めるためだけに使う。 */
export type MemoType = 'phone' | 'email' | 'password' | 'other';

export type RecurrenceType = 'daily' | 'weekly' | 'monthly';

export interface RecurrenceRule {
  type: RecurrenceType;
}

/**
 * タスク内のチェックリスト 1 件。
 *
 * 独立した行ではなく、親タスク行の `subtasks` 列に JSON 配列として同居する
 * （`recurrence_rule` と同じ「ローカルはオブジェクト / D1 は JSON 文字列」方式）。
 * 並び順は配列の順序そのもの。`sort_order` のような列は持たない。
 *
 * 色は持たない（親の色を継承する）。リマインダー・期限・繰り返しも持たない
 * （子は通知の単位ではない）。
 */
export interface Subtask {
  id: string;
  title: string;
  done: boolean;
}

/**
 * タスクを完了した記録（レポート集計用、ローカル保存）。
 *
 * 繰り返し・非繰り返しを問わず、完了のたびに 1 行追記する。タスク行の `updated_at` で
 * 代用しないのは、繰り返しは復活で `completed` が消え、非繰り返しは完了後の編集で
 * 日付が動くため。「いつ終わらせたか」はこのストアだけが持つ。
 */
export interface CompletionLog {
  id: string;
  task_id: string;
  completed_at: number;
  /**
   * 完了時点のプロジェクト名のスナップショット。`undefined` はこの列より前に記録された行
   * （＝繰り返しタスクの完了だけを記録していた時代）で、内訳では未分類（「その他」）に寄せる。
   *
   * 集計時に `task_id` から現在の `tasks` を引かない理由: プロジェクトは `project_name` の
   * 文字列一致による派生表示（project_knowledge/architecture/invariants.md I-6）なので、リネームすると過去の内訳が丸ごと
   * 書き換わってしまう。タスクを削除しても内訳から消えないのも同じ理由（完了した事実は動かない）。
   */
  project_name?: string | null;
}

export interface Task {
  id: string;
  sync_code: string;
  title: string;
  type: TaskType;
  status: TaskStatus;
  current_value: number | null;
  target_value: number | null;
  due_date: string | null;
  reminder_offset: number | null;
  reminder_time: string | null;
  recurrence_rule: RecurrenceRule | null;
  project_name: string | null;
  sort_order: number | null;
  created_at: number;
  updated_at: number;
  // タスク生成/更新時の端末タイムゾーンオフセット（UTC からの分。JST=+540）。
  // サーバーが繰り返しの reminder_time を次周期へ進める際にローカル境界を再現するために使う。
  tz_offset: number | null;
  // チェックボックスのアクセント色。null は未指定（種類×期限で自動配色）。
  // 値は taskColors.ts のパレット key（例 'blue-500'）。未知の値は自動配色にフォールバック。
  color: string | null;
  // 行の種別。null はタスク。'memo' のときだけ下の memo_* が意味を持つ。
  // メモは完了の概念を持たないため status は常に 'active'（削除時のみ 'deleted'）で、
  // reminder_* / recurrence_rule / due_date はすべて null になる。
  // 'project' はプロジェクトの印（src/lib/projectMarks.ts）。一覧のカードにはせず、件数にも数えない。
  kind: RowKind | null;
  // メモの種類。kind === 'memo' 以外では null。
  memo_type: MemoType | null;
  // メモの値（コピー対象）。kind === 'memo' 以外では null。
  memo_value: string | null;
  // タスク内のチェックリスト。null = サブタスクなし（既存行はすべてこちら）。
  // 空配列は保存しない（normalizeSubtasks が null へ畳む）ので、「0/0」の状態は存在しない。
  // 持てるのは kind === null かつ type === 'simple' の行だけ。定量タスクは既に
  // 「目標値に対する進捗」を持っており、二重の進捗表示になるため対象外。
  // **読むときは必ず src/lib/subtasks.ts の normalizeSubtasks() を通すこと。**
  // pull は正規化せず db.tasks.put(serverTask) でそのまま入れる（sync.ts）ため、
  // 別バージョンのクライアントが書いた想定外の形がそのまま UI まで届きうる。
  subtasks: Subtask[] | null;
  // 最後に完了にした時刻（ms、端末の時計）。未完了に戻すときは null。
  // この列より前に保存された行は undefined になり得るので、読むときは
  // `completed_at ?? updated_at` で補う。
  completed_at?: number | null;
  // アーカイブした時刻。null / undefined = していない。
  // status が 'active' の行に値が残っていても意味を持たない。
  archived_at?: number | null;
  // **端末だけの項目。サーバーへは送らない**（送信の直前に sync.ts が取り除く）。
  // サーバーから受け取ったときの updated_at。今の updated_at と等しければ「受け取ったまま、
  // 端末で変更していない行」で、照合で消してよい・送り直さなくてよいと判断できる
  // （src/lib/reconcile.ts）。書いてよいのは受信の取り込みだけ。
  synced_updated_at?: number;
}

/**
 * メモであることが確定している行。読み取り側の可読性のための絞り込み型で、
 * 実体は Task と同じ 1 行（同じストア・同じテーブル）。
 */
export interface Memo extends Task {
  kind: 'memo';
  memo_type: MemoType;
  memo_value: string;
}

/**
 * 行がタスクか。既存行は kind が undefined になり得るため == で見る。
 * 「メモでない」で代用しないこと（プロジェクトの印や、この版が知らない種別まで数えてしまう）。
 */
export function isTask(row: Task): boolean {
  return row.kind == null;
}

/** 「この名前のプロジェクトがある」ことだけを表す行か。 */
export function isProjectMark(row: Task): boolean {
  return row.kind === 'project';
}

/** 行がメモか。既存行は kind が undefined になり得るため、厳密一致で判定する。 */
export function isMemo(row: Task): row is Memo {
  return row.kind === 'memo';
}

export interface User {
  sync_code: string;
  push_subscription: string | null;
  updated_at: number;
}

export type SortOrder = 'created_desc' | 'created_asc' | 'count_asc' | 'count_desc' | 'name_asc';

// アプリ全体の文字サイズ。'md' が既定（ルート 16px）。
export type FontSize = 'sm' | 'md' | 'lg' | 'xl';
