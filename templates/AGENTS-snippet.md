## Agent work status

このプロジェクトでは `.agent-status/` を人間とエージェントの共通状態として使用する。

- 作業開始前に `asd list` で現在状態を読む。
- 新しい作業テーマは `asd start` で作成する。その際 `--goal`（完了時に何ができるか）、
  `--why-now`（なぜ今必要か）、`--user-impact`（利用者への影響）を平易な日本語1文ずつで渡す。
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
- 進捗率を自己申告しない。完了サブタスク数からダッシュボードが計算する。
- Fableは状態ファイルを書かない。Fableの設計案をCodexが検証して反映する。
