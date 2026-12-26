# RPi_Matome_Server

RPi_Matome_Server distribution repository.

<!-- KIT-REGRESSION-HANDOFF:BEGIN -->
## 自動回帰検査　まとめサーバー

ChatGPT・Codex・Claude・手動担当が同じ[共通手順](https://github.com/kit0722/kit-tool/tree/75645d90ee51eb5dec6e0c5f20f5dfee5ab46fb1/mac/regression-handoff)と[個別検査の参照版](https://github.com/kit0722/RPi_Matome_Server/tree/3d6c4470691e29f86739ee22ea9065b58d584fed)を使う。参照版と今回の作業版は別に照合する。

- Mac mini で無音と常駐、登録 KIT-SSD、IPA 前提を確認する。共通の照合コードは `/Volumes/KIT-SSD/KIT-Mini/Projects/Mac-Development/Regression-Reference/kit-tool/mac/regression-handoff`、更新先は `kit0722/kit-tool` の `dev/regression-handoff-01a2b022`。出力・一時データは同じ外付け SSD の `Projects/Mac-Development` 配下で作業ごとに分ける。
- 開発開始時にアプリの Git ルートで次を実行する。最新 main（未設置なら既定ブランチ）、直近の開発版、未コミット差分、既存の検査コード・件数・前回結果を確認し、再利用する。

```sh
R='/Volumes/KIT-SSD/KIT-Mini/Projects/Mac-Development/Regression-Reference/kit-tool/mac/regression-handoff'
python3 -IB "$R/review.py" matome-pi --root "$PWD" --guides
```

- このコマンドは Git の検査ファイルと3文書を照合する。修正後はコミットした上で `--since` に変更前の40桁 SHA を指定する。未コミット差分、削除・改名、検査の追加漏れを確認する。照合と動作検査の結果は分ける。
- 個別検査の入口は `tests/test_auto_slide.py`、`tests/list_runtime.test.cjs`、`tests/resume_network.test.cjs`。Pi の前提に合わせ、隔離した検査用コピーで実行する。対象の開発版で `python3 -B tests/test_auto_slide.py` を実行する。表示切り替えと保留処理を合成データで再現する。iPhoneの画面検査、配信やライブ更新は別に判定する。
- 修正した不具合は可能な限り再現条件、入力、期待値を回帰検査に追加する。機能追加・仕様変更と同時に検査コードも更新し、既存の正常系・異常系・境界値と併せて再実行する。試験の削除・条件緩和で合格にしない。
- 対象版、件数、期待値・実測値、合格・不合格・未実施と理由、再開条件を記録する。0件・スキップ・件数減少・クラッシュ・タイムアウトを合格にしない。関連する検証用IPAの作成は検査の未完だけで止めない。配布可否と実機確認は別に判定する。
- 他担当の作業、稼働環境、設定、既存データ、署名を保護する。検査コード・実行方法・機密を除いた結果は GitHub 専用ブランチで継続管理し、固定 SHA を再取得して照合する。自動 Actions を起動せず、正式 main への反映は毎回ユーザーの明示承認後とする。
<!-- KIT-REGRESSION-HANDOFF:END -->

<!-- KIT-PARALLEL:BEGIN -->
## 共通ビルド枠と長時間検査

ChatGPT・Codex・Claude・手動担当に共通。Mac miniでは [共通回帰検査の手順](https://github.com/kit0722/kit-tool/tree/dev/auto-regression-01a2b094/mac/regression) と `~/.local/bin/kit-ssd-run` を使う。

- 開始時に無音・常駐、登録KIT-SSD、IPA前提、作業ツリーと固定SHA、他担当の作業を確認する。既存検査を再利用し、不具合の修正・仕様変更と一緒に回帰検査も更新する。
- ビルドとSimulator検査の排他を分ける。共通ランナーが製品、依存先、作業ツリー、キャッシュと証跡の分離を確認後、ビルド枠を解放する。検査と後片付けには専用のSimulator枠を使う。長時間の検査は `sim-test` や対応する共通検査から実行する。耐久・反復の全体をビルド枠で囲まない。
- 並列数はCPU、メモリ、SSDの負荷に応じて共通ランナーが調整する。安全な別ツリーのビルド・検証用IPA作成・承認範囲内の署名更新を妨げない。署名・端末・配布・保存は既存の予約、排他、再送禁止を維持する。
- 競合や資源不足では新規開始だけを待機または未実施とする。分離できない従来の手順は共通ランナーの安全な実行経路を確認する。正常な実行を強制終了せず、ロック削除、独自の並列起動、検査削減をしない。0件・スキップ・件数減少・異常終了は合格にしない。検査結果だけで検証用IPA作成を止めない。
- 実機操作、旧版への復旧、正式mainへの反映は毎回本人承認後に限る。GitHub Actionsは手動のみ。共通手順と機密を除く検査記録を専用ブランチで共有する。
<!-- KIT-PARALLEL:END -->
