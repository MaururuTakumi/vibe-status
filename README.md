# Vibe Status

**See what your AI agent is doing, where it is stuck, and what happens next.**

Vibe Statusは、複数プロジェクトで動くCodexやClaude CodeなどのAIエージェントが
「いま何をしているか」を1画面で確認するための、ローカルファーストな
ダッシュボードです。

各プロジェクトでSkillを呼ぶと、AIエージェント自身がサブタスク、
進捗、スタック、次の行動、GitHub Issueを人間が読めるYAMLへ記録します。

このリポジトリはPublicで公開されるMITライセンスのソフトウェアです。

## 特徴

- 複数プロジェクトの現在地を1つの画面に集約
- 製品ゴール、達成要件、今回はやらない範囲、現在作業中の要件を1枚の地図で表示
- 画面幅に応じて3列・2列・1列へ変わるレスポンシブ表示
- 専門知識がなくても、現在・目標・不足・次の一歩を追える
- 大きなテーマ、サブタスク、スタック、判断待ちを表示
- GitHub Issueの番号・タイトル・URLを`gh` CLIから取得
- 完了にはテストや変更ファイルなどのevidenceが必要
- YAML更新はロックとatomic renameで保護
- Webサーバーは読み取り専用で`127.0.0.1`だけに公開
- プロジェクト情報と進捗データはローカル端末内に保存

## インストール

必要環境:

- macOSまたはLinuxのPOSIX互換shell
- Node.js 20以上
- Python 3.10以上
- Codex Desktop または Claude Code
- GitHub Issue連携を使う場合のみ、認証済みの`gh` CLI

Windows native環境は未検証です。WindowsではWSLなど、上記のPOSIX環境での
利用を推奨します。

```bash
git clone https://github.com/MaururuTakumi/vibe-status.git
cd vibe-status
./install.sh
```

`./install.sh`は次を自動で行います。

1. Node.jsとPythonのバージョン確認
2. 依存関係とCodex/Claude Code Skillのインストール
3. GitHub Issue連携を使う場合だけ、`gh`ログインを案内
4. ローカルダッシュボードの起動とブラウザ表示
5. Codexで入力する次のコマンドを表示

GitHubログインは任意です。スキップしてもローカルダッシュボードと
進捗追跡はそのまま使えます。OSS版にChatGPTログインは必要ありません。

インストーラーはCodexとClaude Codeの両方へSkillを配置します。初回
インストール後は、Codex Desktopを再起動するか、Claude Codeで新しい
sessionを開始してください。

Skillをインストールしたり、ダッシュボードを開いたりするだけで、会話、
コード、端末操作を常時監視することはありません。進捗が記録されるのは、
追跡を依頼したAIがVibe Statusの`asd start`、`update`、`add-subtask`、
`done`を実行し、同じ端末のローカル記録へ保存したときです。
Skillを呼んでいない別sessionへ追跡が自動で引き継がれることもありません。

別の端末でも、リポジトリを新規cloneして同じ`./install.sh`を実行すれば
利用できます。既存のcloneを更新する場合は、次を実行してください。

```bash
git pull --ff-only
./install.sh
```

CIやブラウザを開きたくない環境では次のように実行できます。

```bash
./install.sh --yes --no-open --no-gh
```

別ポートを使う場合:

```bash
./install.sh --port 7788
```

利用できるオプションは`./install.sh --help`で確認できます。

## 使い方

任意のプロジェクトをCodex DesktopまたはClaude Codeで開き、次のように
呼び出します。

```text
# Codex Desktop
$vibe-status このプロジェクトの作業を追跡して

# Claude Code
/vibe-status このプロジェクトの作業を追跡して
```

引数なしで呼ぶ場合も、Codexでは`$vibe-status`、Claude Codeでは
`/vibe-status`です。現在のプロジェクトを登録してダッシュボードを開きます。
複数プロジェクトで同じ操作をすると、すべてが同じ画面へ集約されます。
同じローカル端末上のCodexとClaude Codeは同じローカルデータを共有します。
端末間の状態同期やhosted syncは、まだ提供していません。

Claude Codeをsafe modeで使っている場合や`--disable-slash-commands`を指定
している場合は、slash commandが利用できません。通常のsessionで起動し、
slash commandを有効にしてから`/vibe-status`を呼んでください。

Skillを使わずCLIから操作することもできます。

```bash
node ./bin/asd.js init --project /path/to/project --name "表示名"

node ./bin/asd.js req set-goal \
  --project /path/to/project \
  --statement "利用者がAI開発の全体像と現在地を理解できる" \
  --origin ai

node ./bin/asd.js req add \
  --project /path/to/project \
  --title "全体ゴールから現在の作業までを確認できる" \
  --scope in \
  --origin ai

# 人間が内容を明示承認した後にだけ、AI下書き作成とは分けて実行
node ./bin/asd.js req set-goal \
  --project /path/to/project \
  --statement "利用者がAI開発の全体像と現在地を理解できる" \
  --origin ai \
  --approved-by "takumi"

node ./bin/asd.js req approve R1 \
  --project /path/to/project \
  --by "takumi"

node ./bin/asd.js req add \
  --project /path/to/project \
  --title "別端末へ状態を同期する" \
  --scope out \
  --out-reason "まず同じ端末で理解できる体験を確かめるため" \
  --origin human

node ./bin/asd.js start \
  --project /path/to/project \
  --title "Realtime sync" \
  --plain-title "画面をリアルタイム更新する" \
  --theme "Realtime" \
  --issue OWNER/REPO#123 \
  --plain-current-state "画面は更新し直さないと新しい状態が見えない" \
  --plain-target-state "画面を開いたまま新しい状態が見える" \
  --plain-gap "状態変更を画面へ届ける仕組みがない" \
  --requirement R1 \
  --subtask "Define state|状態形式を決める" \
  --subtask-gap-step "画面へ届ける情報を決める" \
  --subtask "Build UI|画面を作る" \
  --subtask-gap-step "決めた情報を画面に表示する"

node ./bin/asd.js serve
```

ダッシュボードは
[http://127.0.0.1:7787](http://127.0.0.1:7787)
で開きます。登録プロジェクトがまだない場合は、最初に実行する
`$vibe-status`コマンドが画面上に表示されます。
Skillの`stop`は、ローカルサーバーのhealth応答に含まれるサービス識別子と
プロセスIDが保存済みPIDと一致した場合にだけ、そのプロセスを停止します。
本人確認できないサーバーにはシグナルを送りません。旧バージョンの
`{status: "ok"}`だけのhealth応答は到達可能と判断して重複起動を避けますが、
未検証として表示し、PIDファイルは変更しません。新バージョンのサーバーを
再利用する場合は、確認できたプロセスIDでPIDファイルを補修します。

### 画面に進捗が反映される条件

ダッシュボードは、通常10秒ごとに同じ端末のローカル記録を読み直します。
これは会話やコードを監視する仕組みではありません。追跡中のAIが
`asd start`、`update`、`add-subtask`、`done`で記録を保存した後に、
次の読み直しが成功すると画面へ反映されます。

そのため「常に10秒以内に進捗が変わる」という保証ではありません。AIが
sleep中、background作業中、停止中、エラー中の場合は新しい記録自体が
保存されません。ローカルサーバーが停止している場合や読み直しに失敗した
場合も反映されません。別端末との同期はなく、Skillを呼んでいない別session
が以前の追跡を自動で継続することもありません。

### 製品ゴールと要件の地図

Skillへ作業の追跡を頼む場合、製品地図は必須です。ダッシュボードを開くだけで
作業を追跡しない場合のみ、地図を作らずに利用できます。地図がまだない場合は、
AIが依頼文をもとに製品ゴールと最低1件の「できるようにすること」を下書きしてから
taskを開始します。

製品地図は、変化し続けるtaskの外側に、安定した製品ゴールと
「できるようにすること」「今回はやらないこと」を記録できます。要件は
`R1`のようなIDでtaskへ関連付けます。新しいtaskは、利用者価値を表す
`scope: in`の要件1件をprimary requirementとして必ず関連付けます。以前の
バージョンで作られた未関連taskは引き続き読めますが、新しい未関連taskは
作りません。要件の進捗は関連taskから導出され、別の完了率を手入力しません。

製品ゴールは「誰が何をできるようになるか」、`scope: in`は利用者が使える・
観測できる成果、`scope: out`は今回提供しない成果とその理由として書きます。
ファイル変更、ライブラリ、migrationなどの技術手段はtaskやsubtaskへ記録します。

AIが依頼文から追加した要件は「AI下書き・未承認」と表示されます。
`asd req approve R1 --by "名前"`は、人間から明示的な承認指示があったことを
AI下書き作成とは分けて申告記録するコマンドです。`origin: human`は著者を表す
だけで承認ではなく、承認も独立した検証済み状態を意味しません。承認済みの
製品ゴール、要件タイトルやスコープ、`scope: out`の理由を変更すると承認記録が
外れ、再承認が必要になります。要件は削除せず、今回は扱わないものを理由つきの
`scope: out`へ移します。

合意済み範囲を広げる必要が出た場合、AIは新しいcapabilityを下書きし、
`decision_requested`を記録してtaskを`waiting_human`にします。人間の判断前に
拡張部分へ着手しません。作業前の30秒5問gateでは、
「製品ゴールの利用者価値／taskのprimary requirementと承認・AI下書き状態／
今回はやらないこと、その理由と承認・AI下書き状態／現在と不足／
次の一歩が不足を埋める理由」を地図とtaskから説明できるか確認します。

## 保存場所

各プロジェクト:

```text
.agent-status/
├── project.yaml
├── requirements.yaml
└── tasks/
    └── <task-id>.yaml
```

共通レジストリ:

```text
~/.codex/agent-dashboard/projects.yaml
```

Claude Codeだけを使う場合でも、既定の共通レジストリは
`~/.codex/agent-dashboard`です。`ASD_HOME`を設定すると保存場所を変更できます。

Gitリポジトリでは、`asd init`がローカルのGit excludeへ
`.agent-status/`を追加します。追跡対象の`.gitignore`は変更しません。

## アンインストールとバックアップ

インストーラーが既存Skillを更新する際は、次の場所へ日時つきで退避します。

```text
${XDG_CACHE_HOME:-$HOME/.cache}/vibe-status/skill-backups/codex/
${XDG_CACHE_HOME:-$HOME/.cache}/vibe-status/skill-backups/claude/
```

Skillを削除するには、必要なバックアップを確認してから以下を実行します。

```bash
rm -rf "${CODEX_HOME:-$HOME/.codex}/skills/vibe-status"
rm -rf "${CLAUDE_HOME:-$HOME/.claude}/skills/vibe-status"
```

ダッシュボードの状態を残す場合は、削除前に各プロジェクトの
`.agent-status/`と、共通レジストリ（既定では`~/.codex/agent-dashboard/`）を
バックアップしてください。

## プライバシー

ダッシュボードはローカルホストにだけバインドされます。
Sites、外部API、分析サービスへプロジェクト情報を送信しません。

作者が使用している本人限定ChatGPT Sitesランチャーは、認証入口として
ローカルURLへ転送するだけのオプション構成です。OSS本体の利用には
必要ありません。

進捗YAMLへ秘密情報、認証情報、患者情報、個人情報、巨大なログを
書かないでください。

## 開発

```bash
npm install
npm test
npm audit --omit=dev
```

エージェント向けの運用ルール例は
[`templates/AGENTS-snippet.md`](templates/AGENTS-snippet.md)にあります。

## License

[MIT](LICENSE)
