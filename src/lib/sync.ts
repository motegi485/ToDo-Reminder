import { db } from '@/lib/db';
import { storage } from '@/lib/storage';
import { api, ApiError } from '@/lib/api';
import { subscribePush } from '@/lib/notifyClient';
import { showToast } from '@/components/ui/Toast';
import { addMissingMarks } from '@/lib/projectMarks';
import {
  changedDuringSwitch,
  confirmedVersions,
  idsToPurge,
  isConfirmed,
  isUnchangedSince,
  missingFromServer,
  notStored,
} from '@/lib/reconcile';
import { isProjectMark, type Task } from '@/types';

// 1 リクエストに載せるタスク数。サーバー側も同じ粒度でクエリを分割するが、
// リクエスト本文の肥大化（初回同期・切替時の全量 push）を避けるため
// クライアント側でも分割して送る。
//
// 40 にしている理由（50 ではなく）: D1 Free の上限は「50 クエリ / Worker 呼び出し」で、
// push 1 回の発行文数は概ね `1 + ceil(N/40) + N`。N=50 だと 53 文で上限を超えうる。
// **`workers/lib/chunk.ts` の CHUNK_SIZE と揃えること。**
const PUSH_CHUNK_SIZE = 40;
// 総試行回数（= 初回 1 回 + リトライ 2 回）。
const PUSH_RETRY_ATTEMPTS = 3;
const PUSH_RETRY_BASE_DELAY_MS = 500;

/**
 * 4xx はクライアント側の要求そのものが通らない状態（コード未許可・形式不正・
 * 件数超過）なので、何度投げても結果は変わらない。429 だけは「今は混んでいる」の
 * 意味なので再試行する。
 */
function isPermanentApiError(err: unknown): boolean {
  return err instanceof ApiError && err.status >= 400 && err.status < 500 && err.status !== 429;
}

/** 一時的なネットワーク不調による失敗を、指数バックオフで吸収する。 */
async function withRetry<T>(fn: () => Promise<T>, attempts = PUSH_RETRY_ATTEMPTS): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      // 恒久エラーを 3 回投げても無駄にリクエストが 3 倍になるだけ。
      if (isPermanentApiError(err)) throw err;
      if (i < attempts - 1) {
        await new Promise((resolve) => setTimeout(resolve, PUSH_RETRY_BASE_DELAY_MS * 2 ** i));
      }
    }
  }
  throw lastErr;
}

/**
 * 受信した行に「この版をサーバーから受け取った」印を付ける。`updated_at` は必ず進めて編集する
 * 約束なので、端末で一度でも変更すると 2 つの値は食い違う（src/lib/reconcile.ts の isConfirmed）。
 */
function asConfirmed(serverTask: Task): Task {
  return { ...serverTask, synced_updated_at: serverTask.updated_at };
}

/** 端末だけの項目を取り除く。サーバーへ送る行は必ずここを通す。 */
function toPayload(task: Task): Task {
  const { synced_updated_at: _localOnly, ...payload } = task;
  return payload;
}

/** push の結果集計。HTTP が 200 でも「1 件も書けていない」ことがあるため全項目を返す。 */
interface PushOutcome {
  /** サーバーが実際に書き込んだ件数。 */
  accepted: number;
  /** サーバー側のほうが新しく、上書きしなかった件数。 */
  conflicts: number;
  /** 他の同期コードが所有していて書き込めなかった件数。 */
  skipped: number;
  /** サーバーのバリデーションを通らなかった件数。 */
  invalid: number;
}

const emptyOutcome = (): PushOutcome => ({ accepted: 0, conflicts: 0, skipped: 0, invalid: 0 });

/**
 * タスクをチャンクに分けて順に push する。途中で失敗したら throw し、呼び出し側は
 * カーソル（lastPushedAt）を進めない → 次回の同期で全量が再送される。
 * upsert は冪等（同じ updated_at でも受理される）ため再送しても整合性は崩れない。
 * updated_at 昇順で送ることで、途中失敗時も「古い変更ほど先にサーバーへ届いている」
 * 状態が保たれる。各チャンクはリトライ付きで送るため、同期コード切替時に一部の
 * チャンクだけ一時的なネットワーク不調で失敗し、テナント分離チェックにより
 * 以後の通常同期で該当タスクが恒久的に skip される事態を減らす。
 *
 * **throw されないこと（HTTP 200）は「サーバーが書き込んだ」ことを意味しない。**
 * conflicts / skipped / invalid はいずれも 200 で返る「論理的な拒否」なので、
 * ローカルを消すような後戻りできない処理へ進む前には、サーバーにあることを必ず確かめること。
 *
 * @param outcome 途中で例外になっても、そこまでの集計を呼び出し側が見られるように渡せる。
 */
async function pushInChunks(
  syncCode: string,
  tasks: Task[],
  previousSyncCode?: string,
  outcome: PushOutcome = emptyOutcome(),
): Promise<PushOutcome> {
  const sorted = [...tasks].sort((a, b) => a.updated_at - b.updated_at);
  for (let i = 0; i < sorted.length; i += PUSH_CHUNK_SIZE) {
    const chunk = sorted.slice(i, i + PUSH_CHUNK_SIZE).map(toPayload);
    const res = await withRetry(() => api.syncPush(syncCode, chunk, previousSyncCode));
    outcome.accepted += res.accepted ?? 0;
    outcome.conflicts += res.conflicts?.length ?? 0;
    outcome.skipped += res.skipped;
    outcome.invalid += res.invalid ?? 0;
  }
  // サーバー側バリデーションで落ちた行はカーソルが進むと再送されない＝黙って
  // 失われる。件数が出たら気づけるようにする（通常は 0）。
  if (outcome.invalid > 0) {
    console.warn(`[sync] ${outcome.invalid} task(s) rejected by server validation`);
    showToast(`${outcome.invalid}件のタスクをサーバーが受け付けませんでした`, 'warn');
  }
  return outcome;
}

/**
 * 応答を取り込む直前に、同期コードが要求時から変わっていないかを確かめる。
 *
 * 別タブで同期コードを切り替えた場合、このタブの排他（runExclusive）は効かない
 * （localStorage と IndexedDB はタブ間で共有、ロックはタブごと）。旧コードの pull 応答が
 * 切替の `db.tasks.clear()` の後に着地すると、旧コードの行が新コードの端末へ混ざり、
 * カーソルも旧コードの値で上書きされる（2026-11-02 に再現）。その応答は捨てる。
 */
function isStillCurrentCode(syncCode: string): boolean {
  return storage.getSyncCode() === syncCode;
}

/**
 * @param full true なら pull カーソルを無視して全量を取り直す（push が conflicts を返したとき）。
 * @param reconcile true なら全量を取り直し、サーバーに無い行をローカルから消す（照合）。
 *   サーバーの掃除は期限切れの行を記録なしで物理削除するので、差分では消えたことが届かない。
 *   全量の要求が失敗したら、その回は差分を受け取り、照合はしない。
 * @returns 照合まで終えたら 'reconciled'、取り込みだけなら 'merged'、同期コードが変わっていて
 *   応答を捨てたら 'discarded'。
 */
async function pull(
  syncCode: string,
  { full = false, reconcile = false }: { full?: boolean; reconcile?: boolean } = {},
): Promise<'reconciled' | 'merged' | 'discarded'> {
  // **必ず要求を出す前に控える。** 後に取ると、要求の後に別タブが作って送り、受信まで終えた行を
  // 「応答に無い = サーバーに無い」と誤って消す。
  let confirmed = reconcile
    ? confirmedVersions(await db.tasks.where('sync_code').equals(syncCode).toArray())
    : null;
  let response: Awaited<ReturnType<typeof api.syncPull>>;
  try {
    response = await api.syncPull(syncCode, full || reconcile ? 0 : storage.getLastSyncedAt());
  } catch (err) {
    // 全量だけが失敗し続ける端末（遅い回線など）でも、他端末の変更は受け取れるようにする。
    // **差分の応答で照合してはいけない**（変わっていない行が、すべて「サーバーに無い」に見える）。
    // 照合の要求は呼び出し側が残すので、消えた行の片づけと conflicts の取り直しは次の回の全量が行う。
    if (!confirmed || (err instanceof ApiError && err.status === 403)) throw err;
    console.warn('[sync] full pull failed, falling back to an incremental pull:', err);
    confirmed = null;
    response = await api.syncPull(syncCode, storage.getLastSyncedAt());
  }
  const { tasks: serverTasks, cursor } = response;
  const snapshot = confirmed;

  let applied = false;
  let marksAdded = false;
  // 取り込みと削除は 1 つのトランザクション。途中で失敗したら両方とも巻き戻り、カーソルも進めない。
  // 注意: このトランザクション内に非 Dexie の await を足さないこと（途中オートコミットで破損する）。
  await db.transaction('rw', db.tasks, async () => {
    if (!isStillCurrentCode(syncCode)) return;
    const locals = await db.tasks.bulkGet(serverTasks.map((t) => t.id));
    // 同値（updated_at が 1ms も違わない別編集）はサーバーを勝ちにする。
    // サーバーの LWW は同値を受理して上書きするので、ここで `>=` にしてローカルを
    // 残すと、2 端末が同じミリ秒に別の値を書いたとき互いに自分の値を持ち続け、
    // 以後どちらかがそのタスクを編集するまで永久に収束しない（full pull でも直らない）。
    //
    // 同値の行も含め、置き換えた行はサーバーの内容そのものなので「確認済みの版」になる。
    // ローカルのほうが新しくて残した行には印を付けない（未送信のまま守られる）。
    //
    // 例外は照合のとき、控えた版のまま変わっていない確認済みの行。サーバーの版のほうが古いのは、
    // 掃除で消えた後に別の端末の古い編集から作り直されたときなので、サーバーを採る。残すと、
    // 確認済みの行は送り返されないため、この端末だけが食い違ったままになる。
    const incoming = serverTasks.filter((serverTask, i) => {
      const local = locals[i];
      if (!local || local.updated_at <= serverTask.updated_at) return true;
      return snapshot !== null && isUnchangedSince(snapshot, local);
    });
    await db.tasks.bulkPut(incoming.map(asConfirmed));

    if (snapshot) {
      const candidates = missingFromServer(snapshot, serverTasks.map((t) => t.id));
      const purge = idsToPurge(snapshot, await db.tasks.bulkGet(candidates));
      // 完了ログ（completions）は消さない。レポートはタスクの行が消えても残す。
      await db.tasks.bulkDelete(purge);
      // 足りないプロジェクトの印をまとめて作る。**同期できる端末では、全量を受け取った直後の
      // ここ以外でまとめて作らないこと。** 古いデータのまま作ると、他の端末で削除したプロジェクトを
      // 全端末に復活させる。
      //
      // 同じ理由で、サーバーにある行（確認済みの版）と印だけから決める。サーバーに無いまま端末に
      // 残った行（送られない行など）まで数えると、開くたびに、削除したプロジェクトを作り直す。
      // まだ送っていない行は、保存時（ensureProjectMark）か、送った後の照合で印が付く。
      const rows = await db.tasks.where('sync_code').equals(syncCode).toArray();
      marksAdded = await addMissingMarks(
        rows.filter((t) => isProjectMark(t) || isConfirmed(t)),
        syncCode,
      );
    }
    applied = true;
  });

  if (!applied) {
    console.warn('[sync] discarded a pull response for a sync code that is no longer current');
    return 'discarded';
  }
  // lastSyncedAt はサーバー採番の server_seq ウォーターマーク（pull 専用カーソル）。
  // 全量 pull でも返る cursor は「実在する最大 seq」なので、そのまま保存してよい。
  storage.setLastSyncedAt(cursor);
  // 作った印は、続けてもう 1 回同期して送る。
  if (marksAdded) syncRerunRequested = true;
  return snapshot ? 'reconciled' : 'merged';
}

/**
 * 送れなかった（別コード所有の）件数と、サーバーのほうが新しくて書けなかった件数を返す。
 */
async function push(
  syncCode: string,
  since: number,
): Promise<{ skipped: number; conflicts: number }> {
  const allTasks = await db.tasks.where('sync_code').equals(syncCode).toArray();
  // 受け取ったまま変更していない行は送り返さない。時計が進んだ端末から受け取った行や、
  // 復活処理がカーソルを戻した範囲の行は `updated_at > since` に掛かるので、これが無いと、
  // サーバーの掃除が消した行を、何も編集していない端末が古い内容で作り直してしまう。
  // 復活（ensurePushedFrom）で書いた行は updated_at が進んでいるので、ここでは止まらない。
  // 同期コードの切替は全行を送る必要があり、この関数を通らない（pushInChunks を直接呼ぶ）。
  const changed = allTasks.filter((t) => t.updated_at > since && !isConfirmed(t));
  if (changed.length === 0) return { skipped: 0, conflicts: 0 };

  const { skipped, conflicts } = await pushInChunks(syncCode, changed);
  // 通常同期での skipped はテナント分離チェックに引っかかった異常系
  // （典型的には switchSyncCode の移行が一部だけ完了した後の恒久的な取りこぼし）。
  // サイレントに失われ続けると気づけないため可視化する。
  if (skipped > 0) {
    showToast('一部のタスクが同期できませんでした。他端末との同期をやり直してください', 'warn');
  }
  return { skipped, conflicts };
}

/**
 * push カーソル（lastPushedAt）より古い updated_at で書いた行を、次回の push に含めるための下限。
 * 実行中の push が最後にカーソルを pushNow − 1 へ進めても、この値より先へは進めない。
 */
let pushFloor: number | null = null;

/**
 * `updatedAt` で書いた行を次回の push で必ず送る（push カーソルをその直前まで戻す）。
 *
 * 繰り返しタスクの復活は、他端末の今周期の編集に負けるよう updated_at を「周期の開始」に
 * 寄せて書く（recurrence.ts の reviveUpdatedAt）。その値は、起動直後の同期で進んだ
 * push カーソルより古いことが多く、そのままでは `updated_at > since` の抽出に載らず
 * サーバーへ届かない。カーソルはクライアント時計のまま戻すだけなので [I-2] の分離は保たれ、
 * 余分に再送される行は upsert の冪等性で害が無い。
 */
export function ensurePushedFrom(updatedAt: number): void {
  const floor = updatedAt - 1;
  pushFloor = pushFloor === null ? floor : Math.min(pushFloor, floor);
  if (storage.getLastPushedAt() > floor) storage.setLastPushedAt(floor);
}

// 「同期コードが未登録（403）」の案内は繰り返しても直しようがないため 1 回だけ出す。
// コードを切り替えたら再び出せるようにリセットする。
let notAllowedNotified = false;

/* ------------------------------------------------------------------ *
 * 同期ステータス（購読可能）
 *
 * トーストは 3 秒で消え、403 に至っては 1 セッションに 1 回しか出ない。
 * 起動直後のその 1 回を見逃すと「同期されている」と信じたまま何日でも使えてしまう。
 * 画面に常設できる状態をここに持ち、設定画面が購読する。
 * ------------------------------------------------------------------ */

export type SyncState = 'idle' | 'syncing' | 'ok' | 'error';

export type SyncErrorKind =
  /** 同期コードがサーバーの許可リストに無い（403）。ユーザー操作でしか直らない。 */
  | 'not_allowed'
  /** 送信だけ失敗（受信は成功）。 */
  | 'push_failed'
  /** 受信だけ失敗（送信は成功）。 */
  | 'pull_failed'
  /** 送受信とも失敗。 */
  | 'both_failed'
  /** オフラインなので実行していない。 */
  | 'offline'
  /** VITE_API_URL 未設定。このビルドは同期機能を持たない。 */
  | 'not_configured'
  /** 同期コードが未生成（通常は起動時に作られる）。 */
  | 'no_code';

export interface SyncStatus {
  state: SyncState;
  /** 最後に push と pull の両方が成功した時刻(ms)。未達なら null。 */
  lastOkAt: number | null;
  errorKind: SyncErrorKind | null;
  /**
   * 直近の push で「別の同期コードが所有していて書けなかった」件数。
   * 恒久的に取りこぼし続ける異常系なので、0 になるまで表示に残す。
   */
  skipped: number;
}

let status: SyncStatus = {
  state: 'idle',
  lastOkAt: storage.getLastSyncOkAt(),
  errorKind: null,
  skipped: 0,
};

const listeners = new Set<() => void>();

/** `useSyncExternalStore` の getSnapshot 用。参照は変化したときだけ入れ替える。 */
export function getSyncStatus(): SyncStatus {
  return status;
}

export function subscribeSyncStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function setStatus(patch: Partial<SyncStatus>): void {
  status = { ...status, ...patch };
  for (const listener of listeners) listener();
}

type StepResult = { ok: true } | { ok: false; error: unknown };

/** 例外を投げずに結果として返す。push の失敗で pull を巻き添えにしないために使う。 */
async function step(fn: () => Promise<void>): Promise<StepResult> {
  try {
    await fn();
    return { ok: true };
  } catch (error) {
    return { ok: false, error };
  }
}

/** そのコードが許可リストに無い（403）ことを示すエラーか。 */
function isNotAllowed(result: StepResult): boolean {
  return !result.ok && result.error instanceof ApiError && result.error.status === 403;
}

/* ------------------------------------------------------------------ *
 * 排他制御
 *
 * 同期（runSync）と同期コード切替（switchSyncCode）は同じタブの中で重ねて走らせない。
 * 以前は再入ガードが無く、通常の同期の pull 応答が切替の `db.tasks.clear()` の後に着地すると、
 * 旧コードの行が新コードの端末へ混ざり、**この端末自身のタスクまで旧コード名義に戻って
 * 以後 push されなくなる**状態が作れた（2026-11-02 に 2 端末ハーネスで再現。project_knowledge/modules/sync.md）。
 * ------------------------------------------------------------------ */

let exclusiveTail: Promise<unknown> = Promise.resolve();

/** 前の排他処理が終わってから fn を実行する（成功・失敗を問わず次へ進む）。 */
function runExclusive<T>(fn: () => Promise<T>): Promise<T> {
  const result = exclusiveTail.then(fn, fn);
  exclusiveTail = result.catch(() => {});
  return result;
}

let syncInFlight: Promise<void> | null = null;
let syncRerunRequested = false;

/**
 * 照合の要求。受信に成功するまで残すので、オフラインや通信の失敗で照合できなかった回の分は、
 * 次の同期（`online`・5 分ごと・編集後）が引き継ぐ。
 */
let reconcileRequested = false;

/**
 * 同期を 1 回行う。実行中・待機中に呼ばれた分は 1 回にまとめ、いま走っている回が
 * 終わった直後にもう 1 回だけ走らせる（その間の編集を取りこぼさないため）。
 * 返す Promise は、まとめた分も含めて同期が一段落したときに解決する。
 *
 * @param reconcile true なら受信を全量で行い、サーバーに無い行をローカルから消す。
 *   アプリを開いたとき（起動・前面復帰）と「今すぐ同期」が使う。
 */
export function runSync({ reconcile = false }: { reconcile?: boolean } = {}): Promise<void> {
  if (reconcile) reconcileRequested = true;
  if (syncInFlight) {
    syncRerunRequested = true;
    return syncInFlight;
  }
  syncInFlight = runExclusive(async () => {
    do {
      syncRerunRequested = false;
      await runSyncOnce();
    } while (syncRerunRequested);
  }).finally(() => {
    syncInFlight = null;
  });
  return syncInFlight;
}

/**
 * 同期できない端末（API 未設定・同期コードなし・未登録の 403）で、端末のデータだけから
 * 足りないプロジェクトの印を作る。
 *
 * **一度でも同期に成功した端末では作らない。** 登録済みのコードが後から許可リストを外れて 403 に
 * なった端末は、古いデータを持っている。そこで作ると、許可が戻ったときに、その間に他の端末で
 * 削除したプロジェクトを全端末に復活させる（許可が戻れば、照合が最新のデータで作る）。
 */
async function addMarksWithoutServer(): Promise<void> {
  if (storage.getLastSyncOkAt() !== null) return;
  try {
    await db.transaction('rw', db.tasks, async () => {
      await addMissingMarks(await db.tasks.toArray(), storage.getSyncCode() ?? '');
    });
  } catch (err) {
    console.warn('[sync] failed to add project marks:', err);
  }
}

/** 同期機能を持たないビルド（API 未設定）の起動時に呼ぶ。 */
export function markProjectsWithoutSync(): Promise<void> {
  return runExclusive(addMarksWithoutServer);
}

/** @returns 送信と、照合つきの受信（全量）の両方を終えたら true。差分で受け取った回は false。 */
async function runSyncOnce(): Promise<boolean> {
  if (!navigator.onLine) {
    setStatus({ state: 'error', errorKind: 'offline' });
    return false;
  }
  if (!import.meta.env.VITE_API_URL) {
    setStatus({ state: 'error', errorKind: 'not_configured' });
    return false;
  }
  const syncCode = storage.getSyncCode();
  if (!syncCode) {
    setStatus({ state: 'error', errorKind: 'no_code' });
    if (reconcileRequested) await addMarksWithoutServer();
    return false;
  }
  setStatus({ state: 'syncing' });

  // push カーソル(lastPushedAt)はクライアント時計、pull カーソル(lastSyncedAt)は
  // サーバー採番の server_seq。両者は別物として管理する（時計混在を避ける）。
  // push を pull より先に実行し、pull で取り込んだ行をそのまま push し返す無駄を避ける。
  //
  // **push と pull は独立に実行する。** 以前は同じ try に入れていたため、push が
  // 恒久的に失敗する状態（サーバー側バリデーションに引っかかるローカル行が残った、
  // など）に陥ると pull まで到達せず、その端末が他端末の変更を一切受け取れない
  // 片方向の同期停止に陥っていた。しかもユーザーには 5 分ごとのトーストしか見えず、
  // 原因も回避策も分からない状態だった。
  let pushSkipped = 0;
  let pushConflicts = 0;
  const pushResult = await step(async () => {
    // この回より前に要求された下限は、既に storage のカーソルへ反映済み（ensurePushedFrom）。
    // ここから先に来た要求だけを、最後のカーソル保存で尊重する。
    pushFloor = null;
    const pushSince = storage.getLastPushedAt();
    const pushNow = Date.now();
    ({ skipped: pushSkipped, conflicts: pushConflicts } = await push(syncCode, pushSince));
    // 全チャンク成功したときだけカーソルを進める（途中失敗時は次回に全量再送）。
    //
    // 1ms 引くのは、push 対象のスナップショット（toArray）を取った後・ここに来る前に
    // 起きた `updated_at === pushNow` の編集を次回も拾うため。次回の抽出条件は
    // `updated_at > since` なので、pushNow をそのまま入れるとその編集は二度と送られない。
    // 1ms 戻しても、境界の行がもう一度送られるだけ（upsert は冪等）。
    // 端末の時計が巻き戻った場合もカーソルが先へ行き過ぎないので同時に緩和される。
    // push 中に ensurePushedFrom が呼ばれていたら、その下限より先へは進めない。
    storage.setLastPushedAt(pushFloor === null ? pushNow - 1 : Math.min(pushNow - 1, pushFloor));
  });

  // 403 は「このコードは許可リストに無い」なので pull も同じ結果になる。
  // 無駄な 1 リクエストを避けるためここで打ち切る。
  //
  // push が conflicts（サーバーのほうが新しい）を返したら、その回は全量 pull する。
  // 差分 pull だけでは、その行を既に pull 済み（server_seq ≦ カーソル）のとき二度と届かず、
  // 時計がずれた端末ではサーバーに拒否された値を持ち続けて永久に食い違う（2026-11-02 に再現）。
  // conflicts は「他端末の編集との競合」か「時計ずれ」でしか出ないので、通常は発生しない。
  // conflicts による全量 pull では照合しない（照合するのは要求があった回だけ）。
  //
  // push だけが失敗した回も照合する。送れていない行は「確認済みの版」にならないので消えない。
  let reconciled = false;
  const pullResult = isNotAllowed(pushResult)
    ? pushResult
    : await step(async () => {
        const reconcile = reconcileRequested;
        // 先に下ろし、取り込めなければ戻す。受信中に来た新しい要求は残り、続く回が処理する。
        reconcileRequested = false;
        try {
          reconciled =
            (await pull(syncCode, { full: pushConflicts > 0, reconcile })) === 'reconciled';
        } finally {
          if (reconcile && !reconciled) reconcileRequested = true;
        }
      });

  if (pushResult.ok && pullResult.ok) {
    const now = Date.now();
    storage.setLastSyncOkAt(now);
    setStatus({ state: 'ok', lastOkAt: now, errorKind: null, skipped: pushSkipped });
    return reconciled;
  }

  console.warn('Sync failed:', {
    push: pushResult.ok ? 'ok' : pushResult.error,
    pull: pullResult.ok ? 'ok' : pullResult.error,
  });

  // 403 = この同期コードがサーバーの許可リストに載っていない。新規インストール直後は
  // 端末が自分で生成した未登録コードを持っているため必ずこうなる。5 分ごとに
  // 「同期に失敗しました」を出しても直しようがないので、案内は 1 度だけにする。
  if (isNotAllowed(pushResult) || isNotAllowed(pullResult)) {
    // トーストは 1 回だけだが、ステータスは解消するまで設定画面に残る。
    setStatus({ state: 'error', errorKind: 'not_allowed', skipped: pushSkipped });
    if (!notAllowedNotified) {
      notAllowedNotified = true;
      showToast('この端末の同期コードは未登録です。設定から既存のコードを入力してください', 'warn');
    }
    if (reconcileRequested) await addMarksWithoutServer();
    return false;
  }

  // 片方だけ失敗したときは、どちら側が止まっているのかを伝える。
  // 「送信できていない」と「受信できていない」では次にすべきことが違うため。
  if (!pushResult.ok && pullResult.ok) {
    setStatus({ state: 'error', errorKind: 'push_failed', skipped: pushSkipped });
    showToast('変更をサーバーへ送れませんでした（受信は成功）', 'warn');
  } else if (pushResult.ok && !pullResult.ok) {
    setStatus({ state: 'error', errorKind: 'pull_failed', skipped: pushSkipped });
    showToast('サーバーから最新を取得できませんでした（送信は成功）', 'warn');
  } else {
    setStatus({ state: 'error', errorKind: 'both_failed', skipped: pushSkipped });
    showToast('同期に失敗しました', 'warn');
  }
  return false;
}

let syncTimer: ReturnType<typeof setTimeout> | null = null;

/** ローカルのタスク変更後に呼ぶ。短く待ってから 1 回だけ同期する（デバウンス）。 */
export function scheduleSync(delayMs = 1500): void {
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    syncTimer = null;
    runSync().catch(() => {});
  }, delayMs);
}

interface SwitchSyncCodeResult {
  /** UI に表示される（deleted とプロジェクトの印を除く）件数 */
  visible: number;
}

/**
 * 同期コードを切り替える。通常の同期（runSync）とは排他で実行する
 * （実行中の同期が終わるのを待ってから始め、切替中に来た同期は切替後の新コードで走る）。
 */
export function switchSyncCode(newSyncCode: string): Promise<SwitchSyncCodeResult> {
  return runExclusive(() => switchSyncCodeExclusive(newSyncCode));
}

/** 中止の文面の結び。行が新しいコードへ移ったかどうかで変える。 */
const SWITCH_NOT_MOVED = 'この端末のタスクはそのまま残っています';
const SWITCH_PARTLY_MOVED =
  '一部のタスクは新しいコードへ移った可能性があります。同じコードでもう一度切り替えてください';

async function switchSyncCodeExclusive(newSyncCode: string): Promise<SwitchSyncCodeResult> {
  const oldSyncCode = storage.getSyncCode();

  // 1. 先に、今のコードで照合つきの同期を済ませる。未受信の編集があるまま行を移すと、サーバーに
  //    拒否されて途中で中止になり、同じコードを使う別の端末からも、移った行が消えてしまう。
  //    ここで失敗したら何も移さない。今のコードが未登録（403）の端末だけは、同期できないので省く
  //    （新しい端末を追加するときの普通の状態。案内のトーストも出さない）。
  if (oldSyncCode) {
    notAllowedNotified = true;
    reconcileRequested = true;
    const reconciled = await runSyncOnce();
    notAllowedNotified = false;
    if (!reconciled && status.errorKind !== 'not_allowed') {
      throw new Error(`切り替える前の同期が終わらなかったため中止しました。${SWITCH_NOT_MOVED}`);
    }
  }

  // 2. 「確認済み」の印を外してから送る。中止になったとき、新しいコードへ移った行は今のコードの
  //    全量に現れないので、印が残っていると次の照合がこの端末から消す。中止の後の全量受信で、
  //    今のコードに残っている行には印が付き直す。
  reconcileRequested = true;
  const currentTasks = await db.transaction('rw', db.tasks, async () => {
    await db.tasks.toCollection().modify((t) => {
      delete t.synced_updated_at;
    });
    return db.tasks.toArray();
  });
  const reassigned = currentTasks
    .filter((t) => t.status !== 'deleted')
    .map((t) => ({ ...t, sync_code: newSyncCode }));

  const outcome = emptyOutcome();
  let received: Awaited<ReturnType<typeof api.syncPull>>;
  try {
    if (reassigned.length > 0) {
      // previous_sync_code を申告することで、旧コード所有の既存行を新コードへ
      // 「移動」する書き込みをサーバーが許可する（申告なしの移動は拒否される）。
      await pushInChunks(newSyncCode, reassigned, oldSyncCode ?? undefined, outcome);
    }
    received = await withRetry(() => api.syncPull(newSyncCode, 0));
  } catch (err) {
    console.warn('[switchSyncCode] aborted by a request error:', outcome, err);
    // 時間切れなどでは、応答が届かなかっただけで書き込みは済んでいることがある。
    const notMoved = reassigned.length === 0 || (outcome.accepted === 0 && isPermanentApiError(err));
    const reason =
      err instanceof ApiError && err.status === 403
        ? 'サーバーに登録されていない同期コードのため中止しました。'
        : `サーバーとの通信に失敗したため中止しました（${err instanceof Error ? err.message : String(err)}）。`;
    throw new Error(reason + (notMoved ? SWITCH_NOT_MOVED : SWITCH_PARTLY_MOVED));
  }
  const { tasks: serverTasks, cursor } = received;

  // 3. **送った全行が新しいコードの全量にあるときだけ先へ進む。** この後のローカルの置き換えは
  //    後戻りできない。送信が例外にならなかったことは「HTTP が通った」だけを意味し、conflicts /
  //    skipped / invalid は 200 で返る。受理された件数（accepted）では判定しない: 先に新しいコードへ
  //    移った端末が編集した行は conflicts になるが、新しいコードに新しい版があるので失われない。
  //    件数で判定すると、その行がある限り何度やり直しても切り替えられない。
  const missing = notStored(reassigned, serverTasks);
  if (missing.length > 0) {
    const detail = [
      outcome.conflicts > 0 ? `他端末の変更が優先: ${outcome.conflicts}件` : null,
      outcome.skipped > 0 ? `別コードが所有: ${outcome.skipped}件` : null,
      outcome.invalid > 0 ? `サーバーが受付拒否: ${outcome.invalid}件` : null,
    ]
      .filter((s): s is string => s !== null)
      .join(' / ');
    console.warn('[switchSyncCode] aborted, not all tasks were stored:', missing.length, outcome);
    throw new Error(
      `${reassigned.length}件中${missing.length}件をサーバーへ保存できなかったため中止しました` +
        `（${detail || '原因不明'}）。` +
        (missing.length === reassigned.length ? SWITCH_NOT_MOVED : SWITCH_PARTLY_MOVED),
    );
  }

  // 同期コードを保存できなければ、この先のローカルの置き換えと Push 付け替えへ進んではいけない
  // （永続値が旧コードのまま、ローカルだけ新コードの内容という食い違いが残る）。
  if (!storage.setSyncCode(newSyncCode)) {
    throw new Error(
      '同期コードを保存できませんでした（ブラウザのストレージが使えない状態です）。' +
        (reassigned.length === 0 ? SWITCH_NOT_MOVED : SWITCH_PARTLY_MOVED),
    );
  }
  window.dispatchEvent(new Event('todo-sync-code-changed'));
  storage.setLastSyncedAt(0);

  // 4. ローカルを新しいコードの内容へ置き換える。消すのは最初に読んだ版のままの行だけで、切替の間に
  //    作られた・編集された行は新しいコードの行として残し、次の push で送る。
  //    push カーソルの基準は置き換えの前に取る。後に取ると、置き換えた直後の編集が基準より古くなり、
  //    送られない。切替前に要求された下限（pushFloor）は、置き換える行のものなので捨てる。
  //    注意: このトランザクション内に非 Dexie の await を足さないこと（途中オートコミットで破損する）。
  const replacedAt = Date.now();
  pushFloor = null;
  const { kept, visible } = await db.transaction('rw', db.tasks, async () => {
    const changed = changedDuringSwitch(currentTasks, await db.tasks.toArray(), serverTasks);
    const keptRows = changed.map((t) => ({ ...t, sync_code: newSyncCode }));
    const keptIds = new Set(keptRows.map((t) => t.id));
    const rows = serverTasks
      .filter((t) => t.status !== 'deleted' && !keptIds.has(t.id))
      .map(asConfirmed)
      .concat(keptRows);
    await db.tasks.clear();
    await db.tasks.bulkPut(rows);
    return { kept: keptRows, visible: rows.filter((t) => t.status !== 'deleted' && !isProjectMark(t)).length };
  });

  storage.setLastSyncedAt(cursor);
  // 取り込んだ行は既にサーバー上にある。以後の push は、切替の間と切替後の編集だけが対象。
  // pushFloor は、置き換えの最中に走った復活処理が要求した下限。
  storage.setLastPushedAt(
    kept.reduce((min, t) => Math.min(min, t.updated_at), Math.min(replacedAt, pushFloor ?? replacedAt)) - 1,
  );
  // いま全量を受け取ったので、残っている照合の要求は満たされている。
  reconcileRequested = false;

  // 5. Push 購読をこの端末ごと新コードへ移す。購読は endpoint（端末）単位でサーバーに
  //    保存されており、再購読の upsert が同じ endpoint の行を新コードへ原子的に
  //    付け替えるため、旧コード側の購読解除は不要。
  await migratePushSubscription();

  // ここまで来た時点で全量 push と全量 pull が成功している。前のコードで出ていた
  // 「未登録（403）」などのエラー表示を引きずらせない。
  const now = Date.now();
  storage.setLastSyncOkAt(now);
  setStatus({ state: 'ok', lastOkAt: now, errorKind: null, skipped: 0 });

  return { visible };
}

/**
 * 同期コード切替時に Push 購読をこの端末ごと新コードへ付け替える。
 * 購読は storage の現在コード（= 切替済みの新コード）で登録される。
 * 通知許可済みのときだけ動く。すべてベストエフォート（失敗しても切替は成立させる）。
 *
 * subscribePush は内部で例外を握り潰し常に正常終了する（silent モードでは
 * トーストも出さない）ため、成否は戻り値の boolean で判定してリトライする。
 * 最終的に失敗した場合は次回アプリ起動時の自己修復（App.tsx）に委ねるが、
 * それまで通知が届かない端末になり得るためユーザーにも知らせる。
 */
async function migratePushSubscription(): Promise<void> {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  let ok = false;
  for (let i = 0; i < PUSH_RETRY_ATTEMPTS && !ok; i++) {
    if (i > 0) {
      await new Promise((resolve) => setTimeout(resolve, PUSH_RETRY_BASE_DELAY_MS * 2 ** (i - 1)));
    }
    ok = await subscribePush({ silent: true });
  }
  if (!ok) {
    console.warn('[switchSyncCode] push migration failed after retries');
    showToast('この端末の通知設定を引き継げませんでした。設定画面から再度お試しください', 'warn');
  }
}
