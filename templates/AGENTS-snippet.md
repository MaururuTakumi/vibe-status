## Agent work status

このプロジェクトでは `.agent-status/` を人間とエージェントの共通状態として使用する。

- 作業開始前に `asd list` で現在状態を読む。
- Skillで作業を追跡する場合、製品地図は必須。ダッシュボードを開くだけで追跡しない場合のみ例外とする。
  作業開始前に`asd req list --json`で製品ゴール・要件・スコープ外を読む。
  地図がなければ、`asd start`より先にAI下書きの製品ゴールと`scope: in`のcapabilityを
  最低1件作る。既存のunlinked taskは読み取り互換のため表示してよいが、新規作成しない。
- 新しいtaskは利用者価値を表す`scope: in`の要件1件をprimary requirementとして選び、
  `--requirement R番号`を必ず付ける。
  該当要件がなければ、作業を黙って広げず`asd req add --origin ai`でAI下書きを作り、
  `decision_requested`を記録して`waiting_human`にし、人間の判断まで拡張部分へ着手しない。
  存在しないIDを推測しない。
- 製品地図は利用者価値で書く。goalは「誰が何をできるようになるか」を1文で、
  `scope: in`はgoalに必要で利用者が使える・観測できるcapabilityを1件1成果で、
  `scope: out`は今回提供しないcapabilityと利用者・製品上の具体的理由を書く。
  ファイル、framework、migration、libraryなどの技術手段はtask/subtaskへ書く。
- 要件の人間承認は、明示的な人間の指示があった場合だけ`asd req approve R番号 --by 名前`
  でAI下書き作成とは分けて申告記録する。`origin: human`は著者情報であり承認ではない。
  AIの計画や沈黙を承認とみなさない。承認は検証済みを意味しない。
- 要件を削除しない。今回やらないものは理由つきで`scope: out`へ移す。
  承認済みの製品goal statement、要件title/scope、out要件の理由を変えると承認記録が
  外れるため、再承認を求める。
- 新しい作業テーマは `asd start` で作成する。その際 `--goal`（完了時に何ができるか）、
  `--why-now`（なぜ今必要か）、`--user-impact`（利用者への影響）を平易な日本語1文ずつで渡す。
  原則として `--plain-current-state`（観測できる現在）、`--plain-target-state`（完了時の具体的状態）、
  `--plain-gap`（まだ不足する条件）も渡し、各top-level `--subtask`には同じ順番の
  `--subtask-gap-step`（この一歩が差分のどこを埋めるか）を渡す。
- サブタスクへ着手するとき、完了するとき、スタックしたとき、人間判断待ちになったとき、再開するときに `asd update` を実行する。
- `plain_title`、`activity`、`deliverable` には、対象ファイルや生成物が分かる具体的な成果物名を使う。
  1つの作業が独立して検証できる2つ以上の作業へ分かれた場合だけ、`asd add-subtask` で子を追加する。
  階層は必要な深さまで使えるが、読みやすい2〜4階層を優先する。例:
  `asd add-subtask TASK_ID --parent s1 --title "src/model.js validation"
  --plain-title "src/model.jsの階層検証" --activity "親参照と循環の検証を追加"
  --deliverable "src/model.js"`。
- `--technology` はリポジトリ、設定ファイル、または直接の根拠で実際の利用を確認できた技術だけを記録する。
  使用技術・活動・成果物・結果はいずれもAI報告として扱う。
- 各 `asd update` には `--event-type`、`--event-summary`、`--event-actor` を付け、
  何が変化したかを平易な日本語で記録する。判断イベントには `--event-reason`と
  `--event-impact` も付ける。同じ更新のretryには同じ `--event-id` を再利用する。
  5分以内の重複抑制はダッシュボード側が行うため、Codexが時間窓を管理する必要はない。
- スタックした場合、追加試行を続ける前に `--lifecycle stuck --stuck-reason` を記録する。
- `done`にするサブタスクには、テスト結果、コミット、変更ファイルなどの`--evidence`を最低1件付ける。
- 子または詳細サブタスクを`done`にするときは、具体的な`--result`と直接の`--evidence`を同じ更新で記録する。
- `done`と従来形式の`--evidence`はAIの作業完了報告であり、独立した検証済み状態ではない。
- taskと要件の状態ファイルには秘密情報、生ログ、不要な個人情報、思考過程を記録しない。
- セッション終了前に`--note`と`--next`を更新する。
- `--plain-next`には「次に何をするか」と「それで差分の何が埋まるか」を1文で書く。
  `current_subtask`から理由を推測しない。並行作業では現在工程と次の行動が異なることがある。
- 作業開始前の30秒5問gateとして、人間または独立reviewerが
  「製品goalの利用者価値は何か／このtaskのprimary requirementと承認・AI下書き状態は何か／
  今回は何がscope外で、その理由と承認・AI下書き状態は何か／今は何が真実で何が不足か／
  次の一歩はなぜ不足を埋めるか」を答えられるか確認する。
  答えられなければ地図・task記録を先に直す。AI自己点検は理解の証明にしない。
- subtaskのstate変更時は同じ`asd update`で`--plain-current-state`と`--plain-gap`も更新する。
  titleまたはactivity変更時は`--plain-gap-step`も更新する。省略時、古い差分説明は失効する。
- 進捗率を自己申告しない。完了サブタスク数からダッシュボードが計算する。
- Fableは状態ファイルを書かない。Fableの設計案をCodexが検証して反映する。
