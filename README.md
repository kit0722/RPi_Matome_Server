## 画像受信時のメモリ比較（2027年1月1日）

Build 331・Web 331.1を基準にした隔離検査です。稼働コード、版、サービスの設定は変えていません。受信処理を更新する前に、下記のMac共通手順で無音、登録SSD、容量、予約を確認します。

- リポジトリ直下で `~/.local/bin/kit-ssd-run local-test --seconds 90 tests/test_response_assembly.py` を実行します。合成データだけを使い、通信やインストールを行いません。
- `_read_response_limited` の内容を照合し、分割データをリストに保持して最後に結合する現行版と、順に `io.BytesIO` へ書き込む候補をメモリ内で比較します。対象が変わったら差分を再確認します。返却内容、上限、取消、タイムアウト、接続中断、読み取り順序とピークを検査します。
- 追加16件はMacとPiの両方で成功しました。6MiBの合成応答でPythonが記録したピークは12,589,765バイトから6,751,373バイトに減りました。Macの隔離コピーで既存191件を含む207件と合成500記事・ローカルHTTP 1万回・SQLite整合性を確認しました。長期のメモリ増加との関係は未確定です。次回の更新時に対象版と実測値を再照合してください。

## PiのWeb一覧で画像が見つからない場合の再試行

Web一覧の第331.1版（表示ファイルの識別子は `index.js?v=033101`）をサーバー0.1.331上で検査しました。配信・記事準備のPythonコードとサーバーのBuild 331は維持します。上の識別子はWebのキャッシュ更新専用です。

- 対象は、画像の保存先が未登録で、記事から画像を引く要求にブラウザがHTTP 404を確認した場合です。初回の後は1.5秒、1.5秒、3秒、6秒、その後は最大8秒の間隔で、計10回まで再試行します。連続404の後に画像が用意されると、表示までの待ちが長くなり得ます。後から保存先を受け取った場合は待ち時間を解除します。
- 保存先が分かる画像、タイムアウト、応答なしや503を確認した場合は従来の1.5秒間隔を維持します。ブラウザで状態コードを確認できない初回も同様です。同じ画像で404を確認した後に計測欄が満杯になった場合は直近の判定を保持します。端末の接続表示から応答内容を推定しません。要求の追加や一覧の再読込はしません。
- 2026年12月31日の隔離試験で同じ28枚を1分間読み取ると、連続404の要求は旧版1,148件、候補308件でした。21秒後に応答を戻した試験では、通信断と503は復旧後43〜44ミリ秒、404から画像ありへの変化は約7秒で表示しました。復旧時刻と再試行が重なった1回の測定です。実回線の切替時間とは別です。
- 最初の試作で、オフラインのブラウザにもローカルから404が届くことを見落としました。1,148件のまま減らなかった試験を記録し、応答に基づく判定に修正しました。応答がないケースと、外部通信なしでPiが応答するケースを別々に検査します。
- 下記のMac共通検査手順と割り当てに従い、登録SSDで無音と空きを確認します。既存のMAGIやkit-inspectで対応する計画がある場合は併用します。Pi用リポジトリに専用のMAGI計画はありません。
- 既存のPython検査191件が同一名・同一順で成功。取得元の名前とURLの67組も一致しました。再試行の合成検査は旧版17件、候補23件が成功。端末幅と文字サイズ別の一覧確認は変更前後各24条件、計測は各72点で重なり0件です。すべてローカル隔離検査です。

```sh
~/.local/bin/kit-ssd-run local-test tests/thumbnail_retry.test.cjs
~/.local/bin/kit-ssd-run browser --seconds 140 tests/thumbnail_retry.playwright.cjs
~/.local/bin/kit-ssd-run browser --seconds 140 tests/list_scroll.playwright.cjs
~/.local/bin/kit-ssd-run local-test tests/list_runtime.test.cjs web/index.js
~/.local/bin/kit-ssd-run local-test tests/resume_network.test.cjs web/index.js web/ready_viewer.js
~/.local/bin/kit-ssd-run local-test tests/required_reply_links.test.cjs
```

旧版との比較だけは `1e8f0a56e5a2500bd62a869205839f8103caff84` の `web/index.js` と上記の追加検査2本を別の隔離領域に置き、検査ファイル名の後に `--baseline` を付けます。現用サイトへの要求や実機の操作を行いません。

稼働環境で2ファイルを切り替える場合は、現物の一致と未使用を確認し、変更前のHTMLとJSを同じ組として退避します。配信を止めずJS、HTMLの順に個別に置換し、取得した内容を照合します。戻す場合は両方の版を確かめてから退避した組へ戻します。別の版があれば上書きしません。`UPDATE_ONLY.sh` はソース側で参照する版だけをそろえました。Web一覧だけを変える作業では実行しません。サーバー全体の更新や正式mainへの反映は別途承認が必要です。

## 2chまとめのロックファイル数と同時取得の検査

Build 331 は専用ブランチで検査する保守候補です。稼働版 Build 311 から派生した Build 316 を基に、URLごとに残っていた排他用の空ファイルを最大4,096個の共用ファイルに切り替えます。異なるURLが同じ番号に入る場合は取得が順番待ちになります。本文、画像、メタデータの保存先と照合には引き続き個別のキーを使います。既存のロックファイルは保持します。

配信と記事準備が同じキャッシュを更新します。旧版と新版で排他ファイル名が異なるため、混在させると同時更新を防げません。本番では採用する版に修正を統合して再検査し、停止の承認と直前の退避を得てから両方を止め、同じ版へそろえて起動します。復旧時も両方を止めてから同じ直前版に戻します。このブランチの検査に、本番への反映、ロックの削除、既存データの上書きは含みません。

1. [Mac共通検査手順](https://github.com/kit0722/kit-tool/blob/9685a6c0f28bea008fe6cae358eca8b7cbe56f15/MAC_INSPECTION.md)と[検査の割り当て Build 14](https://github.com/kit0722/kit-tool/blob/57df4b3fe98b4138cbb49a0e39afabb92b6a95d7/mac/ssd/inspection.md)を適用します。MAGIの対象、無音・常駐、登録SSD、容量、署名優先と排他を確認します。`kit-inspect status` で空きと待ちを確認し、対応する計画だけを一度実行します。Macの単体検査は分離し、対象外の専用検査とビルドは既設の `kit-ssd-run` を使います。長いSimulator検査は `timings` で集計し、独立性を確認してから `sim-suite` で全件を分割します。実機は今回の対象と範囲に本人の事前許可がある場合に限ります。表示専用の `display` から実行しません。
2. 外部接続のない隔離コピーに空の一時キャッシュを用意し、`python3 -B -m unittest discover -s tests -p 'test_cache_slots.py' -v`、全件検査、公開間隔の検査を行います。独立プロセス間の排他、別番号での並行実行、同じ番号の異なる本文、例外、取り消し、旧ファイルの保護、取得不能時の正常な保存分の利用を照合します。待ちと集計は専用手順に任せ、再投入せずに件数と失敗を原記録まで確認します。
3. 2026年12月30日のMac隔離試験では既存178件と追加13件が成功しました。旧版では合成URLを12,262件に増やすとファイルも12,262個になりました。候補では36,786件から61,310件まで増やしても4,096個を維持しました。合成500記事、HTTP 10,000回、SQLiteの整合性、公開間隔、待機中と品切れ時の誤配信0件も確認しました。Piでの隔離試験と本番の観測は別に記録します。

## Pi配信の待機接続の回帰検査

Build 316 は稼働版 Build 311 に対する独立した保守候補。画面は同じ版を維持し、ほかの開発ブランチを置き換えない。公開用の `ViewerHandler` は応答終了から次の要求の先頭までの待機だけを300秒に制限する。記事準備用の `PreparationHandler` は元の `Handler` のままとする。

隔離したコピーで `python3 -B -m unittest discover -s tests -p 'test_viewer_idle.py' -v` を実行し、続いて既存の全件検査と公開間隔検査を行う。初回・継続要求、本文、長い応答、一括送信、終了、再接続を区別する。本番の接続操作、サービスの再起動、正式反映は検査に含めない。

2026年12月28日の隔離試験ではMacの既存169件と追加9件が成功。合成500件、HTTP取得10,000回、SQLite整合性、待機・品切れ時の新着0件を確認。Piでは追加9件を照合し、300秒の実時間比較で6本中5本が待機終了、通信を続けた1本は継続した。実時間比較は待機処理の試作を使った。動作確認と本番反映は別に記録する。

# RPi_Matome_Server

RPi_Matome_Server distribution repository.

## 2chまとめの回帰検査

ChatGPT・Codex・Claude・手動担当で同じ検査を使う。開発開始時に最新main、作業中のブランチ、[既存の検査と件数](tests/AUDIT_303.md)、[先読みの再現手順](tests/PASSIVE_304.md)を照合して再利用する。Mac miniの無音・常駐・SSD・容量・IPAの前提と排他を先に確認する。専用ツリーと一時領域は登録KIT-SSDの `KIT-Mini/Projects/Mac-Development` 配下に置く。

- Pi側の検査は、このリポジトリの専用ツリー直下で `python3 -B -m unittest discover -s tests -v`、続いて `python3 -B tests/cadence.py` を実行する。合成記事と一時DBを使う。実運用のキャッシュ・設定を指定しない。
- モバイル一覧は [長い見出しと5ch勢いの検査](tests/EDGE_311.md) で文字とタップ先の重なり、非表示時の幅、タブレットの表示を確認する。
- 新着の公開時刻は [DB遅延の検査](tests/CLOCK_310.md) に従って別接続から検査する。書き込み完了前と接続終了後の遅延を混同しない。
- ページ切り替え後の一覧の位置は [ジェスチャー検査](tests/SCROLL_309.md) で確認する。最初に先頭へ戻ること、その後の移動を維持することの両方が必要。
- RSSの取得・再接続は [正常なフィードの保持](tests/FEEDS_308.md) で確認する。HTTP 200、古いキャッシュでの復旧、新たな記事の保存を区別する。
- 本文の作り直し・画像整理は [並行更新と失敗の回帰検査](tests/BODY_305.md)、広告・写真・返信と資材更新は [本文の回帰検査](tests/PHOTOS_306.md)、公開間隔と手動操作の競合は [時刻の回帰検査](tests/TIMING_307.md)、大量記事の更新は [実時間の回帰検査](tests/SOAK_304.md) を使う。運用先へ一覧や消費の要求を送信しない。
- iOS側は `/Volumes/KIT-SSD/KIT-Mini/Projects/Mac-Development/KIT-Regression-01a2b0b5/kit-tool/mac/regression/検査.command matome`。保存先は同じ検査ルートの `results/<実行ID>/`。[共通手順](https://github.com/kit0722/kit-tool/tree/dev/guide-audit-01a2b0b5/mac/regression)の候補指定はiOSのリポジトリを使う。Piの検査や背景保存確認とは合否を分ける。
- 不具合修正では可能な限り不具合を再現する回帰検査を追加し、機能・仕様の変更では必ず検査コードも更新する。0件、件数減少、スキップ、停止は合格にしない。失敗・未実施だけで検証IPAの作成を止めない。
- 他担当と正常環境を保護する。検査コード、手順、件数、未実施の理由を機密を除いてGitHubの専用ブランチに残す。Actionsの自動起動を避け、固定SHAを再取得して照合する。正式main、実機操作、本番反映はそれぞれの承認範囲を守る。

### 2chまとめの新着・保存の検査

ChatGPT・Codex・Claude・手動担当は [共通のPi検査](https://github.com/kit0722/kit-tool/blob/43c9428f2aea25c5015b2f5cf7a0ba0cdd3ea66b/mac/regression/reports/MATOME_SERVER.md) と [iOSの背景保存の確認](https://github.com/kit0722/kit-tool/blob/43c9428f2aea25c5015b2f5cf7a0ba0cdd3ea66b/mac/regression/reports/MATOME_BACKGROUND.md) を再利用する。無音・常駐・登録SSD・容量・IPAの前提確認後、次の固定入力では以下を使う。該当版の専用Gitルートを指定し、異なるSHAを同じ検査結果として扱わない。

```zsh
DEV=/Volumes/KIT-SSD/KIT-Mini/Projects/Mac-Development
AUDIT="$DEV/Matome-Audit-01a2b0b5"
REG="$DEV/KIT-Regression-01a2b0b5/kit-tool/mac/regression"
"$REG/検査.command" matome --stage server --candidate "$AUDIT/pi" --sha e056b9d3c1b7805eef88e7f1e57accfd893dc7f0
# 記録のある場合だけ、RUNに完了済みのiPhone Simulator検査フォルダを指定
"$REG/検査.command" matome --stage background --device iPhone --candidate "$AUDIT/work/reader137" --sha d1fa16241c62dd70f3e63e2154d6525c91a07c65 --evidence "${RUN:?記録の場所を指定}"
```

Piの実HTTP・保存・再読・間隔・広告と画像を合成データで確認する。iPadは対応する記録と `--device iPad` を使う。予約、OSからの起動、通信、新規保存、復帰後の一覧を別々に記録し、復帰時の同期を背景保存に数えない。機能追加・仕様変更・修正時は固定入力と再現検査を同時に更新する。未実施・不合格は理由を記録し、検証用IPAの作成は続ける。

<!-- KIT-RUNNER-ENTRY:BEGIN -->
### 共通検査の実行先

ChatGPT・Codex・Claude・手動担当は、共通ランナーBuild 6以降の照合済みの版、または2chまとめ b134以降の検査に [予約対応版の共通検査](https://github.com/kit0722/kit-tool/tree/dev/guide-audit-01a2b0b5/mac/regression) を使う。従来の `KIT-Regression-01a2b094` は以前の固定版の比較用に残す。検査対象・引数を変えず、下記の場所から一度だけ起動する。

```zsh
REG=/Volumes/KIT-SSD/KIT-Mini/Projects/Mac-Development/KIT-Regression-01a2b0b5/kit-tool/mac/regression
"$REG/検査.command" --list
"$REG/検査.command" --stage self
```

上の2行は一覧と判定器の確認に限る。対象別の手順では実行ファイルを `"$REG/検査.command"` とし、結果は `KIT-Regression-01a2b0b5/results/<実行ID>/` で確認する。初回準備・固定SHAと全3文書の更新は [GUIDES.md](https://github.com/kit0722/kit-tool/blob/dev/guide-audit-01a2b0b5/mac/regression/GUIDES.md) を参照する。共通ランナーの `waiting-resources` は資源の空き待ち。同じ予約を再投入せず、未開始・0件・中断は合格に数えない。

- 共通ランナーBuild 8は次に空いた枠を、実行可能な予約の中から **① KIT IPA管理・LiveContainerのIPA作成 → ② その他のアプリのIPA作成 → ③ Simulator用・検査用ビルド** の順で割り当てる。通常枠には回帰・耐久検査のビルドも含める。実コマンドと入力で用途を自動判定する。通常の `urgent` でIPAを追い越せない。
- 実行可能な下位予約が上位IPAに3回譲ると、その予約を保護して先着順で通す。通常120秒、明示予約1～7200秒の当初の期限を延長しない。開始前の保留・期限切れは未実施。先行するIPAが続いても通常ジョブが永久に待たないことを複数の予約で検証する。実行中の正常な処理を強制終了しない。ビルド後は製品と共有資源の保護を確認し、速やかに枠を解放する。ビルド不要の検査・耐久運転・調査・修正は別枠で並行して進める。検査項目や件数を減らさない。
- KIT IPA管理の完成を管理担当が記録した後は、すべての対象IPAを同じ優先度に戻す。署名更新・インストールは完成後も開発用ビルドより優先する。プロファイル取得・再署名・無線導入は可能な限り開発用ビルド枠から分離する。本人の事前許可、既存の予約・排他、負荷判定、署名・データ・正常版の保護を維持する。
- 共通ビルド管理機構を変更するのは管理担当だけ。アプリ担当は既設の共通ランナーを使い、用途の偽装、シェルでの一括占有、多重予約、直接の排他操作をしない。`~/.local/bin/kit-ssd-run status` の `queue` で用途、譲った回数、保護の有無を確認する。割り当ては[複数予約の再現手順](https://github.com/kit0722/kit-tool/blob/dev/guide-audit-01a2b0b5/mac/regression/reports/IPA_PRIORITY.md)で検査する。
- 署名なしの既存経路を1つだけ使う。共通ランナーの引数は `reserve --wait 1800 xcodebuild -project 対象.xcodeproj -scheme 対象 -configuration Release -destination 'generic/platform=iOS' CODE_SIGNING_ALLOWED=NO build` など。xtoolは固定入力の `reserve --wait 1800 xtool dev build -c release --ipa`。自動再送・無断署名・新規ID登録を行わない。実機操作は今回の本人の事前許可、正式main反映は毎回の本人承認が必要。
<!-- KIT-RUNNER-ENTRY:END -->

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

<!-- KIT-MAC-FIXTURES:BEGIN -->
### 共通環境での確認

[検査コードと実行方法](https://github.com/kit0722/kit-tool/tree/dev/auto-regression-01a2b094/mac/regression)を確認し、次をMac miniで実行する。選定した固定版のMac互換検査。作業中の変更や実機、Windows本体の合格には数えない。

```sh
cd "/Volumes/KIT-SSD/KIT-Mini/Projects/Mac-Development/KIT-Regression-01a2b094/kit-tool/mac/regression" || exit 1
./検査.command --stage related --project matome-pi
```

結果は同じ作業域の `../../../results/<実行ID>/結果.md` と `不合格.md` に残る。検査の未実施・不合格で検証用IPAの作成を止めない。
<!-- KIT-MAC-FIXTURES:END -->

<!-- KIT-PARALLEL:BEGIN -->
## 共通ビルド枠と長時間検査

ChatGPT・Codex・Claude・手動担当に共通。Mac miniでは [共通回帰検査の手順](https://github.com/kit0722/kit-tool/tree/dev/auto-regression-01a2b094/mac/regression) と `~/.local/bin/kit-ssd-run` を使う。

- 開始時に無音・常駐、登録KIT-SSD、IPA前提、作業ツリーと固定SHA、他担当の作業を確認する。既存検査を再利用し、不具合の修正・仕様変更と一緒に回帰検査も更新する。
- ビルドとSimulator検査の排他を分ける。共通ランナーが製品、依存先、作業ツリー、キャッシュと証跡の分離を確認後、ビルド枠を解放する。検査と後片付けには専用のSimulator枠を使う。長時間の検査は `sim-test` や対応する共通検査から実行する。耐久・反復の全体をビルド枠で囲まない。
- 並列数はCPU、メモリ、SSDの負荷に応じて共通ランナーが調整する。安全な別ツリーのビルド・検証用IPA作成・承認範囲内の署名更新を妨げない。署名・端末・配布・保存は既存の予約、排他、再送禁止を維持する。
- 競合や資源不足では新規開始だけを待機または未実施とする。分離できない従来の手順は共通ランナーの安全な実行経路を確認する。正常な実行を強制終了せず、ロック削除、独自の並列起動、検査削減をしない。0件・スキップ・件数減少・異常終了は合格にしない。検査結果だけで検証用IPA作成を止めない。
- 実機操作、旧版への復旧、正式mainへの反映は毎回本人承認後に限る。GitHub Actionsは手動のみ。共通手順と機密を除く検査記録を専用ブランチで共有する。
<!-- KIT-PARALLEL:END -->

<!-- KIT-BUILD-SLOTS:BEGIN -->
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
<!-- KIT-BUILD-SLOTS:END -->
