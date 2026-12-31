# php-htmx

HTMLの中に書いたPHPを、ブラウザの中で動かします。サーバーは要りません。

```html
<form hx-post="hello.php" hx-target="#out">
  <input name="name" value="世界"> <button>送信</button>
</form>
<p id="out"></p>

<script type="text/x-php" data-file="hello.php">
こんにちは、<?= htmlspecialchars($_POST['name']) ?>さん
</script>

<script crossorigin src="https://uniras.github.io/in_browser_php/php-htmx.js"></script>
<script crossorigin src="https://unpkg.com/htmx.org@4"></script>
```

## 置き方

必要なのは `php-htmx.js` だけです（見本のゲームは `js-island.js` も使います）。GitHub Pagesなど、ブラウザから読める場所に置いてください。
`example/` の見本は、このフォルダのままHTMLを直接開いても動きます。

## 書き方

- `data-file` の名前がそのまま `hx-get` / `hx-post` などの宛先になります。書いていない名前宛ての通信は普通に外へ出ます。
- `<script>` の `crossorigin` は付けたままにしてください。StackBlitzのように制限の厳しい環境では、これがないと読み込みが止められます。
- `data-file` 同士は `require 'db.php';` で読み込めます。
- PHPを別ファイルに出すなら `<script type="text/x-php" src="memos.php"></script>` と書きます。名前はファイル名と同じになり、変えたいときだけ `data-file` を付けます。`require` で読むファイルも1行ずつ書いてください。中に書いたものと混ぜられます。
  - `file://` で直接開いたページと、PHPが動くサーバーの上では使えません（ソースを読み取れないため）。
  - 外に出したPHPは、URLを知っていれば誰でも中身を読めます。
- PHPの中で `</script>` を出力したいときは `<\/script>` と書きます。
- SQLite（PDO）と mbstring が使えます。DBは `new PDO('sqlite:' . __DIR__ . '/data/app.db')` のように開きます。
- PHPが書いたファイルはブラウザに保存され、次に開いたときも残ります（OPFS → IndexedDB → localStorage → メモリの順に、使えるものを使用）。
- 保存データはページのURLごとに別です。プレビューのURLが毎回変わるサービスでは `<script crossorigin src="…/php-htmx.js" data-app="memo">` と名前を付けると、同じドメインの間は引き継がれます。
- `data-file` が見つからない `.php` への通信に開発サーバーが `index.html` を返してきた場合は、404として扱います（ページの入れ子を防ぐため）。
- PHPのエラーは開発者ツールのコンソールに出ます。
- JSからは `phpFetch("hello.php")`、`phpHtmx.export()`（保存データを取り出す）、`phpHtmx.reset()`（消して読み込み直す）が使えます。

## できないこと

- ファイルのアップロード、セッション、PHPから外部への通信
- ソースを隠すこと。PHPもデータも見ている人の手元にあるので、パスワードなどは書かないでください。

## 見本（example/）

- `hello.html` 最小の例（見た目の指定なし）
- `memo.html` SQLiteのメモ
- `game.html` 丸をたたくゲーム（Canvasをそのまま使用）
- `himori.html` 『灯守り』。Phaser 4の見下ろし型アクション。戦いはPhaser、火種・強化・行き先・記録はPHP
- `chiyotsumi.html` 『千代つみ』。Phaser 4の落ち物パズル。決まりは `Stack` クラスだけで書き、遊び方・着せ替え・設定・記録はPHP

`hello.html` 以外の見た目には [Oat](https://oat.ink/) を使っています。ボタンや入力欄、`<dialog>` は普通のHTMLのまま整うので、PHPが返すHTMLにもクラスはほとんど要りません。色は `:root` の `--primary` や `--background` などを書き換えて変えます。読み込んでいるのはCSSだけで、OatのJSは使っていません。php-htmx.js には関係ないので、別のCSSに替えても動きます。

## js-island.js（なくても動きます）

ゲームの画面やグラフ、手書き欄のような「JSで細かく動く部分」を、ページのほかの部分から切り離して置くためのタグです。php-htmx.js とは独立していて、片方だけでも使えます。

HTMLには置き場所だけを書きます。

```html
<js-island id="clock" data-size="24"></js-island>
```

処理は別の場所に書きます。`<head>` の `<script>` でも、別の `.js` ファイルでも構いません。

```html
<script crossorigin src="https://uniras.github.io/in_browser_php/js-island.js"></script>
<script>
island("#clock", (root, host) => {
  root.textContent = new Date().toLocaleTimeString();
  host.use("size", 16, v => { root.style.fontSize = v + "px"; });    // 外から値を受け取る
  root.onclick = () => host.emit("clock:tap", {at: Date.now()});     // 外へ知らせる
});
</script>
```

`island()` は `js-island.js` より後ろに書いてください。詳しくは `js-island.js` の先頭と、見本の `example/game.html` にあります。

## PHP本体について

最初の通信のときに、[php-wasm](https://github.com/seanmorris/php-wasm) をjsDelivrから読み込みます。
`php-wasm@0` の最新版を自動で使います。PHPは8.5で、`<script crossorigin src="…/php-htmx.js" data-php="8.4">` のように変えられます。
