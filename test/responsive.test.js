import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const repositoryRoot = path.resolve(import.meta.dirname, "..");

async function read(relativePath) {
  return fs.readFile(path.join(repositoryRoot, relativePath), "utf8");
}

test("dashboard uses available main width and container-based responsive grids", async () => {
  const css = await read("public/styles.css");

  assert.match(
    css,
    /\.main\s*{[\s\S]*?width: 100%;[\s\S]*?min-width: 0;[\s\S]*?padding-inline: clamp\(24px, 2\.25vw, 42px\);[\s\S]*?container: main \/ inline-size;/,
  );
  assert.doesNotMatch(css, /max-width:\s*1260px/);
  assert.match(
    css,
    /\.task-grid-single\s*{[\s\S]*?width: 100%;[\s\S]*?grid-template-columns: minmax\(0, 1fr\);/,
  );
  assert.match(
    css,
    /\.task-grid,\s*\.project-grid\s*{[\s\S]*?grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/,
  );
  assert.match(
    css,
    /@container main \(min-width: 1320px\)\s*{[\s\S]*?grid-template-columns: repeat\(3, minmax\(0, 1fr\)\);/,
  );
  assert.match(
    css,
    /@container main \(max-width: 800px\)\s*{[\s\S]*?\.state-transition-flow[\s\S]*?grid-template-columns: minmax\(0, 1fr\);/,
  );
  assert.match(css, /\.topbar > \*,[\s\S]*?min-width: 0;/);
  assert.match(css, /h1,[\s\S]*?\.card-footer span\s*{[\s\S]*?overflow-wrap: anywhere;/);
  assert.doesNotMatch(css, /body\s*{[\s\S]*?overflow-x:\s*hidden;/);
});

test("dashboard explains local polling without implying a live AI connection", async () => {
  const [app, html] = await Promise.all([
    read("public/app.js"),
    read("public/index.html"),
  ]);

  assert.match(app, /const REFRESH_INTERVAL_MS = 10_000;/);
  assert.match(app, /setInterval\(refresh, REFRESH_INTERVAL_MS\);/);
  assert.match(app, /秒ごとにローカル記録を確認します/);
  assert.match(app, /追跡中のAIがVibe Statusへ記録したときだけ変わります/);
  assert.match(app, /AIや会話へ常時接続せず/);
  assert.match(app, /会話・コード・端末を自動監視しません/);
  assert.match(app, /別端末とは同期しません/);
  assert.match(app, /ローカル記録を取得済み/);
  assert.match(app, /ローカル記録の取得エラー/);
  assert.doesNotMatch(app, /textContent = "接続中"/);
  assert.match(html, /id="refresh-explanation"/);
  assert.match(html, /ローカル記録を確認中/);
});

test("README and Skill state the exact conditions for progress updates", async () => {
  const [readme, skill] = await Promise.all([
    read("README.md"),
    read("skills/vibe-status/SKILL.md"),
  ]);

  for (const document of [readme, skill]) {
    assert.match(document, /start/);
    assert.match(document, /update/);
    assert.match(document, /add-subtask/);
    assert.match(document, /done/);
    assert.match(document, /10 seconds|10秒/);
    assert.match(document, /sleep|sleeping/);
    assert.match(document, /background/);
    assert.match(document, /stopped|停止/);
    assert.match(document, /error|エラー/);
    assert.match(document, /cross-device|別端末/);
    assert.match(document, /separate session|別session/);
  }
  assert.match(readme, /会話、\nコード、端末操作を常時監視することはありません/);
  assert.match(skill, /does not continuously monitor\nthe conversation, code, or terminal/);
});
