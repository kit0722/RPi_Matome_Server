# 2chまとめ Pi耐久検査

対象は /opt/rpi-matome の b267。HDD /mnt/kit-hdd がマウント済みの kit ユーザーで使用する。MatomeSoak はこの検査専用で、work 配下は毎回消去する。各実行の台帳は samples.jsonl の begin、finished、abort、ブート識別子と roundNNNN.log。初回 run1214 の round0001 は SQLite の共有メモリを開けず中断したため、集計時に区別する。

## 再実行

起動時のHDD接続が遅れた場合、matome-soak-resume.timer が起動後3分に補助サービスを一度起動する。マウントを30秒間隔で確認し、接続後に active がある場合のみ matome-soak.service を起動する。稼働中の検査は再起動しない。起動直後に手動停止する場合は補助タイマーと補助サービスも停止する。

初回設置済みの matome-soak.service を使用する。完了後に新しい英数字IDで実行する。

    cd /mnt/kit-hdd/MatomeSoak
    mountpoint -q /mnt/kit-hdd && test ! -e active && idrun=run$(date +%Y%m%d%H%M%S) && test ! -e "$idrun" && (set -C; echo "$idrun" > active) && sudo systemctl start matome-soak

active が残る間だけ次回起動で再開。停止は sudo systemctl stop matome-soak。再開は start。進捗は実行ID配下の state.json。実稼働90000秒以上で report.json を生成し、active を completed に移す。途中集計は python3 -B report.py 実行ID。completed は測定終了を意味し、合格を保証しない。

## 検査の解釈

実行中に配備版が変わる場合がある。run1214 は b267 で開始し、08時34分50秒のサービス再起動後に b270 を確認。round0005 以降の tested_build に隔離APIの版と読み込み元のハッシュを記録する。本番ワーカーは再起動まで旧モジュールを保持する場合があるため、PIDも照合する。

- 本番の準備状況とメモリ等を約1分ごとに記録する。ワーカーの応答が360秒、探索が900秒以上遅れたら要調査。RSSはPIDとブートごとに比較し、キャッシュ成長、負荷やブラウザ起動の影響を確認する。
- 約1時間ごとに余力があるときだけ実行。SQLite本体とHDD本番キャッシュは読み取り専用。SQLiteのWAL共有用に親ディレクトリを許可し、接続にはmode=roを指定する。公開行とファイル参照だけを複製。integrity_check は検査DB対象。ボタン操作、切断、再送はローカルの別ポートだけに実施する。
- bodies.totals は本文文字、リンク数、画像参照数、画像実取得数の順。全画像サイズと各記事1画像のハッシュ・画像形式を確認し、6回に1回は全画像を検査。任意の外部リンク先は巡回しない。feed は登録XMLの独立照合で、最大40件のURLを本番DBと比較する。missing は複数回未一致の候補。正規化、対象外記事、重複排除と取得遅延を確認して判断する。
- Seleniumは専用のヘッドレスセッションだけで停止試験を行う。driver_stopped 後の discovery と fresh を区別する。fresh は実取得から本文準備・公開・一覧・画像までを通った1件。300件の確定試験は本番の公開済みデータを使う。再起動はPi既設の定時再起動を観測し、ブートIDの変化とその後のAPI成功を照合する。
- SDカードへの検査ログ出力なし。終了後は work の消去、既存サービス、設定ハッシュ、HDD上の報告を確認する。
