// Run by web_board.py: one part of the test, in a Chrome and on a server of its own.
import fs from "node:fs";

const [, , name, chromePort, URL0, shots] = process.argv;
const api = async (op, body = {}) =>
  (await fetch(`${URL0}api/${op}`, {
    method: "POST",
    headers: { "content-type": "application/json", "X-Canvas-Agent": "Baska" },
    body: JSON.stringify(body),
  })).json();
const cards = async (kind) => (await api("board.get")).cards.filter((c) => !kind || c.kind === kind);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let bad = 0;
const check = (name, ok, extra = "") => {
  if (!ok) bad++;
  console.log(ok ? "ok  " : "FAIL", name, ok ? "" : extra);
};
const finish = () => {
  console.log(bad ? `${bad} FAILED` : "all ok");
  process.exit(bad ? 1 : 0);
};
const until = async (f, ms = 4000) => {
  const t = Date.now();
  while (Date.now() - t < ms) {
    const v = await f();
    if (v) return v;
    await sleep(40);
  }
  return null;
};
async function open(port, w, h, mobile = false) {
  const t = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let n = 0;
  const wait = new Map(), on = new Map(), errors = [];
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id) {
      const [ok, no] = wait.get(d.id);
      wait.delete(d.id);
      d.error ? no(new Error(JSON.stringify(d.error))) : ok(d.result);
    } else {
      if (d.method === "Runtime.exceptionThrown") {
        errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
      }
      on.get(d.method)?.(d.params);
    }
  };
  const send = (method, params = {}) =>
    new Promise((ok, no) => {
      wait.set(++n, [ok, no]);
      ws.send(JSON.stringify({ id: n, method, params }));
    });
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: mobile ? 2 : 1, mobile });
  if (mobile) await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  const p = { send, on, errors };
  p.ev = async (x) => {
    const r = await send("Runtime.evaluate", { expression: x, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description);
    return r.result.value;
  };
  p.go = async (u = URL0) => {
    await send("Page.navigate", { url: u });
    await until(() =>
      p.ev(
        "document.querySelectorAll('.card-artboard').length > 3 && document.querySelector('.conn-label').textContent === 'live'",
      )
    );
    await sleep(300);
  };
  p.m = (type, x, y, o = {}) =>
    send("Input.dispatchMouseEvent", {
      type,
      x,
      y,
      button: type === "mouseMoved" && !o.down ? "none" : "left",
      buttons: type === "mouseReleased" ? 0 : o.down || type === "mousePressed" ? 1 : 0,
      clickCount: o.n || 1,
      modifiers: o.mod || 0,
    });
  p.path = async (pts, o = {}) => {
    await p.m("mouseMoved", ...pts[0]);
    await p.m("mousePressed", ...pts[0], o);
    for (const q of pts.slice(1)) await p.m("mouseMoved", ...q, { ...o, down: true });
    if (o.during) await o.during();
    if (!o.hold) await p.m("mouseReleased", ...pts.at(-1), o);
  };
  p.click = async (x, y, n = 1) => {
    for (let i = 1; i <= n; i++) {
      await p.m("mousePressed", x, y, { n: i });
      await p.m("mouseReleased", x, y, { n: i });
    }
  };
  p.key = async (key, o = {}) => {
    const code = o.code || (key.length === 1 ? `Key${key.toUpperCase()}` : key);
    const e = {
      key,
      code,
      modifiers: o.mod || 0,
      windowsVirtualKeyCode: { Escape: 27, Enter: 13, Delete: 46 }[key] || key.toUpperCase().charCodeAt(0),
    };
    const text = key === "Enter" ? "\r" : undefined;
    await send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", text, ...e });
    await send("Input.dispatchKeyEvent", { type: "keyUp", ...e });
  };
  p.type = (text) => send("Input.insertText", { text });
  p.touch = (type, pts) =>
    send("Input.dispatchTouchEvent", { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
  p.shot = async (file) =>
    shots &&
    fs.writeFileSync(`${shots}/${file}.png`, Buffer.from((await send("Page.captureScreenshot")).data, "base64"));
  p.cam = () =>
    p.ev(
      "(()=>{const m=new DOMMatrix(document.getElementById('stage').style.transform);return {x:m.e,y:m.f,z:m.a}})()",
    );
  // The server knows a card a moment before the page has its answer.
  p.shows = (id) => until(() => p.ev(`!!document.querySelector('[data-card-id="${id}"]')`));
  p.hidden = (id) => p.ev(`document.getElementById('${id}').classList.contains('is-hidden')`);
  p.writing = () => until(() => p.ev("document.activeElement?.id === 'mark-text'"));
  p.typing = () => until(() => p.ev("!!document.activeElement?.classList.contains('text-editor')"));
  // Where the middle of something in the page is.
  p.spot = (selector) =>
    p.ev(
      `(()=>{const r=document.querySelector(${
        JSON.stringify(selector)
      }).getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`,
    );
  // Opening a slide moves the camera for a moment, longer on a busy machine: a place on the board is only good after it.
  p.still = async () => {
    for (let last = "";;) {
      const now = JSON.stringify(await p.cam());
      if (now === last) return;
      last = now;
      await sleep(80);
    }
  };
  p.at = async (wx, wy) => {
    const c = await p.cam();
    return [wx * c.z + c.x, wy * c.z + c.y];
  };
  p.sel = () => p.ev("[...document.querySelectorAll('.card.is-selected')].map(e=>e.dataset.kind+':'+e.dataset.cardId)");
  p.tool = () => p.ev("document.querySelector('.tool-btn.is-active').dataset.tool");
  return p;
}
const line = (a, b, n = 24) =>
  Array.from({ length: n + 1 }, (_, i) => [a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n]);
const wave = (x, y, w, h, n = 40) =>
  Array.from({ length: n + 1 }, (_, i) => [x + (w * i) / n, y + Math.sin((i / n) * Math.PI * 4) * h]);

const parts = {
  async mouse() {
    const p = await open(chromePort, 1280, 800);
    await p.go();
    const CMD = 4, SHIFT = 8;
    const one = (kind, f = () => true) => until(async () => (await cards(kind)).find(f));
    // pen
    await p.key("p");
    await p.ev("document.querySelector('[data-ink=red]').click()");
    let a = await p.at(80, 200);
    let b = await p.at(300, 230);
    await p.path(wave(a[0], a[1], b[0] - a[0], b[1] - a[1], 60));
    const ink = await one("ink");
    check("pen saved", ink && ink.ink === "pen" && ink.color === "red" && ink.points.length > 40, JSON.stringify(ink));
    check("tool stays pen", (await p.tool()) === "pen");
    check(
      "one node, server id",
      (await p.ev("document.querySelectorAll('.card-ink').length")) === 1 &&
        await until(() => p.ev(`!!document.querySelector('[data-card-id="${ink.id}"]')`)),
    );
    // marker while somebody else changes the board
    await p.key("m");
    a = await p.at(620, 90);
    await p.path(line(a, [a[0] + 190, a[1]]), {
      during: async () => {
        await api("card.add", { kind: "note", text: "baska biri", x: 600, y: 420, exact: true });
        await until(() => p.ev("!!document.querySelector('.card-note')"));
        check(
          "draft survives a board change",
          await p.ev("document.querySelectorAll('#layer-draft .card-ink').length === 1"),
        );
      },
    });
    const mk = await one("ink", (c) => c.ink === "marker");
    check("marker yellow", mk?.color === "yellow", JSON.stringify(mk));
    // shape over a slide
    await p.key("s");
    await p.ev(
      "document.querySelector('[data-figure=ellipse]').click();document.querySelector('[data-ink=blue]').click()",
    );
    await p.path(line(await p.at(330, 60), await p.at(500, 290)));
    const el = await one("shape");
    check("ellipse", el?.figure === "ellipse" && el.color === "blue" && el.w > 160, JSON.stringify(el));
    check(
      "shape selected, tool select",
      await until(async () => (await p.sel()).join() === `shape:${el.id}`) && (await p.tool()) === "select",
    );
    await p.shot("desktop-shape-selected");
    await p.ev("document.querySelector('[data-ink=green]').click()");
    check("recoloured", await one("shape", (c) => c.color === "green"));
    // the slide inside the ellipse can be clicked and opened
    await p.click(...(await p.at(415, 175)));
    await sleep(500);
    check("slide under the shape", (await p.sel())[0]?.startsWith("artboard"), JSON.stringify(await p.sel()));
    await p.click(...(await p.at(415, 175)), 2);
    check(
      "double click opens the slide",
      await until(() => p.ev("!document.getElementById('inspector').classList.contains('is-hidden')")),
    );
    await p.key("e");
    check(
      "a drawing tool leaves the slide",
      await p.ev("document.getElementById('inspector').classList.contains('is-hidden')"),
    );
    await p.still();
    await p.ev("document.getElementById('btn-zoom-fit').click()");
    await sleep(100);
    await p.still();
    // arrow, straight line with shift
    await p.key("s");
    await p.ev("document.querySelector('[data-figure=arrow]').click()");
    await p.path(line(await p.at(560, 400), await p.at(500, 320)));
    const ar = await one("shape", (c) => c.figure === "arrow");
    check("arrow points up left", ar && ar.points[0] > ar.points[2] && ar.points[1] > ar.points[3], JSON.stringify(ar));
    await p.key("s");
    await p.ev("document.querySelector('[data-figure=line]').click()");
    await p.path(line(await p.at(1140, 340), await p.at(1500, 352)), { mod: SHIFT });
    const ln = await one("shape", (c) => c.figure === "line");
    check("shift keeps the line level", ln && ln.points[1] === ln.points[3], JSON.stringify(ln));
    await p.shows(ln.id);
    const wide = await p.ev(`document.querySelector('[data-card-id="${ln.id}"] path').getBoundingClientRect().width`);
    check(
      "a level line is as long as drawn",
      Math.abs(wide - ln.w * (await p.cam()).z) < 6,
      `${wide} ${ln.w * (await p.cam()).z}`,
    );
    // a click with the shape tool draws nothing
    await p.key("s");
    await p.click(...(await p.at(300, 600)));
    await sleep(200);
    check("no shape from a click", (await cards("shape")).length === 3);
    // text
    await p.key("t");
    check("text cursor", await p.ev("getComputedStyle(document.getElementById('viewport')).cursor") === "text");
    const at = await p.at(60, 420);
    await p.click(...at);
    await p.typing();
    await p.type("Merhaba dünya");
    await p.key("Enter");
    await p.type("şöyle bir yazı");
    await p.key("Escape");
    const tx = await one("text");
    check(
      "text",
      tx?.text === "Merhaba dünya\nşöyle bir yazı" && tx.color === "green" && tx.h > 40,
      JSON.stringify(tx),
    );
    const fits = await until(() =>
      p.ev(
        `(()=>{const e=document.querySelector('.card-text');if(!e)return null;const b=e.querySelector('.text-body');return {w:e.offsetWidth,sw:b.scrollWidth,h:e.offsetHeight,bh:b.offsetHeight,px:parseFloat(getComputedStyle(b).fontSize)*new DOMMatrix(document.getElementById('stage').style.transform).a}})()`,
      )
    );
    check(
      "text fits its card, 18 px on screen",
      fits.sw <= fits.w + 1 && Math.abs(fits.h - fits.bh) < 2 && Math.abs(fits.px - 18) < 1,
      JSON.stringify(fits),
    );
    await sleep(300);
    await p.click(at[0] + 20, at[1] + 4, 2);
    await p.typing();
    await p.ev("document.activeElement.select()");
    await p.type("Tek satır");
    await p.key("Enter", { mod: CMD });
    const t2 = await one("text", (c) => c.text === "Tek satır");
    check("edited text keeps its size", t2 && Math.abs(t2.h - tx.h / 2) < 0.6 && t2.w < tx.w, JSON.stringify(t2));
    await p.key("z", { mod: CMD });
    check("undo of a text edit", await one("text", (c) => c.text === tx.text && Math.abs(c.h - tx.h) < 0.1));
    await p.key("z", { mod: CMD | SHIFT });
    check("redo of it", await one("text", (c) => c.text === "Tek satır"));
    await p.shot("desktop-all");
    await p.ev("document.getElementById('btn-theme').click()");
    await sleep(150);
    await p.shot("desktop-light");
    await p.ev("document.getElementById('btn-theme').click()");
    // eraser
    const before = (await cards()).length;
    await p.key("e");
    a = await p.at(150, 150);
    b = await p.at(150, 250);
    await p.path(line(a, b));
    check(
      "erased the ink, not the slide",
      await until(async () => !(await cards("ink")).some((c) => c.id === ink.id)) &&
        (await cards()).length === before - 1,
      String((await cards()).length),
    );
    await p.key("z", { mod: CMD });
    check("undo brings it back", await one("ink", (c) => c.id === ink.id));
    check(
      "only that one is selected",
      await until(async () => (await p.sel()).join() === `ink:${ink.id}`),
      JSON.stringify(await p.sel()),
    );
    await p.key("z", { mod: CMD | SHIFT });
    check("redo erases again", await until(async () => !(await cards("ink")).some((c) => c.id === ink.id)));
    await p.key("z", { mod: CMD });
    await one("ink", (c) => c.id === ink.id);
    // eraser cancelled with Escape
    await p.path(line(a, b), { hold: true });
    await p.key("Escape");
    await p.m("mouseReleased", ...b);
    await sleep(200);
    check(
      "Escape gives back what was rubbed",
      (await cards("ink")).some((c) => c.id === ink.id) &&
        await p.ev(`!document.querySelector('[data-card-id="${ink.id}"]').classList.contains('is-hidden')`),
    );
    await p.key("Escape");
    check("Escape again lets the card go", (await p.sel()).length === 0 && (await p.tool()) === "eraser");
    await p.key("Escape");
    check("and once more: select", (await p.tool()) === "select");
    // move by the outline, undo
    const e0 = (await cards("shape")).find((c) => c.id === el.id);
    const g = await p.at(e0.x, e0.y + e0.h / 2);
    await p.path(line(g, [g[0] + 60, g[1] + 40]));
    check("moved by its outline", await one("shape", (c) => c.id === el.id && c.x > e0.x + 40));
    await p.key("z", { mod: CMD });
    check("undo of the move", await one("shape", (c) => c.id === el.id && c.x === e0.x && c.y === e0.y));
    check("no errors in the page", p.errors.length === 0, p.errors.join("\n"));
  },
  async connection() {
    const p = await open(chromePort, 1280, 800);
    await p.go();
    const CMD = 4, SHIFT = 8;
    const inks = async () => (await cards("ink")).length;
    const base = await inks();
    const nodes = () => p.ev("document.querySelectorAll('#layer-cards .card-ink').length");
    const n0 = await nodes();
    // ten quick strokes
    await p.key("p");
    for (let i = 0; i < 10; i++) await p.path(line([100 + i * 60, 620], [130 + i * 60, 660], 6));
    check("ten quick strokes on screen at once", (await nodes()) === n0 + 10);
    check("ten saved, once each", await until(async () => (await inks()) === base + 10));
    await sleep(500);
    check("still ten", (await inks()) === base + 10 && (await nodes()) === n0 + 10, `${await inks()} ${await nodes()}`);
    const xs = (await cards("ink")).slice(-10).map((c) => c.x);
    check("in the order they were drawn", xs.every((x, i) => !i || x > xs[i - 1]), xs.join());
    for (let i = 0; i < 10; i++) await p.key("z", { mod: CMD });
    check("ten quick undos", await until(async () => (await inks()) === base));
    await sleep(300);
    check("none left on screen", (await nodes()) === n0, String(await nodes()));
    for (let i = 0; i < 10; i++) await p.key("z", { mod: CMD | SHIFT });
    check("ten redos", await until(async () => (await inks()) === base + 10));
    for (let i = 0; i < 10; i++) await p.key("z", { mod: CMD });
    await until(async () => (await inks()) === base);
    // undo right after drawing, before the server answered
    await p.path(line([200, 600], [300, 640], 6));
    await p.key("z", { mod: CMD });
    await sleep(600);
    check("undo before the answer", (await inks()) === base && (await nodes()) === n0);
    // offline
    const banner = () =>
      p.ev(
        "document.getElementById('save-banner').classList.contains('is-hidden') ? '' : document.getElementById('save-banner-title').textContent",
      );
    await p.send("Network.emulateNetworkConditions", {
      offline: true,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
    await p.path(line([200, 600], [300, 640], 6));
    await p.path(line([400, 600], [500, 640], 6));
    check(
      "offline: said so",
      await until(async () => (await banner()).startsWith("2 changes are not saved")),
      await banner(),
    );
    check(
      "offline: still on screen, marked",
      (await p.ev("document.querySelectorAll('.card-ink.is-unsaved').length")) === 2,
    );
    await p.shot("offline");
    await p.key("z", { mod: CMD });
    check(
      "offline undo drops the last",
      await until(async () => (await banner()).startsWith("1 change is not saved")),
      await banner(),
    );
    await p.key("z", { mod: CMD | SHIFT });
    await until(async () => (await banner()).startsWith("2 changes"));
    await p.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
    await p.ev("document.getElementById('save-banner-retry').click()");
    check("online: both saved once", await until(async () => (await inks()) === base + 2 && !(await banner())));
    await sleep(400);
    check(
      "online: no twins",
      (await inks()) === base + 2 && (await nodes()) === n0 + 2,
      `${await inks()} ${await nodes()}`,
    );
    await p.key("z", { mod: CMD });
    await p.key("z", { mod: CMD });
    check("they can be undone", await until(async () => (await inks()) === base));
    // the request arrives, its answer is lost
    await p.send("Fetch.enable", { patterns: [{ urlPattern: "*card.add*", requestStage: "Response" }] });
    let lost = 0;
    p.on.set("Fetch.requestPaused", (r) => {
      lost++;
      p.send(
        lost === 1 ? "Fetch.failRequest" : "Fetch.continueRequest",
        lost === 1 ? { requestId: r.requestId, errorReason: "ConnectionReset" } : { requestId: r.requestId },
      );
    });
    await p.path(line([200, 600], [300, 640], 6));
    await until(() => lost);
    await sleep(500);
    await p.ev("document.getElementById('save-banner-retry').click()");
    await sleep(900);
    check(
      "lost answer: one card, not two",
      (await inks()) === base + 1 && (await nodes()) === n0 + 1 && !(await banner()),
      `${await inks()} ${await nodes()} ${await banner()}`,
    );
    await p.send("Fetch.disable");
    // reload in the middle of a request
    await p.send("Fetch.enable", { patterns: [{ urlPattern: "*card.add*", requestStage: "Request" }] });
    p.on.set("Fetch.requestPaused", () => {});
    await p.path(line([600, 600], [700, 640], 6));
    await sleep(150);
    await p.send("Fetch.disable").catch(() => {});
    await p.go();
    await sleep(200);
    check(
      "reload: the stroke is kept, once",
      await until(async () => (await inks()) === base + 2, 20000),
      `${await inks()} ${await banner()}`,
    );
    await sleep(400);
    check("reload: once on screen", (await nodes()) === n0 + 2, String(await nodes()));
    check("no errors in the page", p.errors.length === 0, p.errors.join("\n"));
  },
  async touch() {
    const p = await open(chromePort, 390, 844, true);
    await p.go();
    const n = (await cards("ink")).length;
    const tap = async (sel) => {
      const [x, y] = await p.ev(
        `(()=>{const r=document.querySelector('${sel}').getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()`,
      );
      await p.touch("touchStart", [[x, y]]);
      await p.touch("touchEnd", []);
      await sleep(60);
    };
    const drag = async (pts) => {
      await p.touch("touchStart", [pts[0]]);
      for (const q of pts.slice(1)) await p.touch("touchMove", [q]);
      await p.touch("touchEnd", []);
    };
    const fits = () =>
      p.ev(
        "[...document.querySelectorAll('.hud')].filter(e=>e.offsetWidth).map(e=>[e.id,Math.round(e.getBoundingClientRect().left),Math.round(e.getBoundingClientRect().right)]).filter(r=>r[1]<0||r[2]>innerWidth)",
      );
    const overlap = () =>
      p.ev(
        "(()=>{const e=[...document.querySelectorAll('.hud')].filter(e=>e.offsetWidth).map(e=>[e.id,e.getBoundingClientRect()]);const o=[];for(let i=0;i<e.length;i++)for(let j=i+1;j<e.length;j++){const a=e[i][1],b=e[j][1];if(a.left<b.right&&b.left<a.right&&a.top<b.bottom&&b.top<a.bottom)o.push(e[i][0]+'/'+e[j][0])}return o})()",
      );
    check(
      "select: nothing off screen or overlapping",
      !(await fits()).length && !(await overlap()).length,
      JSON.stringify([await fits(), await overlap()]),
    );
    await p.shot("phone-select");
    await tap("#tool-pen");
    check("pen picked by touch", (await p.tool()) === "pen");
    const c0 = await p.cam();
    await drag(line([80, 560], [300, 640]));
    check("one finger draws", await until(async () => (await cards("ink")).length === n + 1));
    const c1 = await p.cam();
    check("and does not move the board", c0.x === c1.x && c0.z === c1.z);
    await p.touch("touchStart", [[150, 500]]);
    await p.touch("touchMove", [[152, 505]]);
    await p.touch("touchStart", [[152, 505], [250, 600]]);
    for (let i = 1; i <= 8; i++) await p.touch("touchMove", [[152 - i * 6, 505 - i * 6], [250 + i * 6, 600 + i * 6]]);
    await p.touch("touchEnd", []);
    await sleep(300);
    const c2 = await p.cam();
    check(
      "two fingers zoom and draw nothing",
      c2.z > c1.z * 1.3 && (await cards("ink")).length === n + 1,
      JSON.stringify([c1, c2]),
    );
    await tap("#tool-shape");
    check(
      "shape: nothing off screen or overlapping",
      !(await fits()).length && !(await overlap()).length,
      JSON.stringify([await fits(), await overlap()]),
    );
    await p.shot("phone-shape");
    await tap("#tool-eraser");
    await sleep(50);
    const ink = (await cards("ink")).at(-1);
    const q = ink.points;
    const mid = await p.at(
      ink.x + q[q.length / 2 - (q.length / 2) % 2],
      ink.y + q[q.length / 2 - (q.length / 2) % 2 + 1],
    );
    await drag(line([mid[0], mid[1] - 40], [mid[0], mid[1] + 40]));
    check("finger erases", await until(async () => !(await cards("ink")).some((c) => c.id === ink.id)));
    await tap("#tool-text");
    await p.touch("touchStart", [[120, 200]]);
    await p.touch("touchEnd", []);
    check("a tap with the Text tool opens the editor", await p.typing());
    await p.still();
    await p.type("Telefondan");
    await p.shot("phone-text");
    const texts = (await cards("text")).length;
    await p.touch("touchStart", [[60, 650]]);
    await p.touch("touchEnd", []);
    check(
      "a tap elsewhere keeps the text",
      await until(async () =>
        (await cards("text")).length === texts + 1 && (await cards("text")).at(-1).text === "Telefondan"
      ),
    );
    // A slide opened by touch lies above the sheet that tells about it.
    await p.ev("document.getElementById('btn-zoom-fit').click()");
    await sleep(100);
    await p.still();
    const ab = (await cards("artboard"))[0];
    const mid0 = await p.at(ab.x + ab.w / 2, ab.y + ab.h / 2);
    for (let i = 0; i < 2; i++) {
      await p.touch("touchStart", [mid0]);
      await p.touch("touchEnd", []);
    }
    check("two taps open a slide", await until(async () => !(await p.hidden("inspector"))));
    await sleep(100);
    await p.still();
    const under = (await p.at(0, ab.y + ab.h))[1];
    const sheet = await p.ev("document.getElementById('inspector').getBoundingClientRect().top");
    check("the slide is above the sheet", under < sheet, `${under} ${sheet}`);
    await until(() => p.ev("!!document.querySelector('.artboard-img')?.complete"));
    await sleep(300);
    const heading = await p.at(ab.x + ab.w * 0.2, ab.y + ab.h * 0.35);
    await p.touch("touchStart", [heading]);
    await p.touch("touchEnd", []);
    check("a tap selects an element", await until(async () => !(await p.hidden("insp-body"))));
    await p.shot("phone-slide");
    // A palm on the screen while a stylus draws.
    await p.go();
    await tap("#tool-pen");
    const before = (await cards("ink")).length;
    const pen = (type, x, y) =>
      p.send("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button: "left",
        buttons: type === "mouseReleased" ? 0 : 1,
        clickCount: 1,
        pointerType: "pen",
      });
    await pen("mousePressed", 60, 600);
    for (let x = 70; x <= 160; x += 10) await pen("mouseMoved", x, 600);
    await p.touch("touchStart", [[300, 700]]);
    for (let x = 170; x <= 260; x += 10) await pen("mouseMoved", x, 600);
    await p.touch("touchEnd", []);
    await pen("mouseReleased", 260, 600);
    const drawn = await until(async () => (await cards("ink")).length > before && (await cards("ink")).at(-1));
    const zoom = (await p.cam()).z;
    check(
      "a palm does not end a stylus stroke",
      drawn && Math.abs(drawn.w * zoom - 200) < 12 && (await cards("ink")).length === before + 1,
      JSON.stringify([drawn?.w * zoom, (await cards("ink")).length - before]),
    );
    check("no errors in the page", p.errors.length === 0, p.errors.join("\n"));
  },
  async cards() {
    const p = await open(chromePort, 1440, 900);
    await p.go();
    const CMD = 4, SHIFT = 8;
    const one = (kind, f = () => true) => until(async () => (await cards(kind)).find(f));
    const card = async (id) => (await cards()).find((c) => c.id === id);
    const edges = async () => (await api("board.get")).edges;
    // notes and ideas are typed where they lie
    await p.key("n");
    await p.click(...(await p.at(200, 420)));
    await p.typing();
    await p.type("Merhaba @Claude\nikinci");
    await p.shot("cards-typing");
    await p.key("Escape");
    const note = await one("note");
    check(
      "note",
      note?.text === "Merhaba @Claude\nikinci" && [note.x, note.y, note.w, note.h].join() === "80,400,240,160",
      JSON.stringify(note),
    );
    check("the note is selected", await until(async () => (await p.sel()).join() === `note:${note.id}`));
    await p.key("i");
    await p.click(...(await p.at(700, 420)));
    await p.typing();
    await p.type("Fikir");
    await p.click(...(await p.at(1500, 600)));
    const idea = await one("idea");
    check("idea", idea?.text === "Fikir" && idea.w === 220, JSON.stringify(idea));
    await p.shows(idea.id);
    await sleep(100);
    check("a click elsewhere ends the typing and selects nothing", (await p.sel()).length === 0);
    await p.click(...(await p.at(200, 520)), 2);
    await p.typing();
    await p.type(" üçüncü");
    await p.key("Escape", { mod: SHIFT });
    await sleep(200);
    check("Shift+Escape drops what was typed", (await card(note.id)).text === note.text);
    // a long text makes the note taller
    await p.key("Enter");
    await p.typing();
    await p.type("\nbir\niki\nüç\ndört\nbeş\naltı\nyedi\nsekiz");
    await p.key("Escape");
    check("the note grows with its text", await one("note", (c) => c.h > 200 && c.text.endsWith("sekiz")));
    await p.key("z", { mod: CMD });
    check("undo gives text and size back", await one("note", (c) => c.h === 160 && c.text === note.text));
    // wires
    await p.key("Escape");
    await p.key("c");
    await p.path(line(await p.at(200, 480), await p.at(700, 480)), { during: () => p.shot("cards-connect") });
    const joined = async () => (await edges()).some((e) => e.from === note.id && e.to === idea.id);
    check("connected", await until(joined));
    await p.key("z", { mod: CMD });
    check("undo of the wire", await until(async () => !(await joined())));
    await p.key("z", { mod: CMD | SHIFT });
    check("redo of the wire", await until(joined));
    await p.key("v");
    const first = (await cards("artboard"))[0];
    await p.click(...(await p.at(200, 480)));
    const c = await p.cam();
    const port = await p.at(note.x + note.w, note.y + note.h / 2);
    await p.path(line([port[0] + 14, port[1]], await p.at(first.x + first.w / 2, first.y + first.h / 2)));
    check(
      "a wire from the dot beside a card",
      await until(async () => (await edges()).some((e) => e.from === note.id && e.to === first.id)),
      JSON.stringify(c),
    );
    await p.key("z", { mod: CMD });
    // area
    await p.key("a");
    await p.path(line(await p.at(40, 360), await p.at(900, 640)));
    const area = await one("area");
    check(
      "area",
      area?.title === "Area 1" && [area.w, area.h].join() === "860,280",
      JSON.stringify(area),
    );
    await until(async () => (await p.sel()).join() === `area:${area.id}`);
    await p.click(...(await p.spot(".area-tab")), 2);
    await p.typing();
    await p.type("Fikirler");
    await p.key("Enter");
    check("area renamed", await one("area", (c) => c.title === "Fikirler"));
    const tab = await p.spot(".area-tab");
    await p.path(line(tab, [tab[0] + 60, tab[1] + 30]));
    check(
      "an area takes along what lies in it",
      await until(async () => {
        const [a, n, i] = await Promise.all([card(area.id), card(note.id), card(idea.id)]);
        return a.x > area.x + 40 && n.x - note.x === a.x - area.x && i.y - idea.y === a.y - area.y;
      }),
    );
    await p.key("z", { mod: CMD });
    check(
      "one undo brings all back",
      await until(async () => (await card(area.id)).x === area.x && (await card(note.id)).x === note.x),
    );
    await p.key("Escape");
    // several cards
    await p.path(line(await p.at(60, 380), await p.at(760, 620)), { during: () => p.shot("cards-marquee") });
    check(
      "a frame selects what it touches, an area only when it is inside",
      (await p.sel()).sort().join() === [`note:${note.id}`, `idea:${idea.id}`].sort().join(),
      JSON.stringify(await p.sel()),
    );
    for (let i = 0; i < 3; i++) await p.key("ArrowRight");
    await p.key("ArrowDown", { mod: SHIFT });
    const isAt = (dx, dy) => async () => {
      const n = await card(note.id);
      return n.x === note.x + dx && n.y === note.y + dy;
    };
    check("arrow keys move them", await until(isAt(3, 10)), JSON.stringify(await card(note.id)));
    await p.key("z", { mod: CMD });
    check("what was pressed in a row is one step", await until(isAt(0, 0)), JSON.stringify(await card(note.id)));
    const [n1, i1] = [await p.at(200, 520), await p.at(700, 520)];
    await p.path(line(n1, [n1[0] + 50, n1[1]]));
    check("dragging one drags both", await until(async () => (await card(idea.id)).x > idea.x + 40));
    await p.key("z", { mod: CMD });
    await until(async () => (await card(idea.id)).x === idea.x);
    await p.click(...i1);
    check("a click on one of them leaves only it", (await p.sel()).join() === `idea:${idea.id}`);
    // resize
    await p.click(...n1);
    await p.shot("cards-one");
    await p.path(line(await p.at(note.x + 240, note.y + 160), await p.at(note.x + 320, note.y + 200)));
    check(
      "a corner resizes",
      await until(async () => {
        const n = await card(note.id);
        return Math.abs(n.w - 320) < 3 && Math.abs(n.h - 200) < 3;
      }),
      JSON.stringify(await card(note.id)),
    );
    await p.key("Escape");
    await p.click(...(await p.at(first.x + 40, first.y + 40)));
    await p.path(line(await p.at(first.x, first.y), await p.at(first.x + 80, first.y + 10)));
    check(
      "a slide keeps its shape, and the far corner its place",
      await until(async () => {
        const c = await card(first.id);
        return c.w < first.w - 5 && Math.abs(c.w / c.h - first.w / first.h) < 0.02 &&
          Math.abs(c.x + c.w - first.x - first.w) <= 1;
      }),
      JSON.stringify(await card(first.id)),
    );
    await p.key("z", { mod: CMD });
    check("undo of the size", await until(async () => (await card(first.id)).w === first.w));
    // a drag that is given up
    const grab = await p.at(700, 520);
    await p.key("Escape");
    await p.path(line(grab, [grab[0] + 80, grab[1]]), { hold: true });
    await p.key("Escape");
    await p.m("mouseReleased", grab[0] + 80, grab[1]);
    await sleep(150);
    check("Escape drops a drag", (await card(idea.id)).x === idea.x);
    check("no errors in the page", p.errors.length === 0, p.errors.join("\n"));
  },
  async slide() {
    const p = await open(chromePort, 1440, 900);
    await p.go();
    const CMD = 4, SHIFT = 8;
    const ab = (await cards("artboard"))[1];
    const read = async () => (await api("file.read", { path: ab.htmlPath })).content;
    const inspect = async () => (await api("artboard.inspect", { cardId: ab.id, limit: 400, styles: true })).elements;
    const src0 = await read();
    const isBack = () => until(async () => (await read()) === src0);
    const els = await inspect();
    const h = els.find((e) => /^h\d$/.test(e.tag));
    const now = async () => (await inspect()).find((e) => e.selector === h.selector);
    const [vw, vh] = ab.viewport || [1920, 1080];
    const on = (e, fx = 0.2, fy = 0.5) =>
      p.at(ab.x + ((e.rect.x + e.rect.w * fx) / vw) * ab.w, ab.y + ((e.rect.y + e.rect.h * fy) / vh) * ab.h);
    const undo = async () => {
      await p.key("z", { mod: CMD });
      const ok = await isBack();
      await sleep(250); // the page looks at the file again after each change
      return ok;
    };
    await p.click(...(await p.at(ab.x + ab.w / 2, ab.y + ab.h / 2)));
    await p.key("Enter");
    check("Enter opens the slide", await until(async () => !(await p.hidden("inspector"))));
    await p.key("2", { mod: SHIFT, code: "Digit2" });
    await sleep(500);
    await p.still();
    await p.click(...(await on(h)));
    check(
      "a click selects",
      await until(async () => (await p.ev("document.getElementById('insp-tag').textContent")) === h.tag),
    );
    await p.m("mouseMoved", ...(await on(els.find((e) => e.tag === "p"), 0.5)));
    await sleep(60);
    await p.shot("slide-measure");
    // drag
    const a = await on(h);
    await p.path(line(a, [a[0] + 60, a[1] + 30]), { during: () => p.shot("slide-drag") });
    check("dragged", await until(async () => (await now()).rect.x > h.rect.x + 30));
    const moved = await read();
    const before = src0.split("\n");
    check("only that line of the file changed", moved.split("\n").filter((l, i) => l !== before[i]).length === 1);
    check("undo gives the file back as it was", await undo());
    await p.key("z", { mod: CMD | SHIFT });
    check("redo", await until(async () => (await read()) === moved));
    await undo();
    // keys and buttons
    for (let i = 0; i < 5; i++) await p.key("ArrowRight");
    check("arrow keys", await until(async () => Math.round((await now()).rect.x - h.rect.x) === 5));
    check("undo of the arrow keys", await undo());
    await p.key("i", { mod: CMD });
    check("Cmd+I", await until(async () => (await now()).styles["font-style"] === "italic"));
    await p.ev("for (let i = 0; i < 2; i++) document.getElementById('btn-insp-font-inc').click()");
    const px = parseFloat(h.styles["font-size"]);
    check("A+ twice", await until(async () => parseFloat((await now()).styles["font-size"]) === px + 4));
    for (let i = 0; i < 3; i++) await p.key("z", { mod: CMD });
    check("three undos in a row", await isBack());
    await sleep(300);
    // text
    await p.click(...(await on(h)), 2);
    await p.typing();
    await p.shot("slide-typing");
    await p.ev("document.activeElement.select()");
    await p.type("Yeni başlık");
    await p.key("Enter", { mod: CMD });
    check("text written", await until(async () => (await read()).includes("Yeni başlık")));
    check("text undone", await undo());
    // Somebody else's change to another place stays.
    await p.key("i", { mod: CMD });
    await until(async () => (await now()).styles["font-style"] === "italic");
    await sleep(300);
    const other = els.find((e) => e.tag === "p" && e.editableText);
    await api("artboard.patch", { cardId: ab.id, selector: other.selector, text: "Baska birinin metni" });
    await sleep(400);
    await p.key("z", { mod: CMD });
    check(
      "undo leaves what somebody else changed",
      await until(async () => (await now()).styles["font-style"] === "normal") &&
        (await read()).includes("Baska birinin metni"),
    );
    await api("file.write", { path: ab.htmlPath, content: src0 });
    await sleep(500);
    // resize
    const corner = await on(h, 1, 1);
    await p.path(line(corner, [corner[0] - 40, corner[1] + 20]));
    check(
      "a corner resizes",
      await until(async () => {
        const r = (await now()).rect;
        return r.w < h.rect.w - 20 && r.h > h.rect.h + 10;
      }),
      JSON.stringify([h.rect, (await now()).rect]),
    );
    check("undo of the size", await undo());
    await p.key("h", { mod: CMD | SHIFT });
    check("hidden", await until(async () => (await read()) !== src0));
    check("shown again", await undo());
    await p.click(...(await on(h)));
    await p.key("Delete");
    check("deleted", await until(async () => !(await read()).includes(`<${h.tag}`)));
    check("undo of deleting", await undo());
    // a note for an agent
    await p.click(...(await on(h)));
    await p.key("m");
    check("M opens a note on the element", await p.writing());
    await p.type("daha kısa");
    await p.still();
    await p.shot("slide-pin");
    await p.key("Escape");
    const pin = await until(async () => (await cards("note")).find((c) => c.pin));
    check("pinned note", pin?.text === "@agent daha kısa" && pin.pin.selector === h.selector, JSON.stringify(pin));
    check(
      "beside the slide",
      pin && (pin.y + pin.h <= ab.y || pin.x >= ab.x + ab.w || pin.y >= ab.y + ab.h || pin.x + pin.w <= ab.x),
    );
    await p.key("Escape");
    check("Escape lets the element go", !(await p.hidden("inspector")) && await p.hidden("insp-body"));
    await p.key("Escape");
    check("Escape again leaves the slide", await p.hidden("inspector"));
    check("no errors in the page", p.errors.length === 0, p.errors.join("\n"));
  },
  async notes() {
    const p = await open(chromePort, 1440, 900);
    await p.go();
    const CMD = 4, SHIFT = 8;
    const boards = await cards("artboard");
    const ab = boards[0], last = boards.at(-1);
    const els = (await api("artboard.inspect", { cardId: ab.id, limit: 400 })).elements;
    const h = els.find((e) => /^h\d$/.test(e.tag));
    const [vw, vh] = ab.viewport || [1920, 1080];
    const on = (r, fx = 0.5, fy = 0.5) =>
      p.at(ab.x + ((r.x + r.w * fx) / vw) * ab.w, ab.y + ((r.y + r.h * fy) / vh) * ab.h);
    const pinned = async () => (await cards("note")).filter((c) => c.pin);
    const saved = (n) => until(async () => (await pinned()).length === n && await pinned());
    const marks = () =>
      p.ev("[...document.querySelectorAll('#marks .mark')].map((e) => e.textContent + e.dataset.state)");
    const look = (want) => until(async () => (await marks()).join() === want);
    // an element
    await p.key("k");
    check("K: the tool", (await p.tool()) === "annotate");
    await p.m("mouseMoved", ...(await on(h.rect)));
    check(
      "what a click would mark is outlined",
      await until(() => p.ev("document.getElementById('overlay-chips').textContent.includes('h1')")),
      await p.ev("document.getElementById('overlay-chips').textContent"),
    );
    await p.click(...(await on(h.rect)));
    check("a click opens the note", await p.writing());
    await p.type("Daha kısa olsun");
    await p.shot("notes-write");
    await p.key("Enter");
    let [one] = await saved(1) || [];
    check(
      "saved for any agent, with its place",
      one?.text === "@agent Daha kısa olsun" && one.pin.selector === h.selector && one.code === `${ab.code}-1` &&
        !one.pin.mark,
      JSON.stringify(one),
    );
    check(
      "shown as a mark, not as a card",
      await look("1open") && await p.ev("!document.querySelector('.card-note:not(.is-hidden)')"),
    );
    // a part of a slide, one note right after the other
    await p.path(line(await on({ x: 1000, y: 500, w: 0, h: 0 }), await on({ x: 1700, y: 900, w: 0, h: 0 })), {
      during: () => p.shot("notes-region"),
    });
    check("a frame opens the note", await p.writing());
    await p.type("Buraya bir grafik");
    await p.click(...(await on({ x: 100, y: 1040, w: 0, h: 0 })));
    const two = (await saved(2) || [])[1];
    const m = two?.pin.mark;
    check(
      "the framed part is saved",
      m && Math.abs(m.x - 1000) < 8 && Math.abs(m.y - 500) < 8 && Math.abs(m.w - 700) < 14 &&
        two.code === `${ab.code}-2`,
      JSON.stringify(two),
    );
    check("a click elsewhere keeps it and starts the next", await p.writing());
    await p.key("Escape");
    await sleep(150);
    check("an empty one is dropped", (await pinned()).length === 2);
    await p.key("Escape");
    check("Escape again puts the tool away", (await p.tool()) === "select");
    // an agent at work
    const { mentions } = await api("mentions");
    check(
      "the agent gets both, with code and place",
      mentions.length === 2 && mentions[1].code === `${ab.code}-2` && mentions[1].pin.mark.w === m.w,
      JSON.stringify(mentions),
    );
    check("taken", await look("1busy,2busy"));
    await api("mention.reply", { cardId: one.id, text: "Tek satır oldu" });
    check(
      "done, and the answer is no card",
      await look("✓done,2busy") && await p.ev("!document.querySelector('.card-note:not(.is-hidden)')"),
    );
    await p.click(...(await p.spot("#marks .mark")));
    await p.writing();
    check(
      "the answer is in the bubble",
      (await p.ev("document.getElementById('mark-replies').textContent")) === "Baska Tek satır oldu",
      await p.ev("document.getElementById('mark-replies').textContent"),
    );
    await p.shot("notes-done");
    // not happy yet
    await p.key("a", { mod: CMD });
    await p.send("Input.insertText", { text: "Hâlâ uzun" });
    await p.key("Enter");
    check(
      "a changed text asks again",
      await look("1open,2busy") && (await api("mentions")).mentions.some((x) => x.text.includes("Hâlâ")),
    );
    await p.key("z", { mod: CMD });
    check("undo of the text", await until(async () => (await pinned())[0].text === one.text));
    // the list
    await api("mention.done", { cardId: two.id });
    await look("1busy,✓done");
    await p.click(...(await p.spot("#btn-notes")));
    await p.shot("notes-list");
    await p.ev(
      "navigator.clipboard.writeText = async (t) => { window.copied = t }; document.getElementById('btn-notes-copy').click()",
    );
    const text = await p.ev("window.copied");
    check(
      "text for a chat",
      text.includes(`${one.code}: Daha kısa olsun`) && text.includes("01-cover.html:") && !text.includes("grafik"),
      text,
    );
    await p.click(...(await p.spot("#btn-notes")));
    await p.click(...(await p.spot("#btn-notes-clear")));
    check("clears what is done", await until(async () => (await cards("note")).length === 2) && await look("1busy"));
    await p.key("z", { mod: CMD });
    check("undo of clearing", await saved(2) && await look("1busy,✓done"));
    // marks and the slide
    const file = await api("file.read", { path: ab.htmlPath });
    const [, y0] = await p.spot("#marks .mark");
    await api("file.write", {
      path: ab.htmlPath,
      content: file.content.replace("</head>", "<style>h1{margin-top:300px!important}</style></head>"),
    });
    check("a mark follows its element", await until(async () => (await p.spot("#marks .mark"))[1] > y0 + 10));
    await api("file.write", { path: ab.htmlPath, content: file.content });
    await until(async () => Math.abs((await p.spot("#marks .mark"))[1] - y0) < 1);
    await p.key("a", { mod: CMD });
    check("select all leaves them out", (await p.sel()).length === boards.length, JSON.stringify(await p.sel()));
    await p.key("Escape");
    await p.click(...(await p.at(ab.x + ab.w - 8, ab.y + ab.h - 8)));
    await p.key("Delete");
    check(
      "the notes go with their slide",
      await until(async () => (await cards()).length === boards.length - 1) && await look(""),
    );
    await p.key("z", { mod: CMD });
    check("and come back with it", await saved(2) && await look("1busy,✓done"));
    // On a phone, in a tab of its own
    const q = await open(chromePort, 390, 844, true);
    await q.go();
    const tap = async (at) => {
      await q.touch("touchStart", [at]);
      await q.touch("touchEnd", []);
      await sleep(60);
    };
    await tap(await q.spot("#tool-annotate"));
    const [slide] = await cards("artboard");
    const touch = async (fx, fy) => tap(await q.at(slide.x + slide.w * fx, slide.y + slide.h * fy));
    await touch(0.2, 0.3);
    check("a tap on a small slide goes closer", await until(async () => (await q.cam()).z * slide.w > 200));
    await q.still();
    check("and marks nothing yet", await q.hidden("mark-bubble"));
    await touch(0.2, 0.45);
    check("the next one opens the note", await q.writing());
    await q.type("Daha büyük");
    await q.still();
    await q.shot("phone-note");
    const [bubbleTop, markBottom, bubbleHeight] = await q.ev(
      "(()=>{const b=document.getElementById('mark-bubble').getBoundingClientRect();return [b.top,document.querySelector('#marks .mark').getBoundingClientRect().bottom,b.height]})()",
    );
    check(
      "a sheet at the bottom, clear of the mark",
      bubbleTop > markBottom && bubbleHeight < 300,
      JSON.stringify([bubbleTop, markBottom, bubbleHeight]),
    );
    await tap(await q.spot("#btn-mark-save"));
    check("saved", await until(async () => (await cards("note")).some((c) => c.text === "@agent Daha büyük" && c.pin)));
    const hud = await q.ev(
      "[...document.querySelectorAll('.hud')].filter(e=>e.offsetWidth).map(e=>{const r=e.getBoundingClientRect();return [r.left,r.right]})",
    );
    check("the bars fit the screen", hud.every(([l, r]) => l >= 0 && r <= 390), JSON.stringify(hud));
    check("no errors on the phone", q.errors.length === 0, q.errors.join("\n"));
    await api("card.delete", { id: ab.id, deleteFile: false });
    check(
      "without its slide a note is a card",
      await until(() => p.ev("document.querySelectorAll('.card-note:not(.is-hidden)').length > 0")) &&
        await look("1open"),
    );
    // while the server cannot be reached
    await p.send("Network.emulateNetworkConditions", {
      offline: true,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
    await p.key("k");
    await p.click(...(await p.at(last.x + last.w / 2, last.y + last.h / 2)));
    await sleep(200);
    check("offline: says why there is no note", await p.hidden("mark-bubble") && !(await p.hidden("toast")));
    await p.send("Network.emulateNetworkConditions", {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1,
    });
    check("no errors in the page", p.errors.length === 0, p.errors.join("\n"));
  },
  async menu() {
    const p = await open(chromePort, 1440, 900);
    await p.go();
    const CMD = 4;
    const boards = await cards("artboard");
    const [ab, second] = boards;
    const mid = (c) => p.at(c.x + c.w / 2, c.y + c.h / 2);
    const right = async (x, y) => {
      for (const type of ["mousePressed", "mouseReleased"]) {
        await p.send("Input.dispatchMouseEvent", {
          type,
          x,
          y,
          button: "right",
          buttons: type === "mousePressed" ? 2 : 0,
          clickCount: 1,
        });
      }
    };
    const rowsOf = (page) =>
      page.ev("[...document.querySelectorAll('#context-menu button span')].map((e) => e.textContent)");
    const choose = (page, label) =>
      page.ev(
        `[...document.querySelectorAll('#context-menu button')].find((b) => b.firstChild.textContent === ${
          JSON.stringify(label)
        }).click()`,
      );
    const count = (n) => until(async () => (await cards("artboard")).length === n);
    // an artboard
    await right(...(await mid(ab)));
    check("a right click opens the menu", !(await p.hidden("context-menu")));
    check("and selects the artboard", (await p.sel()).join() === `artboard:${ab.id}`);
    check(
      "what an artboard offers",
      (await rowsOf(p)).join() === "Edit artboard,Annotate,Duplicate,Export as PDF…,Delete artboard",
      (await rowsOf(p)).join(),
    );
    await p.shot("menu-artboard");
    await p.key("Escape");
    check("Escape closes only the menu", await p.hidden("context-menu") && (await p.sel()).length === 1);
    await right(...(await mid(ab)));
    await choose(p, "Delete artboard");
    check("deleted", await count(boards.length - 1) && await p.hidden("context-menu"));
    check("its file stays", (await api("file.read", { path: ab.htmlPath })).content?.includes("<html"));
    await p.key("z", { mod: CMD });
    check("undo brings it back", await count(boards.length));
    await p.shows(ab.id);
    await right(...(await mid(ab)));
    await choose(p, "Export as PDF…");
    check(
      "PDF of this one",
      !(await p.hidden("pdf-menu")) &&
        (await p.ev("document.querySelector('#pdf-scope .is-active').textContent")) === "Selected (1)",
    );
    await p.key("Escape");
    await right(...(await mid(ab)));
    await choose(p, "Duplicate");
    check("duplicated", await count(boards.length + 1));
    const copy = (await cards("artboard")).find((c) => !boards.some((b) => b.id === c.id));
    await api("card.delete", { id: copy.id });
    await count(boards.length);
    await sleep(600);
    await p.key("1", { mod: 8, code: "Digit1" });
    await sleep(60);
    await p.still();
    // several, with the keyboard
    await p.click(...(await mid(ab)));
    await p.m("mousePressed", ...(await mid(second)), { mod: 8 });
    await p.m("mouseReleased", ...(await mid(second)), { mod: 8 });
    await right(...(await mid(second)));
    check("several stay selected", (await rowsOf(p)).at(-1) === "Delete 2 cards", (await rowsOf(p)).join());
    await p.key("ArrowUp");
    await p.key("Enter");
    check("arrow and Enter choose", await count(boards.length - 2));
    await p.key("z", { mod: CMD });
    check("undo of both", await count(boards.length));
    await p.shows(second.id);
    // the board, and a menu at the edge
    await right(...(await p.spot("#hud-bottom-center")));
    check("over a panel there is none", await p.hidden("context-menu"));
    await right(1430, 640);
    check(
      "the board has its own",
      (await rowsOf(p)).join() === "New artboard…,Select all,Show everything",
      (await rowsOf(p)).join(),
    );
    const edge = await p.ev(
      "(()=>{const r=document.getElementById('context-menu').getBoundingClientRect();return [r.right,r.bottom]})()",
    );
    check("it stays on the screen", edge[0] <= 1440 && edge[1] <= 900, edge.join());
    await p.click(700, 200);
    check("a click elsewhere closes it", await p.hidden("context-menu"));
    // an element of the open artboard
    await p.click(...(await mid(ab)));
    await p.key("Enter");
    await until(async () => !(await p.hidden("inspector")));
    await p.still();
    const { elements } = await api("artboard.inspect", { cardId: ab.id, limit: 400 });
    const h = elements.find((x) => /^h\d$/.test(x.tag));
    const [vw, vh] = ab.viewport || [1920, 1080];
    await until(() => p.ev("!!document.querySelector('.artboard-img')?.complete"));
    await right(
      ...(await p.at(ab.x + ((h.rect.x + 40) / vw) * ab.w, ab.y + ((h.rect.y + h.rect.h / 2) / vh) * ab.h)),
    );
    check("an element has its actions", (await rowsOf(p)).includes("Delete element"), (await rowsOf(p)).join());
    await p.shot("menu-element");
    const { content } = await api("file.read", { path: ab.htmlPath });
    await choose(p, "Delete element");
    const now = async () => (await api("file.read", { path: ab.htmlPath })).content;
    check("the element is gone", await until(async () => !(await now()).includes(`<${h.tag}`)));
    await sleep(250);
    await p.key("z", { mod: CMD });
    check("undo of that", await until(async () => (await now()) === content));
    check("no errors in the page", p.errors.length === 0, p.errors.join("\n"));
    // a finger that rests
    const q = await open(chromePort, 390, 844, true);
    await q.go();
    const at = await q.at(ab.x + ab.w / 2, ab.y + ab.h / 2);
    await q.touch("touchStart", [at]);
    await sleep(700);
    check("a resting finger opens the menu", (await rowsOf(q)).includes("Delete artboard"), (await rowsOf(q)).join());
    await q.touch("touchEnd", []);
    await sleep(100);
    check("it stays when the finger leaves", !(await q.hidden("context-menu")));
    await q.shot("phone-menu");
    const row = await q.spot("#context-menu .is-danger");
    await q.touch("touchStart", [row]);
    await q.touch("touchEnd", []);
    check("a tap deletes", await count(boards.length - 1));
    check("no errors on the phone", q.errors.length === 0, q.errors.join("\n"));
  },
  async boards() {
    const p = await open(chromePort, 1440, 900);
    await p.go();
    const CMD = 4, SHIFT = 8;
    const name = () => p.ev("document.getElementById('board-name').textContent");
    await p.key("a", { mod: CMD });
    check("select all", (await p.sel()).length === 4);
    await p.key("Delete");
    check("delete them", await until(async () => !(await cards()).length));
    await p.key("z", { mod: CMD });
    check("undo", await until(async () => (await cards()).length === 4 && (await p.sel()).length === 4));
    // PDF
    await p.key("e", { mod: CMD });
    check("Cmd+E: the PDF menu", !(await p.hidden("pdf-menu")) && await p.hidden("pdf-scope"));
    await p.key("Escape");
    check("Escape closes only the menu", await p.hidden("pdf-menu") && (await p.sel()).length === 4);
    await p.key("Escape");
    const ab = (await cards("artboard"))[0];
    await p.click(...(await p.at(ab.x + 50, ab.y + 50)));
    await p.click(...(await p.spot("#btn-pdf")));
    await p.shot("boards-pdf");
    await p.ev(
      "HTMLAnchorElement.prototype.click = function () { window.saved = this.download }; document.querySelector('[data-scope=selected]').click(); document.querySelector('[data-pdf=share]').click()",
    );
    check("exports the selected slide", (await until(() => p.ev("window.saved"))) === "default-slide-share.pdf");
    // zoom
    await p.key("0", { mod: SHIFT, code: "Digit0" });
    await sleep(60);
    await p.still();
    check("Shift+0: 100 %", (await p.cam()).z === 1);
    await p.key("=", { code: "Equal" });
    check("zoom in", (await p.cam()).z === 1.25);
    // On a Turkish keyboard the minus is where others have the equals sign.
    await p.key("-", { code: "Equal" });
    check("zoom out", Math.abs((await p.cam()).z - 1) < 0.001, JSON.stringify(await p.cam()));
    await p.key("1", { mod: SHIFT, code: "Digit1" });
    await sleep(60);
    await p.still();
    const [mx, my] = await p.spot("#minimap-canvas");
    const c0 = await p.cam();
    await p.path(line([mx, my], [mx + 50, my + 20], 5));
    const c1 = await p.cam();
    check("the map moves the board", c1.x < c0.x - 100 && c1.y < c0.y - 40 && c1.z === c0.z, JSON.stringify([c0, c1]));
    // another board
    await p.click(...(await p.spot("#btn-boards")));
    await p.ev(
      "[...document.querySelectorAll('#boards-menu button')].find((b) => b.textContent === 'New board…').click()",
    );
    await sleep(60);
    await p.type("ikinci-pano");
    await p.key("Enter");
    check("a new board", await until(async () => (await name()) === "ikinci-pano"));
    await p.key("o", { mod: CMD });
    await until(() => p.ev("document.querySelectorAll('.home-picture img').length === 4"));
    await sleep(200);
    await p.shot("boards-home");
    await p.type("def");
    check("filter by name", (await p.ev("document.querySelectorAll('.home-card').length")) === 1);
    await p.key("Enter");
    check("Enter opens it", await until(async () => (await name()) === "default" && await p.hidden("home")));
    check("with its slides", await until(() => p.ev("document.querySelectorAll('.card-artboard').length === 4")));
    await p.click(...(await p.spot("#btn-boards")));
    await until(() => p.ev("document.querySelector('#boards-menu a')?.textContent.startsWith('ikinci-pano')"));
    await p.shot("boards-menu");
    await p.click(...(await p.spot("#boards-menu a")));
    check("the menu opens the other one", await until(async () => (await name()) === "ikinci-pano"));
    // deleting boards
    await p.key("o", { mod: CMD });
    const names = () => p.ev("[...document.querySelectorAll('.home-card')].map((e) => e.dataset.name).sort().join()");
    const gone = () => p.ev("[...document.querySelectorAll('.home-deleted-name')].map((e) => e.textContent).join()");
    const has = (want) => until(async () => (await names()) === want);
    const rows = () =>
      p.ev("[...document.querySelectorAll('#context-menu button span')].map((e) => e.textContent).join()");
    const drawn = () => until(() => p.ev("document.querySelectorAll('.home-picture img').length === 4")); // the list is drawn again when it arrives
    await has("default,ikinci-pano") && await drawn();
    await sleep(200);
    await p.click(...(await p.spot('.home-card[data-name="default"] .home-more')));
    check("the main board cannot be deleted", (await rows()) === "Open,Open in a new tab,Copy link", await rows());
    await p.key("Escape");
    check("Escape closes only the menu of a board", await p.hidden("context-menu") && !(await p.hidden("home")));
    await p.click(...(await p.spot('.home-card[data-name="ikinci-pano"] .home-more')));
    await p.shot("boards-delete");
    await p.click(...(await p.spot("#context-menu .is-danger")));
    check("deletes the open board and shows the main one", await has("default") && (await name()) === "default");
    check("it is listed as deleted", (await gone()) === "ikinci-pano", await gone());
    await p.shot("boards-deleted");
    await p.click(...(await p.spot(".home-deleted-row button")));
    check("restores it", await has("default,ikinci-pano") && (await gone()) === "");
    await p.click(...(await p.spot('.home-card[data-name="ikinci-pano"] .home-picture')));
    await until(async () => (await name()) === "ikinci-pano" && await p.hidden("home"));
    await p.click(...(await p.spot("#btn-boards")));
    await p.click(...(await p.spot("#boards-menu .is-danger")));
    check("the menu on the name deletes too", await has("default") && (await gone()) === "ikinci-pano");
    check("no errors in the page", p.errors.length === 0, p.errors.join("\n"));
  },
};
await parts[name]();
finish();
