// ページの中に、JSで動く「島」を置く。島の中は自由、外とのやり取りは host だけを通す。
//
// HTMLには置き場所だけを書く:
//   <js-island id="clock" data-size="24"></js-island>
//
// 処理は別の場所に書く（<head> の <script> でも、別の .js ファイルでもよい。タグより前でも後でもよい）:
//   island("#clock", (root, host) => {
//     host.use("size", 16, v => { root.style.fontSize = v + "px"; });
//     root.onclick = () => host.emit("clock:tap", {at: Date.now()});
//   });
//
// "#clock" はCSSのセレクター。合う島すべてで動き、あとからページに差し込まれた島でも動く。
// 島が1つだけなら省いて island((root, host) => {...}) とも書ける
//
// 受け取る: host.use(名前, 初期値, v => {...})
//   まず初期値で呼ばれ、外から値が来たり変わったりするたびに呼ばれる。来なければ初期値のまま動く
//   "size"   タグの data-size
//   "#coins" 外のページの id="coins" の中身（入力欄なら値）
//   "modal"  外のページでモーダルダイアログが開いている間 true
// 知らせる: host.emit("clock:tap", {...})   タグから CustomEvent として出る。名前には : が要る
// 絞る:     from="coins" で読める要素を、events="clock:tap" で出せるイベントを限定できる
//
// 別のHTMLに分ける: <js-island src="clock.html"></js-island> と書き、そのHTMLの中で island(fn) を呼ぶ。
//   iframeになる。clock.html を単体で開いても動く
(() => {
  const start = (setup, root, props, emit, want = () => {}) => {
    const users = [];
    const use = (name, initial, fn) => {
      const read = () => {
        const v = props[name];
        if (v === undefined || v === "") return initial;
        if (typeof initial === "number") return Number.isFinite(Number(v)) ? Number(v) : initial;
        if (typeof initial === "boolean") return v !== "false" && v !== "0";
        return v;
      };
      let now = read();
      if (name[0] === "#") want(name.slice(1));
      users.push(() => { const v = read(); if (v !== now) fn(now = v); });
      fn(now);
    };
    setup(root, {use, emit});
    return next => { props = next; users.forEach(f => f()); };
  };

  const defs = [];                       // セレクター付きの定義。あとから来た島にも使う
  window.island = (selector, setup) => {
    if (!setup) [selector, setup] = [null, selector];
    const own = document.currentScript?.closest("js-island");
    if (own && !selector) {
      customElements.upgrade(own);      // htmxなどが差し込む途中だと、まだただのタグのことがある
      return own.run(setup);
    }
    if (selector) defs.push([selector, setup]);
    const place = () => {
      const free = [...document.querySelectorAll(selector ?? "js-island:not([src])")].filter(el => !el.running && !el.hasAttribute("src"));
      if (free.length) return (selector ? free : free.slice(0, 1)).forEach(el => el.run(setup));
      if (selector) return console.info(`js-island: "${selector}" に合う島はまだありません`);
      if (!document.querySelector("js-island")) alone(setup);
    };
    document.readyState === "loading" ? document.addEventListener("DOMContentLoaded", place) : place();
  };

  // このページ自体が島の中身のとき
  function alone(setup) {
    const own = () => ({...document.body.dataset});
    if (parent === window) return void start(setup, document.body, own(), (name, detail) => console.log(name, detail));   // 単体で開いた: 記録だけ出す
    // iframeの中: 返事は待たず、すぐ初期値で始める
    const post = (type, name, detail) => parent.postMessage({island: type, name, detail}, "*");
    addEventListener("message", e => {
      if (e.source === parent && e.data?.island === "props") update({...own(), ...e.data.props});
    });
    const update = start(setup, document.body, own(), (name, detail) => post("event", name, detail), id => post("want", id));
    post("ready");
  }

  customElements.define("js-island", class extends HTMLElement {
    #update; #sync; #watchers = []; #wants = new Set;
    #allows(attr, name) { return !this.hasAttribute(attr) || this.getAttribute(attr).split(/\s+/).includes(name); }
    #props() {
      // modal: ページのどこかで showModal() が開いている間 true
      const props = {...this.dataset, modal: String(!!document.querySelector("dialog:modal"))};
      for (const id of this.#wants) {
        const el = document.getElementById(id);
        if (el) props["#" + id] = "value" in el ? el.value : el.textContent.trim();
      }
      return props;
    }
    #want(id) {
      if (!this.#allows("from", id)) return console.warn(`js-island: from にない "#${id}" は渡しません`);
      if (!this.#wants.size) {          // 読みたい要素があるときだけページの変化を見張る
        this.#watch(document.documentElement, {childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["value"]});
        document.addEventListener("input", this.#sync);
        document.addEventListener("change", this.#sync);
      }
      this.#wants.add(id);
      this.#sync();
    }
    #watch(target, options) {
      const o = new MutationObserver(this.#sync);
      o.observe(target, options); this.#watchers.push(o);
    }
    #stop() {                           // ページから消えたら見張りをやめる
      this.#watchers.forEach(o => o.disconnect());
      document.removeEventListener("input", this.#sync);
      document.removeEventListener("change", this.#sync);
    }
    connectedCallback() {
      if (this.shadowRoot) return;
      this.attachShadow({mode: "open"});
      // サーバーからは HX-Trigger: {"island:props": {"target": "#id", "名前": 値}} でも変えられる
      this.addEventListener("island:props", e => {
        for (const [k, v] of Object.entries(e.detail)) if (k !== "target" && typeof v !== "object") this.dataset[k] = v;
      });
      let sent = "";
      this.#sync = () => {
        if (!this.isConnected) return this.#stop();
        const props = this.#props(), key = JSON.stringify(props);
        if (this.#update && key !== sent) { sent = key; this.#update(props); }
      };
      this.#watch(this, {attributes: true});
      this.#watch(document.documentElement, {subtree: true, childList: true, attributes: true, attributeFilter: ["open"]});
      const src = this.getAttribute("src");
      if (src) return this.#startFrame(src);
      if (this.running || document.readyState === "loading") return;     // 読み込み中は island() の側でまとめて始める
      const def = defs.find(([selector]) => this.matches(selector));
      if (def) this.run(def[1]);
    }
    run(setup) {                        // 同じページに書いた場合
      this.running = true;
      this.connectedCallback();         // 後から差し込まれたときは、中の <script> のほうが先に動くことがある
      const root = document.createElement("div");
      root.style.height = "100%";
      this.shadowRoot.append(root);
      this.#update = start(setup, root, this.#props(), (name, detail) => this.#emit(name, detail), id => this.#want(id));
      this.#sync();
    }
    #startFrame(src) {
      const f = document.createElement("iframe");
      f.title = this.getAttribute("aria-label") ?? "";
      f.style.cssText = "display:block;width:100%;height:100%;border:0";
      addEventListener("message", e => {
        if (e.source !== f.contentWindow) return;
        const {island, name, detail} = e.data ?? {};
        if (island === "ready") {
          this.#update = props => f.contentWindow.postMessage({island: "props", props}, "*");
          this.#update(this.#props());
        } else if (island === "want") this.#want(String(name));
        else if (island === "event") this.#emit(name, detail);
      });
      // file:// では sandbox 付きだと隣の .js を読めない。ローカルファイル同士は元々別オリジンなので外す
      if (location.protocol !== "file:") f.sandbox = "allow-scripts";
      f.src = src;
      this.shadowRoot.append(f);
    }
    // "timer:end" のように : を含む名前だけ外に出す（click や htmx: を騙らせない）
    #emit(name, detail) {
      if (/^(?!htmx:)[\w-]+:/.test(name) && this.#allows("events", name)) this.dispatchEvent(new CustomEvent(name, {detail, bubbles: true}));
      else console.warn(`js-island: "${name}" を無視しました`);
    }
  });
})();
