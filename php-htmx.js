// php-htmx: HTMLの中に書いたPHPを、ブラウザの中で動かす
//   <script crossorigin src="https://uniras.github.io/in_browser_php/php-htmx.js"></script>
//   <script type="text/x-php" data-file="hello.php"><?= "こんにちは" ?></script>
//   <button hx-get="hello.php">押す</button>
// PHPを別ファイルにするなら <script type="text/x-php" src="hello.php"></script>
// data-file に書いた名前宛ての htmx 4 の通信だけを引き受け、それ以外はそのまま通す。
(() => {
  // type="module" や import で読まれると currentScript が無いので、タグを探す
  const me = document.currentScript ?? document.querySelector('script[src*="php-htmx.js"]') ?? document.createElement("script");
  if (window.phpHtmx) return;
  const TIMEOUT = 30000;
  const RAW = window.fetch.bind(window);
  const emit = (name, detail) => document.dispatchEvent(new CustomEvent(name, {detail}));

  // プレビューが blob: で開かれていると相対URLが使えないので、仮の基準を置く
  try { new URL("x", document.baseURI); } catch {
    const b = document.createElement("base"); b.href = "http://localhost/"; document.head.prepend(b);
  }

  // ---- HTMLに書かれたファイルを集める ------------------------------------
  //   PHPから見ると、どれも /project/public/ に置いてあるように見える（require も使える）
  //   src="memos.php" と書けば中身を外のファイルから読む。data-file を省くとファイル名がそのまま名前になる
  const blocks = () => {
    const found = {};
    for (const el of document.querySelectorAll('script[type^="text/"][data-file], script[type="text/x-php"][src]')) {
      if (el.type === "text/javascript") continue;
      const src = el.getAttribute("src"), name = el.dataset.file || (/^([a-z]+:)?\/\//i.test(src) ? new URL(src, document.baseURI).pathname.split("/").pop() : src.split(/[?#]/)[0]);
      found["public/" + name.replace(/^\.?\//, "")] = el;
    }
    return found;
  };
  const loaded = new Map();                      // 外のファイル: 1ページにつき1回だけ読む
  function loadSrc(src) {
    const url = new URL(src, document.baseURI).href;
    if (!loaded.has(url)) loaded.set(url, (async () => {
      let why;
      try {
        const res = await RAW(url, {cache: "no-cache"}), text = await res.text();
        if (!res.ok) why = "HTTP " + res.status;
        // 無いファイルの代わりに index.html が返る場合や、サーバーがPHPを実行してしまった場合
        else if (/<script[^>]+text\/x-php/i.test(text) || (!text.includes("<?") && (res.headers.get("content-type") ?? "").includes("html"))) why = "PHPのソースではないものが返ってきました";
        else return text;
      } catch (e) { why = location.protocol === "file:" ? "file:// では外のファイルを読めません。HTMLの中に書いてください" : e.message; }
      loaded.delete(url);
      console.error(`PHP: ${src} を読めません（${why}）`);
      return null;
    })());
    return loaded.get(url);
  }
  async function readSources() {
    const files = {};
    await Promise.all(Object.entries(blocks()).map(async ([name, el]) => {
      const src = el.getAttribute("src");
      // 中に書いた場合は先頭の改行を消す（<?php の前に空白が出力されると header() が使えない）。</script> は <\/script> と書く
      const text = src ? await loadSrc(src) : el.textContent.replace(/^\s+/, "").replace(/<\\\/script/gi, "</script");
      if (text !== null) files[name] = new TextEncoder().encode(text);
    }));
    return files;
  }
  const toPath = u => {                          // URL → ブロックの名前。該当がなければ null
    const dir = new URL(".", document.baseURI);
    if (u.host !== dir.host || u.protocol !== dir.protocol || !u.pathname.startsWith(dir.pathname)) return null;
    const path = "public/" + decodeURIComponent(u.pathname.slice(dir.pathname.length));
    return /\.php$/i.test(path) && blocks()[path] ? path : null;
  };

  // ---- 保存先: 上から順に試し、最初に読み書きできた場所を使う ------------
  const KEY = "php-htmx:" + (me.dataset.app || location.pathname || "page");
  const dbReq = r => new Promise((ok, ng) => { r.onsuccess = () => ok(r.result); r.onerror = () => ng(r.error); });
  const b64 = {
    enc(u8) { let s = ""; for (let i = 0; i < u8.length; i += 32768) s += String.fromCharCode(...u8.subarray(i, i + 32768)); return btoa(s); },
    dec(s) { return Uint8Array.from(atob(s), c => c.charCodeAt(0)); },
  };
  function pack(files) {
    const names = Object.keys(files);
    const head = new TextEncoder().encode(JSON.stringify({savedAt: Date.now(), files: names.map(n => [n, files[n].length])}));
    const u8 = new Uint8Array(4 + head.length + names.reduce((a, n) => a + files[n].length, 0));
    new DataView(u8.buffer).setUint32(0, head.length); u8.set(head, 4);
    let p = 4 + head.length;
    for (const n of names) { u8.set(files[n], p); p += files[n].length; }
    return u8;
  }
  function unpack(u8) {
    const len = new DataView(u8.buffer, u8.byteOffset).getUint32(0);
    const head = JSON.parse(new TextDecoder().decode(u8.subarray(4, 4 + len)));
    let p = 4 + len; const files = {};
    for (const [n, size] of head.files) { files[n] = u8.slice(p, p + size); p += size; }
    return {savedAt: head.savedAt, files};
  }
  const fsName = k => encodeURIComponent(k);
  const backends = [
    {name: "OPFS",
      async read(k) {
        const d = await navigator.storage.getDirectory();
        try { return new Uint8Array(await (await (await d.getFileHandle(fsName(k))).getFile()).arrayBuffer()); }
        catch (e) { if (e.name === "NotFoundError") return null; throw e; }
      },
      async write(k, u8) {
        const w = await (await (await navigator.storage.getDirectory()).getFileHandle(fsName(k), {create: true})).createWritable();
        await w.write(u8); await w.close();
      },
      async remove(k) { try { await (await navigator.storage.getDirectory()).removeEntry(fsName(k)); } catch (e) { if (e.name !== "NotFoundError") throw e; } }},
    {name: "IndexedDB",
      async tx(mode, f) {
        if (!this.db) { const r = indexedDB.open("php-htmx", 1); r.onupgradeneeded = () => r.result.createObjectStore("s"); this.db = await dbReq(r); }
        const t = this.db.transaction("s", mode), r = f(t.objectStore("s"));
        return new Promise((ok, ng) => { t.oncomplete = () => ok(r.result); t.onabort = t.onerror = () => ng(t.error || r.error); });
      },
      async read(k) { return (await this.tx("readonly", s => s.get(k))) ?? null; },
      async write(k, u8) { await this.tx("readwrite", s => s.put(u8, k)); },
      async remove(k) { await this.tx("readwrite", s => s.delete(k)); }},
    {name: "localStorage",
      async read(k) { const s = localStorage.getItem(k); return s === null ? null : b64.dec(s); },
      async write(k, u8) { localStorage.setItem(k, b64.enc(u8)); },
      async remove(k) { localStorage.removeItem(k); }},
    {name: "メモリ", volatile: true, async read() { return null; }, async write() {}, async remove() {}},
  ];
  const limit = (p, ms) => Promise.race([p, new Promise((_, ng) => setTimeout(() => ng(new Error("応答なし")), ms))]);
  const store = {
    current: null,
    async open() {
      let best = null;
      for (const b of backends) {
        try {
          await limit((async () => {
            await b.write(KEY + ".probe", new Uint8Array([1, 2, 3]));
            if (!b.volatile && (await b.read(KEY + ".probe"))?.length !== 3) throw new Error("読み戻せません");
            await b.remove(KEY + ".probe");
          })(), 3000);
          b.ok = true;
        } catch { b.ok = false; continue; }
        this.current ??= b;
        try {
          const raw = await b.read(KEY);
          if (raw) { const s = unpack(raw); if (!best || s.savedAt > best.savedAt) best = s; }
        } catch {}
      }
      return best?.files ?? {};
    },
    async save(files) {
      const u8 = pack(files);
      for (const b of backends.slice(backends.indexOf(this.current))) {
        if (!b.ok) continue;
        try { await b.write(KEY, u8); this.current = b; return; } catch { b.ok = false; }
      }
    },
    async clear() { for (const b of backends) if (b.ok) try { await b.remove(KEY); } catch {} },
  };

  // ---- PHP本体はCDNから読む（php-wasm） ----------------------------------
  const CDN = "https://cdn.jsdelivr.net/npm/", PHP = me.dataset.php || "8.5";
  let worker, useWorker = true, cdn, files, pending = null, ready = null, version = "", queue = Promise.resolve();
  async function locate() {                       // 本体と拡張の版がずれないよう、最初に1つに決める
    const res = await RAW(CDN + "php-wasm@0/package.json");
    if (!res.ok) throw new Error("php-wasm を読み込めません (" + res.status + ")");
    const v = "@" + (await res.json()).version + "/", url = (pkg, names) => names.map(n => [n, CDN + pkg + v + n]);
    const extensions = [`php${PHP}-sqlite.so`, `php${PHP}-pdo-sqlite.so`, `php${PHP}-mbstring.so`];
    return {main: CDN + "php-wasm" + v + `php${PHP}-web.mjs`, extensions, libs: Object.fromEntries([
      ...url("php-wasm-sqlite", ["libsqlite3.so", ...extensions.slice(0, 2)]), ...url("php-wasm-mbstring", ["libonig.so", extensions[2]])])};
  }
  function localWorker() {                        // Workerが禁止された環境用
    const w = {terminate() { w.onmessage = () => {}; }, postMessage: d => { run(d); }};
    const run = engine(data => w.onmessage({data}), u => import(/* @vite-ignore */ u));
    return w;
  }

  // ---- PHPを動かす側（ふだんはWorkerの中。1リクエスト = PHPの1実行） ----
  function engine(post, load) {
    let php, out = [], err = [], given = {};   // given: ページから渡されたソース（保存対象外）
    const ROOT = "/project", dec = new TextDecoder();
    const text = a => dec.decode(new Uint8Array(a));
    const call = (fn, ret, arg) => arg === undefined
      ? php.ccall(fn, ret, [], [], {async: true})
      : php.ccall(fn, ret, ["string"], [arg], {async: true});

    function put(path, bytes) {
      php.FS.mkdirTree(path.slice(0, path.lastIndexOf("/")));
      php.FS.writeFile(path, bytes);
    }
    // ソース以外で /project にあるファイル = PHPが作ったデータ
    function walk(dir = ROOT, files = {}) {
      for (const n of php.FS.readdir(dir)) {
        if (n === "." || n === ".." || /-(journal|wal|shm)$/.test(n)) continue;
        const p = dir + "/" + n, name = p.slice(ROOT.length + 1);
        if (php.FS.isDir(php.FS.stat(p).mode)) walk(p, files);
        else {
          const b = php.FS.readFile(p);
          if (!given[name] || !same(b, given[name])) files[name] = b;
        }
      }
      return files;
    }
    const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
    function clear(dir) {
      for (const n of php.FS.readdir(dir)) {
        if (n === "." || n === "..") continue;
        const p = dir + "/" + n;
        if (php.FS.isDir(php.FS.stat(p).mode)) { clear(p); php.FS.rmdir(p); } else php.FS.unlink(p);
      }
    }
    function restore(sources, files) {
      php.FS.chdir("/");
      clear(ROOT);
      given = sources;
      for (const [n, b] of Object.entries({...sources, ...files})) put(ROOT + "/" + n, b);
      php.FS.mkdirTree(ROOT + "/public"); php.FS.mkdirTree(ROOT + "/data"); php.FS.mkdirTree(ROOT + "/public/data");
    }
    function signature(files) {
      return Object.entries(files).map(([n, b]) => {
        let h = 2166136261;
        for (let i = 0; i < b.length; i++) h = Math.imul(h ^ b[i], 16777619);
        return n + ":" + b.length + ":" + h;
      }).sort().join("|");
    }
    const PRELUDE = `(function () {
      $q = json_decode(file_get_contents('/tmp/req.json'), true);
      parse_str($q['query'], $_GET); parse_str($q['form'], $_POST);
      $_REQUEST = $_POST + $_GET; $_COOKIE = $_FILES = [];
      foreach ($q['server'] as $k => $v) $_SERVER[$k] = $v;
      // exit 後でも必ず呼ばれるデストラクタで、ステータスとヘッダーを書き出す
      $GLOBALS['__response'] = new class {
        function __destruct() {
          file_put_contents('/tmp/res.json', json_encode(['status' => http_response_code() ?: 200, 'headers' => headers_list()], JSON_INVALID_UTF8_SUBSTITUTE));
        }
      };
    })();`;

    return async data => {
      try {
        if (data.type === "boot") {
          globalThis.window ??= globalThis; globalThis.document ??= {};   // 本体はWorkerの外で動く前提で作られている
          const {default: PHP} = await load(data.main);
          php = await PHP({
            shared: {}, onRefresh: new Set, ENV: {},
            locateFile: name => data.libs[name.split("/").pop()] ?? (name.endsWith(".so") ? "data:," : undefined),   // 使わない拡張は空にする。undefined なら本体と同じ場所から
            stdin: () => null,
            stdout: b => { out.push(b); },
            stderr: b => { err.push(b); },
          });
          await call("pib_storage_init", "number");
          php.FS.mkdirTree(ROOT);
          restore(data.sources, data.files);
          php.FS.writeFile("/php.ini", data.extensions.map(n => "extension=" + n + "\n").join("") + "date.timezone=" + data.tz + "\ndisplay_errors=0\nlog_errors=1\nerror_log=/tmp/php.log\nhtml_errors=0\n");
          await call("pib_init", "number", "embed");
          const version = await call("pib_exec", "string", "PHP_VERSION");
          await call("pib_refresh", "number");
          post({type: "ready", version});
        } else {
          out = []; err = [];
          restore(data.sources, data.files);
          const script = ROOT + "/" + data.path, cwd = script.slice(0, script.lastIndexOf("/"));
          php.FS.writeFile("/tmp/req.json", JSON.stringify(data.req));
          php.FS.writeFile("/tmp/res.json", "");
          php.FS.writeFile("/tmp/php.log", "");
          php.FS.chdir(cwd);
          await call("pib_run", "number", PRELUDE);
          await call("pib_run", "number", "require " + JSON.stringify(script).replaceAll("$", "\\$") + ";");
          php.FS.chdir("/");                 // refreshはカレントの php.ini を読み直すため
          await call("pib_refresh", "number");
          const res = JSON.parse(php.FS.readFile("/tmp/res.json", {encoding: "utf8"}) || '{"status":500,"headers":[]}');
          const log = php.FS.readFile("/tmp/php.log", {encoding: "utf8"}) + text(err);
          if (res.status === 200 && /PHP (Fatal|Parse) error/.test(log)) res.status = 500;
          const files = walk(), changed = signature(files) !== signature(data.files);
          post({type: "done", ...res, body: new Uint8Array(out), log, files: changed ? files : null});
        }
      } catch (e) {
        post({type: data.type === "boot" ? "fatal" : "crash", error: String(e), log: text(err)});
      }
    };
  }

  function boot() {
    return new Promise((ok, ng) => {
      const start = () => {
        let up = false;
        const fallback = () => { useWorker = false; start(); };
        try { worker = useWorker ? new Worker(URL.createObjectURL(new Blob([`onmessage = (run => e => run(e.data))((${engine})(d => postMessage(d), u => import(u)))`], {type: "text/javascript"}))) : localWorker(); }
        catch (e) { return useWorker ? fallback() : ng(e); }
        worker.onerror = () => { if (!up) { worker.terminate(); fallback(); } };
        worker.onmessage = ({data}) => {
          if (data.type === "ready") { up = true; ok(data.version); }
          else if (data.type === "fatal") ng(new Error("PHPを起動できません: " + data.error));
          else pending?.(data);
        };
        worker.postMessage({type: "boot", ...cdn, sources: {}, files, tz: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"});
      };
      start();
    });
  }
  const announce = () => emit("backend:ready", {php: version, store: store.current.name, volatile: !!store.current.volatile});
  const prepare = () => ready ??= (async () => {
    [cdn, files] = await Promise.all([locate(), store.open()]);
    version = await boot();
    announce();
  })().catch(e => { ready = null; throw e; });

  const exec = msg => new Promise(ok => {
    const timer = setTimeout(() => finish({type: "crash", error: "30秒を超えたため停止しました", status: 504}), TIMEOUT);
    const finish = data => { clearTimeout(timer); pending = null; ok(data); };
    pending = finish;
    worker.postMessage(msg);
  });
  async function handle(url, init, hops) {
    const u = new URL(url, document.baseURI), path = toPath(u);
    if (!path) return RAW(url, init);

    const method = (init.method || "GET").toUpperCase(), headers = new Headers(init.headers);
    let form = "";
    if (init.body != null && method !== "GET") {
      if (init.body instanceof FormData) {
        if ([...init.body.values()].some(v => typeof v !== "string")) return new Response("ファイル送信には未対応です", {status: 415});
        form = new URLSearchParams(init.body).toString();
      } else form = init.body.toString();
      if (!headers.has("content-type")) headers.set("content-type", "application/x-www-form-urlencoded");
    }
    const name = "/" + path.replace(/^public\//, ""), query = u.search.slice(1);
    const server = {
      REQUEST_METHOD: method, QUERY_STRING: query, REQUEST_URI: name + u.search, SCRIPT_NAME: name, PHP_SELF: name,
      SCRIPT_FILENAME: "/project/" + path, DOCUMENT_ROOT: "/project/public",
      HTTP_HOST: "localhost", SERVER_NAME: "localhost", SERVER_PROTOCOL: "HTTP/1.1", REMOTE_ADDR: "127.0.0.1",
    };
    headers.forEach((v, k) => { server["HTTP_" + k.toUpperCase().replaceAll("-", "_")] = v; });
    if (headers.has("content-type")) server.CONTENT_TYPE = headers.get("content-type");
    const isForm = method === "POST" && (server.CONTENT_TYPE ?? "").startsWith("application/x-www-form-urlencoded");

    const [sources] = await Promise.all([readSources(), prepare()]);
    if (!sources[path]) return new Response(path.replace("public/", "") + " を読めません", {status: 404});
    const res = await exec({type: "run", path, sources, files, req: {query, form: isForm ? form : "", server}});
    if (res.log) console.error(res.log.trim());
    if (res.type === "crash") {
      console.error("PHP: " + res.error);
      worker.terminate(); ready = boot(); ready.catch(() => {});                   // 直前に保存した状態からやり直す
      return new Response("PHPが停止しました: " + res.error, {status: res.status ?? 500});
    }
    if (res.files) { files = res.files; const was = store.current; await store.save(files); if (was !== store.current) announce(); }

    const h = new Headers();
    for (const line of res.headers) { const i = line.indexOf(":"); try { h.append(line.slice(0, i), line.slice(i + 1).trim()); } catch {} }
    const to = h.get("location");
    if (to && res.status >= 300 && res.status < 400) {
      if (hops >= 5) return new Response("リダイレクトが多すぎます", {status: 508});
      const keep = res.status === 307 || res.status === 308;
      return handle(new URL(to, u).href, keep ? init : {headers: init.headers}, hops + 1);
    }
    return new Response([204, 205, 304].includes(res.status) ? null : res.body, {status: res.status, headers: h});
  }

  // 開発サーバーには、無いファイルの代わりに index.html を返すものがある（Viteなど）。
  // そのまま差し込むとページの中にページが入れ子になり続けるので、404 として扱う
  async function passThrough(url, init) {
    const res = await RAW(url, init);
    if (!/\.php([?#]|$)/i.test(url) || !(res.headers.get("content-type") ?? "").includes("html")) return res;
    if (!/<script[^>]+text\/x-php/i.test(await res.clone().text())) return res;
    console.error(`PHP: data-file="${String(url).split(/[?#]/)[0]}" の <script> が見つかりません`);
    return new Response("見つかりません", {status: 404});
  }

  // PHPは1つしかないので順番に処理し、それ以外はそのまま通す
  window.phpFetch = (url, init = {}) => {
    let path = null;
    try { path = toPath(new URL(url, document.baseURI)); } catch {}
    if (!path) return passThrough(url, init);
    const p = queue.then(() => { init.signal?.throwIfAborted(); return handle(url, init, 0); })
      .then(r => { init.signal?.throwIfAborted(); return r; });
    queue = p.catch(e => { if (e?.name !== "AbortError") console.error(e); });
    return p;
  };
  window.phpHtmx = {
    async export(name) { await queue; return name ? files?.[name] ?? null : {...files}; },          // 保存データを取り出す
    async reset() { await queue; await store.clear(); location.reload(); },                         // 保存データを消す
  };
  document.addEventListener("htmx:before:request", e => { e.detail.ctx.fetch = window.phpFetch; });
})();
