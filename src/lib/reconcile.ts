// 照合（全量を受け取り、サーバーに無い行をローカルから消す処理）で、消す行を選ぶ部分。
//
// `npm test` から直接読むため import を持たない。**ここの条件を緩めると、利用者のデータが消える。**
// 消してよいのは「サーバーから受け取ったまま、端末で変更していない行」（確認済みの版）だけ。
// push の成否・件数や push カーソルで代用しないこと: サーバーに拒否された行や、時計がずれた端末で
// 作った行を「送信済み」と見誤って消す（project_knowledge/requirements/completed-tasks.md 4.2）。

/** 判定に使う列だけを持つ形。`Task` はそのまま渡せる。 */
export interface ReconcileRow {
  id: string;
  updated_at: number;
  synced_updated_at?: number;
}

/**
 * 確認済みの版か。端末での変更は `updated_at` を進めるので、受信後に一度でも編集した行と、
 * まだサーバーから受け取ったことの無い行は、どちらも false になる。
 */
export function isConfirmed(row: ReconcileRow): boolean {
  return row.synced_updated_at !== undefined && row.synced_updated_at === row.updated_at;
}

/** 確認済みの版の `id → updated_at`。**全量受信の要求を出す前に**控える。 */
export function confirmedVersions(rows: readonly ReconcileRow[]): Map<string, number> {
  return new Map(rows.filter(isConfirmed).map((row) => [row.id, row.updated_at]));
}

/** 控えにあって、全量の応答に無い id（消す候補）。 */
export function missingFromServer(
  confirmed: ReadonlyMap<string, number>,
  serverIds: Iterable<string>,
): string[] {
  const onServer = new Set(serverIds);
  return [...confirmed.keys()].filter((id) => !onServer.has(id));
}

/**
 * 候補のうち、実際に消す id。`current` は取り込みと同じトランザクションで読み直した今の行。
 * 要求を出してから編集・受信された行（控えた版と違う行）は残す。
 */
export function idsToPurge(
  confirmed: ReadonlyMap<string, number>,
  current: ReadonlyArray<ReconcileRow | undefined>,
): string[] {
  const ids: string[] = [];
  for (const row of current) {
    if (row && isConfirmed(row) && confirmed.get(row.id) === row.updated_at) ids.push(row.id);
  }
  return ids;
}
