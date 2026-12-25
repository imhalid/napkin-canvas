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
    await send("Input.dispatchKeyEvent", { type: "rawKeyDown", ...e });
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
  // The server knows a card a moment before the page has its answer, and a dialog closes with that answer.
  p.shows = (id) => until(() => p.ev(`!!document.querySelector('[data-card-id="${id}"]')`));
  p.closed = () => until(() => p.ev("document.getElementById('modal-backdrop').classList.contains('is-hidden')"));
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
    await p.path(wave(a[0], a[1], 180, 20));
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
    await sleep(80);
    await p.type("Merhaba dünya\nşöyle bir yazı");
    await p.key("Enter");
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
    await sleep(80);
    await p.ev("document.getElementById('input-text-value').select()");
    await p.type("Tek satır");
    await p.key("Enter");
    const t2 = await one("text", (c) => c.text === "Tek satır");
    check("edited text keeps its size", t2 && Math.abs(t2.h - tx.h / 2) < 0.6 && t2.w < tx.w, JSON.stringify(t2));
    await p.closed();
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
    const b = await p.at(150, 250);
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
    check("Escape again: select", (await p.tool()) === "select");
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
        "[...document.querySelectorAll('.hud-pill')].filter(e=>e.offsetWidth).map(e=>[e.id,Math.round(e.getBoundingClientRect().left),Math.round(e.getBoundingClientRect().right)]).filter(r=>r[1]<0||r[2]>innerWidth)",
      );
    const overlap = () =>
      p.ev(
        "(()=>{const e=[...document.querySelectorAll('.hud-pill')].filter(e=>e.offsetWidth).map(e=>[e.id,e.getBoundingClientRect()]);const o=[];for(let i=0;i<e.length;i++)for(let j=i+1;j<e.length;j++){const a=e[i][1],b=e[j][1];if(a.left<b.right&&b.left<a.right&&a.top<b.bottom&&b.top<a.bottom)o.push(e[i][0]+'/'+e[j][0])}return o})()",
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
    check(
      "text dialog on tap",
      await until(() => p.ev("!document.getElementById('modal-text').classList.contains('is-hidden')")),
    );
    await sleep(400);
    check("and it stays open", await p.ev("!document.getElementById('modal-text').classList.contains('is-hidden')"));
    await p.shot("phone-text");
    await p.touch("touchStart", [[20, 60]]);
    await p.touch("touchEnd", []);
    check(
      "a tap outside closes it",
      await until(() => p.ev("document.getElementById('modal-text').classList.contains('is-hidden')")),
    );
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
};
await parts[name]();
finish();
