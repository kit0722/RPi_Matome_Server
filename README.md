# RPi_Matome_Server

RPi_Matome_Server distribution repository.

## 2chまとめの回帰検査

ChatGPT・Codex・Claude・手動担当で同じ検査を使う。開発開始時に最新main、作業中のブランチ、[既存の検査と件数](tests/AUDIT_303.md)、[先読みの再現手順](tests/PASSIVE_304.md)を照合して再利用する。Mac miniの無音・常駐・SSD・容量・IPAの前提と排他を先に確認する。専用ツリーと一時領域は登録KIT-SSDの `KIT-Mini/Projects/Mac-Development` 配下に置く。

- Pi側の検査は、このリポジトリの専用ツリー直下で `python3 -B -m unittest discover -s tests -v`、続いて `python3 -B tests/cadence.py` を実行する。合成記事と一時DBを使う。実運用のキャッシュ・設定を指定しない。
- iOS側は `/Volumes/KIT-SSD/KIT-Mini/Projects/Mac-Development/KIT-Regression-01a2b094/kit-tool/mac/regression/検査.command matome`。保存先は同じ検査ルートの `results/<実行ID>/`。[共通手順](https://github.com/kit0722/kit-tool/tree/dev/auto-regression-01a2b094/mac/regression)の候補指定はiOSのリポジトリを使う。Piの検査や背景保存確認とは合否を分ける。
- 不具合修正では可能な限り不具合を再現する回帰検査を追加し、機能・仕様の変更では必ず検査コードも更新する。0件、件数減少、スキップ、停止は合格にしない。失敗・未実施だけで検証IPAの作成を止めない。
- 他担当と正常環境を保護する。検査コード、手順、件数、未実施の理由を機密を除いてGitHubの専用ブランチに残す。Actionsの自動起動を避け、固定SHAを再取得して照合する。正式main、実機操作、本番反映はそれぞれの承認範囲を守る。
