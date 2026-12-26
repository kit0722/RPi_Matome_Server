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

- 開発を始める前に既存の自動検査と実測結果を確認して再利用する。修正した不具合はできる限り再現条件と期待値を添えて回帰検査に追加し、機能追加・仕様変更と同時に検査も更新する。検査コード、実行方法、失敗の根拠と残課題は機密を除いて専用ブランチで管理する。
- 未実施・不合格は検証用IPA作成の停止条件にしない。検査と配布可否は別に記録する。旧版への復旧と正式mainへの反映は毎回本人の明示承認後。GitHub Actionsは手動のみ。

## Mac mini 無人開発・検査の共通手順（2026-12-26、全アプリ・新規チャットを含む）

今回の本人指示に基づき、実機操作の許可と無人検査については従来の共通手順と矛盾する場合にこの節を優先する。新規アプリにも AGENTS.md・CLAUDE.md の両方で引き継ぐ。

- iPhone・iPad実機の操作は本人の事前許可制。接続、登録、未使用、過去の包括許可だけで操作しない。今回の対象と操作範囲の許可を得た後も、既存の予約・排他、署名優先、点灯解除、未使用、前面対象、inspection・guard、データ保護を守る。実機を要しない工程は続ける。正式mainへの反映は毎回本人の明示承認が必要。
- 無音確認・常駐・登録SSD・IPA前提を先に照合し、作業ホスト、会話、専用ツリー、ブランチ、SHA、他担当の変更を確認。既存の `~/.local/bin/kit-ssd-run` を共通入口とする。拡張部 `~/.local/libexec/kit-access/bridge.py` がある場合は `status` で監視と容量を確認。拡張部の未導入・退避中は既存の検査経路を保ち、未導入のコマンドを繰り返さない。未解決の指摘は該当工程だけを保留し、無音・SSD・容量の既存停止基準を維持する。
- 直接のSwift・Xcodeビルド・検査は同ランナーの `swift test`、`swift build`、`swiftc`、`xcodebuild`。一時Simulatorは `sim-test 機種型ID ランタイムID スキーム`。競合中の処理を終了せず、同じツリーに重ねない。既存の専用検査・排他を再利用する。タイムアウト・0件・スキップ・件数減少・クラッシュを合格にしない。自動復旧はテスト開始前の安全な工程で最大1回。外からの無限再試行、失敗の隠蔽、署名・転送・配布・保存の自動再送を禁止する。
- 通信不要の信頼済みPlaywright検査は同ランナーの `browser 検査ファイル 引数…` から起動し、検証済みの固定版を使う。初回と更新・再接続後は `access check --hdd` と `access smoke` を使う。登録外のドライブ、未知の版、判断できない要求は自動許可しない。SIP・TCC・Gatekeeperを維持し、広範な権限付与や汎用の自動クリックをしない。
- 通信の事前検査は `net github`、`net tailscale`、`net pi` または登録済みLANも使える場合の `net pi-auto`。一時障害は読取のみ最大3回。認証・鍵照合エラーは自動再試行しない。長い検査は対象を確認した `plan 検査計画.json` を使い、中断後は同じ作業場所・変更のない入力で `resume 検査計画.json` により未完工程から再開する。本人の停止指示を優先し、他担当の計画や不明なスクリプトを実行しない。
- ログ・一時領域は登録SSDのジョブ別領域へ。既存の容量監視と常駐表示を利用する。正常版、使用中・由来不明の領域、署名資産、証跡、他担当の設定を保護する。新しい監視や同じ検査の定期実行を重ねない。

## Mac mini の共通ビルド予約と長時間検査（2026-12-26）

ChatGPT・Codex・Claudeの全担当、新規チャット・新規アプリにも適用。以下を `AGENTS.md`・`CLAUDE.md`・`README.md` の3文書に引き継ぐ。ビルド枠について従来の記載と異なる場合はこの節を優先する。

- 無音・常駐・登録SSD・容量・IPA前提を確認し、独立した作業ツリーで既設の `~/.local/bin/kit-ssd-run` を使う。通常は開始前に最大120秒。Build 3以降では、長い待機や耐久検査はGit管理下の対象から `~/.local/bin/kit-ssd-run reserve --priority background --wait 1800 swift test` のように一度だけ予約する。待機は1～7200秒、既定1800秒。通常はnormal、短い優先作業はurgent、耐久・一括検査はbackground。呼出元を維持して空き次第自動実行させる。状況は `status` で確認できる。重複投入・外部の再試行ループ・ロックの直接取得や削除をしない。
- 標準の一時Simulatorは `sim-test 機種型ID ランタイムID スキーム`。対応するビルド・検査を一括のシェルで包まない。共通ランナーがコンパイル完了と成果物、残る作業を確認し、Simulator・検査用キャッシュを保護したままビルド枠を解放する。CPU・メモリ・両SSDの負荷に応じて別ツリーのビルドや署名なしのIPA向けコンパイルと両立させる。共有資源の保護を確認できない処理は直列のまま。署名更新・プロファイル取得・実機・保存の専用経路と既存排他、署名優先を維持する。実機操作は必ず今回の本人の事前許可後に限る。
- 正常な検査を強制終了せず、失敗や検査件数をそのまま記録する。開始前の保留を合格にしない。異常時の次回実行を直列に戻す場合は `KIT_SERIAL_BUILD=1`。既存のキャッシュ・証跡・署名・正式mainを保護する。

## Mac mini の実機向けIPA優先（2026-12-26、Build 8）

ChatGPT・Codex・Claudeの全担当、既存・新規アプリの `AGENTS.md`、`CLAUDE.md`、`README.md` に適用する。共通ビルド管理機構の変更・切替・完成記録は管理担当だけが行う。

- 既設の `~/.local/bin/kit-ssd-run` が実行可能な予約を、①KIT IPA管理・LiveContainerの実機向けIPA作成、②その他の実機向けIPA作成、③Simulator・検査等の開発ビルドの順に選ぶ。通常の `urgent` でIPAを追い越せない。対象の実コマンドと入力を照合し用途を自動判定する。優先度の偽装、シェルでの一括占有、予約の重複・再投入、直接の排他操作は禁止。
- 既存の署名なしReleaseビルドは `reserve --wait 1800 xcodebuild -project 対象.xcodeproj -scheme 対象 -configuration Release -destination 'generic/platform=iOS' CODE_SIGNING_ALLOWED=NO build` など。xtoolは固定入力の `reserve --wait 1800 xtool dev build -c release --ipa`。両方とも共通ランナーの引数。アプリに適合する既存の経路を1つだけ使う。自動再送・無断署名・新規ID登録・実機操作は許可されない。
- 実行中の仕事を中断しない。実行可能な下位予約が上位IPAに3回譲ると、その予約を保護して先着順で通す。通常120秒、明示予約1～7200秒の当初の期限を延長しない。開始前の保留・期限切れは未実施。無音、負荷、容量、専用排他、検査品質を維持し、待機中も独立した調査・修正・ビルド不要の検査を進める。コンパイル後は成果物・利用中資源を確認してビルド枠を解放する。
- `status` の `queue` で用途、譲った回数、保護の有無を確認できる。KIT IPA管理の完成を管理担当が記録した後は、すべての対象IPAを同じ優先度に戻す。署名更新、既存のプロファイル取得、インストールは引き続き開発ビルドより優先し、既存の専用手順と排他を使う。実機操作は今回の本人の事前許可が必要。正式mainへの反映は毎回本人の明示承認が必要。

管理アプリの通常開発には特別な優先を付けない。検証用IPAの作成を検査結果だけで止めず、実機検査・復旧・署名変更・配布・正式承認を別々に記録する。ビルド枠が不要な解析、回帰・耐久検査は可能な範囲で並行する。待機状況は `~/.local/bin/kit-ssd-run status` で確認し、共通検査の `IPA優先順を検査.command` で導入状況・実行順・待機保護を照合する。
<!-- KIT-PARALLEL:END -->
