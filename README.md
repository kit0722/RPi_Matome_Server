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

<!-- KIT-CASE-DELTA:BEGIN -->
### 未コミットの回帰検査を比べる

登録SSDと無音・常駐・容量・IPA前提を確認したMac miniで、[共通の比較ツール](https://github.com/kit0722/kit-tool/tree/516f1b5a49ff61aae7083b2009417ddf24202246/mac/regression-handoff)を使う。対象の Git ルートで始める。

```sh
R='/Volumes/KIT-SSD/KIT-Mini/Projects/Mac-Development/Regression-Guides-01a2b020/repos/handoff/mac/regression-handoff'
umask 077
D=$(mktemp -d "/Volumes/KIT-SSD/KIT-Mini/Projects/Mac-Development/cases.matome-pi.XXXXXXXX") || exit 1
python3 -IB "$R/case_delta.py" matome-pi --source "$PWD" > "$D/before.json"
# 同じシェルで変更後に比較
python3 -IB "$R/case_delta.py" matome-pi --source "$PWD" --before "$D/before.json" > "$D/after.json"
```

実行前に既存の検査を読み、修正時に再現例を追加し、仕様変更時に検査と3文書を更新する。終了1は取得失敗、2は0件・欠落・削除や検査名の消失などの要確認。終了0でも動作検査は未実施。上の個別検査を隔離した対象環境で実行し、実際の件数と合否を比較する。実機操作は今回の対象と範囲の事前許可後に限る。検証用IPAの作成は継続し、正式mainの反映には本人承認を得る。
<!-- KIT-CASE-DELTA:END -->

<!-- KIT-BUILD-SLOTS:BEGIN -->
### Mac mini のビルド予約と長時間検査

ChatGPT・Codex・Claudeの全担当が対象。新規アプリでも `AGENTS.md`、`CLAUDE.md`、`README.md` に引き継ぐ。ビルド枠と実機許可について従来の記載と異なる場合はこの節を優先する。

- 無音・常駐・登録SSD・容量・IPA前提を確認し、アプリごとに独立した作業ツリーから `~/.local/bin/kit-ssd-run` を使う。通常のビルドは開始前に最大120秒待つ。長い待機にはGit管理下の対象で一度だけ予約する。例えば `~/.local/bin/kit-ssd-run reserve --priority background --wait 1800 swift test`。予約したプロセスは終了まで維持し、重複投入・外部の再試行ループ・ロック削除はしない。
- 一時Simulatorは同ランナーの `sim-test 機種型ID ランタイムID スキーム` を使う。長時間の耐久・回帰検査を不透明な一括コマンドで囲まない。共通ランナーがコンパイル終了と成果物を確認してビルド枠を解放し、CPU・メモリ・両SSDの余裕に応じて別ツリーのビルドを進める。検証できない経路は直列のまま。通信不要の対応ブラウザ検査は `browser` を使う。
- 署名・プロファイル・実機予約・共有キャッシュ・配布の排他と署名優先を維持する。iPhone・iPad実機には今回の対象と操作範囲について本人の事前許可が必要。署名・転送・保存は自動再送しない。正式mainへの反映には毎回本人の明示承認が必要。
- 正常な検査を強制終了しない。既存の検査内容・件数・判定を維持する。失敗・0件・スキップ・件数減少・クラッシュ・時間切れを合格にしない。開始前の保留は未実施として記録する。
<!-- KIT-BUILD-SLOTS:END -->
