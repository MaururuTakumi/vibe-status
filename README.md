# Vibe Status

**See what your AI agent is doing, where it is stuck, and what happens next.**

Vibe Statusは、複数プロジェクトで動くCodexなどのAIエージェントが
「いま何をしているか」を1画面で確認するための、ローカルファーストな
ダッシュボードです。

各プロジェクトで `$vibe-status` を呼ぶと、Codex自身がサブタスク、
進捗、スタック、次の行動、GitHub Issueを人間が読めるYAMLへ記録します。

## 特徴

- 複数プロジェクトの現在地を1つの画面に集約
- 大きなテーマ、サブタスク、スタック、判断待ちを表示
- GitHub Issueの番号・タイトル・URLを`gh` CLIから取得
- 完了にはテストや変更ファイルなどのevidenceが必要
- YAML更新はロックとatomic renameで保護
- Webサーバーは読み取り専用で`127.0.0.1`だけに公開
- プロジェクト情報と進捗データはMac内に保存

## インストール

必要環境:

- Node.js 20以上
- Python 3.10以上
- Codex Desktop
- GitHub Issue連携を使う場合のみ、認証済みの`gh` CLI

```bash
git clone https://github.com/MaururuTakumi/vibe-status.git
cd vibe-status
./install.sh
```

`./install.sh`は次を自動で行います。

1. Node.jsとPythonのバージョン確認
2. 依存関係とCodex Skillのインストール
3. GitHub Issue連携を使う場合だけ、`gh`ログインを案内
4. ローカルダッシュボードの起動とブラウザ表示
5. Codexで入力する次のコマンドを表示

GitHubログインは任意です。スキップしてもローカルダッシュボードと
進捗追跡はそのまま使えます。OSS版にChatGPTログインは必要ありません。

初回インストール後、Codex DesktopでSkillが候補に出ない場合は
Codexを一度再起動してください。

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

任意のプロジェクトをCodexで開き、次のように呼び出します。

```text
$vibe-status このプロジェクトの作業を追跡して
```

`$vibe-status`だけなら、現在のプロジェクトを登録してダッシュボードを
開きます。複数プロジェクトで同じ操作をすると、すべてが同じ画面へ
集約されます。

Skillを使わずCLIから操作することもできます。

```bash
node ./bin/asd.js init --project /path/to/project --name "表示名"

node ./bin/asd.js start \
  --project /path/to/project \
  --title "Realtime sync" \
  --plain-title "画面をリアルタイム更新する" \
  --theme "Realtime" \
  --issue OWNER/REPO#123 \
  --subtask "Define state|状態形式を決める" \
  --subtask "Build UI|画面を作る"

node ./bin/asd.js serve
```

ダッシュボードは
[http://127.0.0.1:7787](http://127.0.0.1:7787)
で開きます。登録プロジェクトがまだない場合は、最初に実行する
`$vibe-status`コマンドが画面上に表示されます。画面は10秒ごとに
状態を読み直します。

## 保存場所

各プロジェクト:

```text
.agent-status/
├── project.yaml
└── tasks/
    └── <task-id>.yaml
```

共通レジストリ:

```text
~/.codex/agent-dashboard/projects.yaml
```

Gitリポジトリでは、`asd init`がローカルのGit excludeへ
`.agent-status/`を追加します。追跡対象の`.gitignore`は変更しません。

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
