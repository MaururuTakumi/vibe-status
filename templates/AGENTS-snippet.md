## Agent work status

このプロジェクトでは `.agent-status/` を人間とエージェントの共通状態として使用する。

- 作業開始前に `asd list` で現在状態を読む。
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
- 状態ファイルには秘密情報、生ログ、不要な個人情報、思考過程を記録しない。
- セッション終了前に`--note`と`--next`を更新する。
- `--plain-next`には「次に何をするか」と「それで差分の何が埋まるか」を1文で書く。
  `current_subtask`から理由を推測しない。並行作業では現在工程と次の行動が異なることがある。
- 状態の4要素（現在・目標・差分・次の作業プロセス）が形式上そろっても、人間の理解は別である。
  人間または独立reviewerに30秒で「今は何が真実か／目標の具体状態は何か／何が不足か／次の一歩はなぜ差分を埋めるか」を確認する。AI自己点検は理解の証明にしない。
- subtaskのstate変更時は同じ`asd update`で`--plain-current-state`と`--plain-gap`も更新する。
  titleまたはactivity変更時は`--plain-gap-step`も更新する。省略時、古い差分説明は失効する。
- 進捗率を自己申告しない。完了サブタスク数からダッシュボードが計算する。
- Fableは状態ファイルを書かない。Fableの設計案をCodexが検証して反映する。
