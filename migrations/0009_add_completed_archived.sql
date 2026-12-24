-- 「完了済み」の置き場・30 日削除・アーカイブのための 2 列。
--
--   completed_at … 最後に完了にした時刻（ms、端末の時計）。完了のたびに上書きし、
--                  未完了に戻すとき・繰り返しが次の周期で戻るときは NULL にする。
--   archived_at  … アーカイブした時刻。NULL = していない。
--
-- アーカイブを status の新しい値にしないのは、0001 の CHECK がテーブルを作り直さないと
-- 変えられず、Worker の検証も新しい値を落とすため。
--
-- 索引は足さない。掃除は 1 日 1 回で、端末は status の索引で絞ってからメモリ上で選ぶ。
-- CHECK 制約は付けない（値の意味はサーバーで解釈しない。0005 / 0007 / 0008 と同じ考え方）。
--
-- 既存行はすべて NULL で始まる。埋め戻しはしない（端末へ届けるには全行の updated_at を
-- 進める必要があるため）。読む側が completed_at ?? updated_at で補う。

ALTER TABLE tasks ADD COLUMN completed_at INTEGER;
ALTER TABLE tasks ADD COLUMN archived_at INTEGER;
