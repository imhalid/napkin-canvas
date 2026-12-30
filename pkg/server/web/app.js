(() => {
  "use strict";

  // =========================================================================
  // Constants & Theme/Agent Palette (exact parity with canvas-model/presence.rs)
  // =========================================================================

  const AGENT_PALETTE = [
    "#3b82f6",
    "#ef4444",
    "#10b981",
    "#f59e0b",
    "#8b5cf6",
    "#ec4899",
    "#06b6d4",
    "#84cc16",
    "#f97316",
    "#6366f1",
    "#14b8a6",
    "#d946ef",
  ];

  const INK_COLORS = {
    dark: {
      ink: "#eeece6",
      red: "#e5484d",
      blue: "#3b82f6",
      green: "#2f9e5f",
      yellow: "#f2c200",
    },
    light: {
      ink: "#17150f",
      red: "#e5484d",
      blue: "#3b82f6",
      green: "#2f9e5f",
      yellow: "#f2c200",
    },
  };

  const STATUS_LABELS = {
    idle: "idle",
    inspecting: "inspecting",
    editing: "editing",
    rendering: "rendering",
    waiting_for_tag: "waiting",
  };

  const STORAGE_THEME = "napkin_canvas_theme";
  const STORAGE_AGENT = "napkin_canvas_agent_name";
  const STORAGE_UNSAVED = "napkin_canvas_unsaved_";
  const STORAGE_OPENED = "napkin_canvas_opened";
  // Requests that only read, or that change nothing on disk: a failure here is not a lost save.
  const READ_OPS = new Set([
    "board.get",
    "artboard.inspect",
    "artboard.tree",
    "projects.list",
    "file.read",
    "selection.set",
    "selection.get",
  ]);
  const SAVE_RETRY_MS = 15000;
  const RENDER_RETRY_MS = 5000;
  const MIN_ZOOM = 0.04;
  const MAX_ZOOM = 8;
  const ZOOM_STEP = 1.25;
  const SVG_NS = "http://www.w3.org/2000/svg";

  // Drawing on the board. The numbers are the Mac app's (pkg/app/input.blood, pkg/app/hit.blood).
  const DRAW_TOOLS = new Set(["pen", "marker", "eraser", "shape"]);
  const PLACE_TOOLS = new Set(["note", "idea", "text"]); // a click puts a card there
  const TYPED_KINDS = new Set(["note", "idea", "text", "area"]);
  const OPEN_FIGURES = new Set(["line", "arrow"]);
  const TOOL_KEYS = [
    ["v", "select"],
    ["h", "hand"],
    ["a", "area"],
    ["n", "note"],
    ["i", "idea"],
    ["t", "text"],
    ["c", "connect"],
    ["p", "pen"],
    ["m", "marker"],
    ["e", "eraser"],
    ["s", "shape"],
    ["k", "annotate"],
  ];
  const INK_MIN_STEP = 2; // screen px between recorded points
  const INK_MAX_POINTS = 10000; // a longer stroke goes on as a new card
  const SHAPE_DRAG_MIN = 5; // screen px
  const ERASER_REACH = 8; // screen px around the pointer
  const ERASER_REACH_TOUCH = 14;
  const DRAWING_SLACK = 4;
  const TEXT_SCREEN_SIZE = 18; // how tall new text is on screen, whatever the zoom
  const TEXT_LINE = 1.38;
  const UNDO_LIMIT = 100;
  const NEW_CARD = "new-"; // ids of cards that have none from the server yet
  const GRIP_REACH = 6; // screen px around a corner or edge that resizes
  const PORT_GAP = 14; // screen px from a card to the dot that starts a wire
  const WIRE_GAP = 6;
  const NOTE_FOOTER = 26; // the line at the bottom of a note
  const MIN_CARD_SIZE = {
    area: [60, 40],
    shape: [12, 12],
    text: [4, 8],
    note: [140, 48],
    idea: [140, 48],
    artboard: [80, 45],
    image: [80, 45],
  };
  const MOD_KEY = /Mac|iP(hone|ad|od)/.test(navigator.platform) ? "⌘" : "Ctrl+";

  // =========================================================================
  // Application State
  // =========================================================================

  function noEdit() {
    return {
      cardId: null,
      inspect: null,
      hoverEl: null,
      selectedEl: null,
      typing: null, // { el, area }: the element whose text is typed
      nudge: null, // { dx, dy, timer }: moved with the arrow keys and not yet written
      pending: 0, // changes on their way to the file
      asked: 0, // counts the calls of refreshActiveInspect
      overflowOpen: false,
      netFailOpen: false,
    };
  }

  const state = {
    auth: {
      authRequired: false,
      authenticated: true,
      defaultProject: "default",
      publicUrl: null,
    },
    agentName: "",
    theme: "dark",
    project: "default",
    // The board this page stays on, whichever is in front in the app. Null with an older server.
    board: null,
    projects: [],
    deletedBoards: [], // { id, name, deletedAtMs }, the last one first
    cards: [],
    edges: [],
    areas: [],
    agents: [],
    claims: [],
    selection: { cardIds: [], activeArtboardId: null, element: null },
    selectedIds: new Set(),
    tool: "select",
    inkColor: "ink", // pen, shape and text
    markerColor: "yellow",
    figure: "rect",
    spaceDown: false,
    camera: { x: 64, y: 64, z: 0.45 },
    cameraAnim: null,
    hasFittedProject: false,
    edit: noEdit(),
    modal: null, // "project" | "slide"
    menu: null, // a key of MENUS, or "context"
    longPress: null, // the timer of a finger that rests
    home: { selected: 0, pictures: new Map() }, // pictures: board -> its first artboards
    pdfSelectedOnly: false,
    sse: null,
    sseReconnectTimer: null,
    zoomBucketTimer: null,
    hoverCardId: null,
    hoverCursor: null, // over a handle
    map: null, // how the map lies over the board
    mapDrag: null,
    mapRaf: 0,
    toastTimer: null,
    toastCardId: null,
    activePointers: new Map(),
    gesture: null,
    lastTap: { time: 0, x: 0, y: 0, key: null },
    undoStack: [],
    redoStack: [],
    deletingIds: new Set(),
    erasingIds: new Set(), // rubbed out on screen, not yet on the server
    adding: new Map(), // id -> { id, add, card, until }: drawings on their way to the server
    addCount: 0,
    boardQueue: Promise.resolve(), // additions, deletions and undo reach the server in order
    textEdit: null, // the card that is typed into
    typedCard: null, // a new card that only this screen has until its text is typed
    marks: [], // notes on slides: { card, host, replies }
    markIds: new Set(), // the cards of those
    markDom: new Map(),
    mark: null, // the one that is open: { id }, or { draft } for one not saved yet
    hoverMarkId: null,
    aim: null, // the element a click with the Annotate tool would mark
    aimAt: null, // the last move of the pointer with that tool
    inspects: new Map(), // artboard id -> { revision, data } as the renderer sees it
    nudge: null, // cards moved with the arrow keys and not yet saved
    saving: new Map(), // id -> what is on its way to the server
    sources: new Map(), // id -> { revision, text } of an artboard's file, to take changes back
    cardDom: new Map(),
    cursorDom: new Map(),
    // Save health. `unsaved` holds card positions that are on screen but not on disk.
    sseStatus: "reconnecting",
    unsaved: new Map(), // cardId -> { id, patch, at }, or { id, add, at } for a card not yet created
    saveError: null, // why the last save failed: { message, path, hint }
    loadError: null, // why the board could not be loaded
    retryingSaves: false,
    saveRetryTimer: null,
  };

  // =========================================================================
  // DOM References
  // =========================================================================

  const dom = {
    authScreen: document.getElementById("auth-screen"),
    authForm: document.getElementById("auth-form"),
    authToken: document.getElementById("auth-token"),
    authName: document.getElementById("auth-name"),
    authError: document.getElementById("auth-error"),
    authSubmit: document.getElementById("auth-submit"),

    app: document.getElementById("app"),
    viewport: document.getElementById("viewport"),
    stage: document.getElementById("stage"),
    layerAreas: document.getElementById("layer-areas"),
    layerEdges: document.getElementById("layer-edges"),
    edgesGroup: document.getElementById("edges-group"),
    layerCards: document.getElementById("layer-cards"),
    layerDraft: document.getElementById("layer-draft"),
    layerEdit: document.getElementById("layer-edit"),
    layerCursors: document.getElementById("layer-cursors"),
    overlaySvg: document.getElementById("overlay-svg"),
    overlayChips: document.getElementById("overlay-chips"),

    btnBoards: document.getElementById("btn-boards"),
    boardName: document.getElementById("board-name"),
    boardsMenu: document.getElementById("boards-menu"),
    artboardCount: document.getElementById("artboard-count"),
    modePill: document.getElementById("mode-pill"),
    connStatus: document.getElementById("conn-status"),
    connLabel: document.querySelector("#conn-status .conn-label"),

    agentAvatars: document.getElementById("agent-avatars"),
    liveCountPill: document.getElementById("live-count-pill"),
    liveCountText: document.getElementById("live-count-text"),
    btnNewSlide: document.getElementById("btn-new-slide"),
    btnPdf: document.getElementById("btn-pdf"),
    pdfMenu: document.getElementById("pdf-menu"),
    pdfScope: document.getElementById("pdf-scope"),
    btnTheme: document.getElementById("btn-theme"),
    iconSun: document.getElementById("icon-sun"),
    iconMoon: document.getElementById("icon-moon"),
    themeName: document.getElementById("theme-name"),

    toast: document.getElementById("toast"),
    toastDot: document.getElementById("toast-dot"),
    toastAgent: document.getElementById("toast-agent"),
    toastText: document.getElementById("toast-text"),
    saveBanner: document.getElementById("save-banner"),
    saveBannerTitle: document.getElementById("save-banner-title"),
    saveBannerDetail: document.getElementById("save-banner-detail"),
    saveBannerRetry: document.getElementById("save-banner-retry"),
    saveBannerCopy: document.getElementById("save-banner-copy"),
    saveBannerDiscard: document.getElementById("save-banner-discard"),

    toolButtons: Array.from(document.querySelectorAll(".tool-btn")),
    toolOptions: document.getElementById("tool-options"),
    figureOptions: document.getElementById("figure-options"),
    figureButtons: Array.from(document.querySelectorAll("[data-figure]")),
    inkButtons: Array.from(document.querySelectorAll("[data-ink]")),
    btnZoomOut: document.getElementById("btn-zoom-out"),
    btnZoomReset: document.getElementById("btn-zoom-reset"),
    btnZoomIn: document.getElementById("btn-zoom-in"),
    btnZoomFit: document.getElementById("btn-zoom-fit"),
    minimap: document.getElementById("minimap"),
    minimapCanvas: document.getElementById("minimap-canvas"),

    inspector: document.getElementById("inspector"),
    inspCardCode: document.getElementById("insp-card-code"),
    inspCardTitle: document.getElementById("insp-card-title"),
    btnInspClose: document.getElementById("btn-insp-close"),
    inspDiagnostics: document.getElementById("insp-diagnostics"),
    btnDiagOverflows: document.getElementById("btn-diag-overflows"),
    btnDiagNet: document.getElementById("btn-diag-net"),
    diagOverflowsList: document.getElementById("diag-overflows-list"),
    diagNetList: document.getElementById("diag-net-list"),
    inspEmpty: document.getElementById("insp-empty"),
    inspBody: document.getElementById("insp-body"),
    inspTag: document.getElementById("insp-tag"),
    inspLabel: document.getElementById("insp-label"),
    inspSelector: document.getElementById("insp-selector"),
    inspSource: document.getElementById("insp-source"),
    inspX: document.getElementById("insp-x"),
    inspY: document.getElementById("insp-y"),
    inspW: document.getElementById("insp-w"),
    inspH: document.getElementById("insp-h"),
    inspFontSize: document.getElementById("insp-font-size"),
    inspColorSwatch: document.getElementById("insp-color-swatch"),
    inspColor: document.getElementById("insp-color"),
    inspBgSwatch: document.getElementById("insp-bg-swatch"),
    inspBg: document.getElementById("insp-bg"),
    inspPadding: document.getElementById("insp-padding"),
    btnInspEditText: document.getElementById("btn-insp-edit-text"),
    btnInspFontDec: document.getElementById("btn-insp-font-dec"),
    btnInspFontInc: document.getElementById("btn-insp-font-inc"),
    btnInspHide: document.getElementById("btn-insp-hide"),
    btnInspDuplicate: document.getElementById("btn-insp-duplicate"),
    btnInspCopy: document.getElementById("btn-insp-copy"),
    btnInspPin: document.getElementById("btn-insp-pin"),
    marks: document.getElementById("marks"),
    markBubble: document.getElementById("mark-bubble"),
    markWhere: document.getElementById("mark-where"),
    markText: document.getElementById("mark-text"),
    markReplies: document.getElementById("mark-replies"),
    markStatus: document.getElementById("mark-status"),
    btnMarkDelete: document.getElementById("btn-mark-delete"),
    btnMarkSave: document.getElementById("btn-mark-save"),
    contextMenu: document.getElementById("context-menu"),
    btnNotes: document.getElementById("btn-notes"),
    notesCount: document.getElementById("notes-count"),
    notesMenu: document.getElementById("notes-menu"),
    notesList: document.getElementById("notes-list"),
    btnNotesCopy: document.getElementById("btn-notes-copy"),
    btnNotesClear: document.getElementById("btn-notes-clear"),

    modalBackdrop: document.getElementById("modal-backdrop"),
    modalProject: document.getElementById("modal-project"),
    formProject: document.getElementById("form-project"),
    inputProjectName: document.getElementById("input-project-name"),
    errorProject: document.getElementById("error-project"),

    modalSlide: document.getElementById("modal-slide"),
    formSlide: document.getElementById("form-slide"),
    inputSlideTitle: document.getElementById("input-slide-title"),
    inputSlideViewport: document.getElementById("input-slide-viewport"),
    inputSlidePath: document.getElementById("input-slide-path"),
    errorSlide: document.getElementById("error-slide"),

    home: document.getElementById("home"),
    homeBack: document.getElementById("home-back"),
    homeBackName: document.getElementById("home-back-name"),
    homeFilter: document.getElementById("home-filter"),
    homeTheme: document.getElementById("home-theme"),
    homeNew: document.getElementById("home-new"),
    homeCards: document.getElementById("home-cards"),
    homeConnect: document.getElementById("home-connect"),
  };

  // =========================================================================
  // Utilities
  // =========================================================================

  function clamp(v, min, max) {
    return Math.min(max, Math.max(min, v));
  }

  function sanitizeAgentName(raw) {
    if (!raw || typeof raw !== "string") return "";
    // Plain ASCII safe for HTTP X-Canvas-Agent header & server sanitize_agent_name
    const cleaned = raw
      .replace(/[^A-Za-z0-9 ._-]/g, "")
      .trim()
      .slice(0, 24)
      .trimEnd();
    return cleaned;
  }

  function agentColor(name) {
    const str = String(name || "").trim().toLowerCase();
    const bytes = new TextEncoder().encode(str);
    let hash = 0x811c9dc5;
    for (let i = 0; i < bytes.length; i += 1) {
      hash ^= bytes[i];
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return AGENT_PALETTE[hash % AGENT_PALETTE.length];
  }

  function agentColorOf(name) {
    const lower = String(name || "").toLowerCase();
    const found = state.agents.find((a) => a.name && a.name.toLowerCase() === lower);
    if (found && found.color && /^#[0-9a-fA-F]{3,8}$/.test(found.color)) {
      return found.color;
    }
    return agentColor(name);
  }

  function safeCssColor(val) {
    if (!val || typeof val !== "string") return null;
    const trimmed = val.trim();
    if (!trimmed || trimmed === "transparent" || trimmed === "rgba(0, 0, 0, 0)") {
      return null;
    }
    if (
      /^#[0-9a-fA-F]{3,8}$/.test(trimmed) ||
      /^(rgb|rgba|hsl|hsla|oklch|lab|lch)\([^;{}<>]+\)$/i.test(trimmed) ||
      /^[a-zA-Z]{3,24}$/.test(trimmed)
    ) {
      return trimmed;
    }
    return null;
  }

  function inkColorValue(colorKey) {
    const palette = INK_COLORS[state.theme] || INK_COLORS.dark;
    const key = String(colorKey || "ink").toLowerCase();
    return palette[key] || palette.ink;
  }

  function basename(pathStr) {
    if (!pathStr) return "";
    const parts = String(pathStr).split(/[\\/]/);
    return parts[parts.length - 1] || String(pathStr);
  }

  function fileStem(pathStr) {
    const base = basename(pathStr);
    const dot = base.lastIndexOf(".");
    return dot > 0 ? base.slice(0, dot) : base;
  }

  function cardLabel(card) {
    if (card.title && card.title.trim()) return card.title.trim();
    if (card.htmlPath) return fileStem(card.htmlPath);
    if (card.image) return fileStem(card.image);
    if (card.code) return card.code;
    return card.kind;
  }

  function resolveImageUrl(card, project) {
    const raw = card.image || card.mediaFile || card.url || card.src || "";
    if (!raw) return "";
    if (raw.startsWith("/media/")) return onBoard(raw);
    if (raw.startsWith("data:") || raw.startsWith("blob:")) {
      return raw;
    }
    if (/^https?:\/\//i.test(raw)) {
      return raw;
    }
    // A file of the board: it can be anywhere in its folder, and have any name.
    return onBoard(`/render/${encodeURIComponent(project)}/${encodeURIComponent(card.id)}?file=${encodeURIComponent(basename(raw))}`);
  }

  function getCard(id) {
    return state.cards.find((c) => c.id === id) || null;
  }

  function getClaimForCard(cardId) {
    const now = Date.now();
    return (
      state.claims.find(
        (cl) => cl.targetId === cardId && (!cl.expiresAtMs || cl.expiresAtMs > now)
      ) || null
    );
  }

  function isEditableTarget(target) {
    if (!target) return false;
    const el = target.nodeType === 1 ? target : target.parentElement;
    if (!el) return false;
    const tag = el.tagName;
    return (
      tag === "INPUT" ||
      tag === "TEXTAREA" ||
      tag === "SELECT" ||
      Boolean(el.isContentEditable) ||
      Boolean(el.closest && el.closest('[contenteditable=""], [contenteditable="true"]'))
    );
  }

  function matchesShortcutKey(e, letter, code) {
    if (typeof e.key === "string" && /^[a-z]$/i.test(e.key)) {
      return e.key.toLowerCase() === letter;
    }
    return e.code === code;
  }

  function focusViewport() {
    if (dom.authScreen && !dom.authScreen.classList.contains("is-hidden")) return;
    const active = document.activeElement;
    if (
      active &&
      active !== dom.viewport &&
      active !== document.body &&
      typeof active.blur === "function"
    ) {
      active.blur();
    }
    if (typeof window.focus === "function") {
      window.focus();
    }
    if (document.activeElement !== dom.viewport) {
      dom.viewport.focus({ preventScroll: true });
    }
  }

  function screenToWorld(clientX, clientY) {
    const rect = dom.viewport.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    return {
      x: (sx - state.camera.x) / state.camera.z,
      y: (sy - state.camera.y) / state.camera.z,
    };
  }

  function currentScaleBucket() {
    const eff = state.camera.z * (window.devicePixelRatio || 1);
    if (eff < 0.7) return 0.5;
    if (eff < 1.4) return 1;
    return 2;
  }

  function artboardRenderUrl(card, bucket, project = state.project) {
    const rev = card.revision || "0";
    return onBoard(`/render/${encodeURIComponent(project)}/${encodeURIComponent(card.id)}?rev=${encodeURIComponent(rev)}&scale=${bucket}`);
  }

  function formatElShort(el) {
    if (!el) return "";
    if (el.idAttr) return `${el.tag}#${el.idAttr}`;
    if (el.classes && el.classes.length > 0) return `${el.tag}.${el.classes[0]}`;
    return el.tag || "el";
  }

  function buildElementPin(card, inspectData, el) {
    const pin = {
      artboardId: card.id,
      file: (inspectData && inspectData.file) || card.htmlPath || "",
      selector: el.selector,
      tag: el.tag,
      line: el.line || 0,
      byteSpan: el.byteSpan || { start: 0, end: 0 },
      rect: el.rect,
    };
    if (el.textSpan) {
      pin.textSpan = el.textSpan;
    }
    return pin;
  }

  function renderMentionText(container, card) {
    container.textContent = "";
    const str = String(card.text || "");
    const answered = (card.answered || []).map((name) => name.toLowerCase());
    const re = /(^|[\s(])(@[A-Za-z0-9._-]+)/g;
    let lastIndex = 0;
    let match;
    while ((match = re.exec(str)) !== null) {
      const lead = match[1];
      const mention = match[2];
      const name = mention.slice(1);
      const start = match.index + lead.length;
      if (start > lastIndex) {
        container.appendChild(document.createTextNode(str.slice(lastIndex, start)));
      }
      const chip = make("span", "mention-chip", mention);
      const toAnyone = name.toLowerCase() === "agent";
      const color = toAnyone && !card.picked ? "var(--accent)" : agentColorOf(toAnyone ? card.picked : name);
      chip.style.setProperty("--mention-color", color);
      chip.classList.toggle("is-answered", answered.includes(name.toLowerCase()));
      container.appendChild(chip);
      lastIndex = start + mention.length;
    }
    if (lastIndex < str.length) {
      container.appendChild(document.createTextNode(str.slice(lastIndex)));
    }
  }

  // =========================================================================
  // Theme & Toast
  // =========================================================================

  function applyTheme(mode) {
    state.theme = mode === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", state.theme);
    try {
      localStorage.setItem(STORAGE_THEME, state.theme);
    } catch (_) {
      // ignore storage errors
    }
    const isDark = state.theme === "dark";
    dom.iconMoon.classList.toggle("is-hidden", !isDark);
    dom.iconSun.classList.toggle("is-hidden", isDark);
    dom.themeName.textContent = isDark ? "Dark" : "Light";
    dom.homeTheme.textContent = dom.themeName.textContent;
    scheduleMap();
    // Re-render drawings whose default Ink swatch flips with theme
    if (state.cards.some(isDrawing)) {
      renderBoard();
    }
  }

  function toggleTheme() {
    applyTheme(state.theme === "dark" ? "light" : "dark");
  }

  function showToast(text, opts = {}) {
    if (!text) return;
    if (state.toastTimer) {
      clearTimeout(state.toastTimer);
      state.toastTimer = null;
    }
    state.toastCardId = opts.cardId || null;
    dom.toastDot.style.backgroundColor = opts.color || "var(--accent)";
    if (opts.agent) {
      dom.toastAgent.textContent = opts.agent;
      dom.toastAgent.classList.remove("is-hidden");
    } else {
      dom.toastAgent.textContent = "";
      dom.toastAgent.classList.add("is-hidden");
    }
    dom.toastText.textContent = text;
    dom.toast.classList.remove("is-hidden");
    const duration = opts.duration || (opts.agent ? 9000 : 4200);
    state.toastTimer = setTimeout(hideToast, duration);
  }

  function hideToast() {
    if (state.toastTimer) {
      clearTimeout(state.toastTimer);
      state.toastTimer = null;
    }
    state.toastCardId = null;
    dom.toast.classList.add("is-hidden");
  }

  function setConnStatus(status) {
    state.sseStatus = status;
    renderConnStatus();
  }

  // The pill says "live" only when the event stream is up AND nothing is waiting to be saved:
  // a healthy connection must not hide a save that failed.
  function renderConnStatus() {
    const status = state.sseStatus;
    dom.connStatus.classList.remove("is-reconnecting", "is-offline", "is-unsaved");
    if (state.loadError) {
      dom.connStatus.classList.add("is-offline");
      dom.connLabel.textContent = "board not loaded";
    } else if (state.unsaved.size > 0 || state.saveError) {
      dom.connStatus.classList.add("is-unsaved");
      dom.connLabel.textContent = "not saved";
    } else if (status === "live") {
      dom.connLabel.textContent = "live";
    } else if (status === "reconnecting") {
      dom.connStatus.classList.add("is-reconnecting");
      dom.connLabel.textContent = "reconnecting...";
    } else {
      dom.connStatus.classList.add("is-offline");
      dom.connLabel.textContent = "offline";
    }
  }

  // =========================================================================
  // API Client
  // =========================================================================

  class ApiError extends Error {
    constructor(message, status, body) {
      super(message);
      this.status = status;
      this.body = body;
    }
  }

  function buildHeaders(extra) {
    const headers = Object.assign({}, extra || {});
    const safeAgent = sanitizeAgentName(state.agentName);
    if (safeAgent) {
      headers["X-Canvas-Agent"] = safeAgent;
    }
    return headers;
  }

  async function parseResponse(res) {
    let data = null;
    const ct = res.headers.get("content-type") || "";
    if (ct.includes("application/json")) {
      try {
        data = await res.json();
      } catch (_) {
        data = null;
      }
    } else {
      const txt = await res.text();
      if (txt) {
        try {
          data = JSON.parse(txt);
        } catch (_) {
          data = { error: txt };
        }
      }
    }
    if (!res.ok) {
      const msg =
        (data && (data.error || data.message)) ||
        `Request failed (${res.status})`;
      if (res.status === 401 && state.auth.authRequired) {
        handleUnauthorized();
      }
      throw new ApiError(msg, res.status, data);
    }
    return data || {};
  }

  // Pictures and event streams cannot carry a header, so the address names the board.
  function onBoard(url) {
    if (!state.board) return url;
    return `${url}${url.includes("?") ? "&" : "?"}board=${encodeURIComponent(state.board)}`;
  }

  async function apiGet(path) {
    const res = await fetch(path, {
      method: "GET",
      credentials: "same-origin",
      headers: buildHeaders(),
    });
    return parseResponse(res);
  }

  async function apiPost(op, body, projectOverride) {
    const proj = projectOverride !== undefined ? projectOverride : state.project;
    const qs = proj ? `?project=${encodeURIComponent(proj)}` : "";
    const writes = !READ_OPS.has(op);
    const text = JSON.stringify(body || {});
    try {
      const res = await fetch(onBoard(`/api/${op}${qs}`), {
        method: "POST",
        credentials: "same-origin",
        headers: buildHeaders({ "Content-Type": "application/json" }),
        body: text,
        // The last change still arrives when the page is closed right after it.
        keepalive: writes && text.length < 30000,
      });
      const data = await parseResponse(res);
      if (writes) noteSaveSucceeded();
      return data;
    } catch (err) {
      // A rejected request (4xx) is an answer; a 5xx or no answer at all is a save that did
      // not happen, and that must stay visible.
      if (writes && !(err instanceof ApiError && err.status < 500)) {
        noteSaveFailed(err);
      }
      throw err;
    }
  }

  // =========================================================================
  // Save health: failed saves stay visible, survive a reload, and can be retried
  // =========================================================================

  function errorInfo(err) {
    const body = err && err.body && typeof err.body === "object" ? err.body : {};
    const reached = err instanceof ApiError;
    return {
      message: reached
        ? err.message || "The server could not complete the request."
        : "The server could not be reached.",
      path: typeof body.path === "string" ? body.path : null,
      hint: typeof body.hint === "string" ? body.hint : null,
    };
  }

  function errorDetail(info) {
    if (!info) return "";
    const lines = [info.message];
    if (info.path && !info.message.includes(info.path)) lines.push(info.path);
    if (info.hint) lines.push(info.hint);
    return lines.join("\n");
  }

  function noteSaveFailed(err) {
    state.saveError = errorInfo(err);
    renderSaveHealth();
  }

  function noteSaveSucceeded() {
    if (!state.saveError) return;
    if (state.unsaved.size === 0) {
      state.saveError = null;
      renderSaveHealth();
    } else {
      // Saving works again: send what was held back.
      retryUnsaved();
    }
  }

  function unsavedKey(project) {
    return STORAGE_UNSAVED + (state.board ? `${state.board}/` : "") + project;
  }

  function persistUnsaved(extra = []) {
    try {
      const key = unsavedKey(state.project);
      const entries = Array.from(state.unsaved.values()).concat(extra);
      if (entries.length === 0) {
        localStorage.removeItem(key);
      } else {
        localStorage.setItem(key, JSON.stringify(entries));
      }
    } catch (_) {
      // storage unavailable: the edits still live in this tab
    }
  }

  // Keeps a drawing for a project that is no longer the one on screen.
  function storeUnsavedFor(project, entry) {
    try {
      const list = safeJsonParse(localStorage.getItem(unsavedKey(project)) || "");
      const kept = Array.isArray(list) ? list : [];
      localStorage.setItem(unsavedKey(project), JSON.stringify(kept.concat([entry])));
    } catch (_) {
      // storage unavailable
    }
  }

  // Unsaved changes from an earlier visit to this project (a reload, a crashed tab).
  function loadStoredUnsaved() {
    state.unsaved = new Map();
    try {
      const list = safeJsonParse(localStorage.getItem(unsavedKey(state.project)) || "");
      if (!Array.isArray(list)) return;
      for (const entry of list) {
        if (!entry || typeof entry.id !== "string") continue;
        if (entry.patch && typeof entry.patch === "object") {
          state.unsaved.set(entry.id, { id: entry.id, patch: entry.patch, at: entry.at || 0 });
        } else if (entry.add && typeof entry.add === "object") {
          state.unsaved.set(entry.id, { id: entry.id, add: entry.add, at: entry.at || 0 });
        }
      }
    } catch (_) {
      // ignore storage errors
    }
  }

  // Lays unsaved changes over a board that just came from the server, so a reload or a live
  // update never silently puts a card back where the disk still has it, or drops a new drawing.
  function applyUnsavedTo(cards) {
    const byId = new Map(cards.map((card) => [card.id, card]));
    for (const [id, patch] of state.saving) {
      if (byId.has(id)) Object.assign(byId.get(id), patch);
    }
    if (state.typedCard) cards.push(state.typedCard);
    for (const [id, entry] of Array.from(state.adding.entries())) {
      if (entry.card && (byId.has(entry.card.id) || Date.now() > entry.until)) {
        state.adding.delete(id);
      } else if (entry.card) {
        cards.push(entry.card); // this snapshot is older than the answer to our request
      } else {
        const twin = findTwin(cards, entry.add);
        if (!twin) cards.push(localCard(entry));
        else if (state.selectedIds.delete(id)) state.selectedIds.add(twin.id);
      }
    }
    let dropped = false;
    for (const [id, entry] of Array.from(state.unsaved.entries())) {
      const card = byId.get(id);
      if (entry.add) {
        if (findTwin(cards, entry.add)) {
          // The request got through, only its answer was lost.
          state.unsaved.delete(id);
          dropped = true;
        } else {
          cards.push(localCard(entry));
        }
      } else if (card) {
        Object.assign(card, entry.patch);
      } else {
        // The card is gone on the server; there is nothing left to save.
        state.unsaved.delete(id);
        dropped = true;
      }
    }
    if (dropped) persistUnsaved();
  }

  // Sends a card's new position; a failure keeps it queued, marked and stored.
  function saveCardLayout(id, patch) {
    const held = state.unsaved.get(id);
    const merged = Object.assign({}, held ? held.patch : null, patch);
    const entry = { id, patch: merged, at: Date.now() };
    const project = state.project;
    const sent = Object.assign({}, state.saving.get(id), merged);
    state.saving.set(id, sent);
    const isOver = () => {
      if (state.saving.get(id) === sent) state.saving.delete(id);
      return state.project !== project;
    };
    return apiPost("card.update", Object.assign({ id }, merged), project)
      .then(() => {
        if (isOver()) return;
        if (state.unsaved.get(id) === entry || state.unsaved.get(id) === held) {
          state.unsaved.delete(id);
          persistUnsaved();
        }
        if (state.unsaved.size === 0) state.saveError = null;
        renderSaveHealth();
      })
      .catch((err) => {
        if (isOver()) {
          if (!wasRefused(err)) storeUnsavedFor(project, entry);
          return;
        }
        if (err instanceof ApiError && err.status < 500) {
          // The server answered and said no (card deleted, bad value): nothing to retry.
          state.unsaved.delete(id);
          persistUnsaved();
          renderSaveHealth();
          showToast(err.message || "Could not change the card", { color: "var(--danger)" });
          return;
        }
        state.unsaved.set(id, entry);
        persistUnsaved();
        renderSaveHealth();
        scheduleSaveRetry();
      });
  }

  function scheduleSaveRetry() {
    if (state.saveRetryTimer || state.unsaved.size === 0) return;
    state.saveRetryTimer = setTimeout(() => {
      state.saveRetryTimer = null;
      retryUnsaved();
    }, SAVE_RETRY_MS);
  }

  async function retryUnsaved() {
    if (state.retryingSaves || state.unsaved.size === 0) return;
    state.retryingSaves = true;
    renderSaveHealth();
    const project = state.project;
    try {
      if (Array.from(state.unsaved.values()).some((entry) => entry.add)) {
        // A new card sent twice would be on the board twice: see first which ones arrived.
        try {
          const board = await apiPost("board.get", {}, project);
          if (state.project !== project) return;
          for (const entry of Array.from(state.unsaved.values())) {
            const twin = entry.add && findTwin(board.cards || [], entry.add);
            if (twin) adoptCard(entry, twin);
          }
        } catch (err) {
          state.saveError = errorInfo(err);
          return;
        }
      }
      for (const entry of Array.from(state.unsaved.values())) {
        if (state.project !== project) return;
        if (state.unsaved.get(entry.id) !== entry) continue;
        try {
          const saved = await fetchSave(entry, project);
          if (entry.add) {
            if (state.project === project) adoptCard(entry, saved);
          } else if (state.unsaved.get(entry.id) === entry) {
            state.unsaved.delete(entry.id);
          }
        } catch (err) {
          if (wasRefused(err)) {
            state.unsaved.delete(entry.id);
            if (entry.add) {
              dropLocalCard(entry.id);
              showToast(err.message || "Could not add the drawing", { color: "var(--danger)" });
            }
          } else {
            state.saveError = errorInfo(err);
            break; // the same failure would hit every other card
          }
        }
      }
    } finally {
      state.retryingSaves = false;
      if (state.project === project) {
        persistUnsaved();
        if (state.unsaved.size === 0) {
          state.saveError = null;
          showToast("All changes saved");
          retryFailedArtboards();
        } else {
          scheduleSaveRetry();
        }
        renderSaveHealth();
      }
    }
  }

  // One queued save, without going through the save-health hooks in apiPost (retryUnsaved
  // does its own bookkeeping).
  async function fetchSave(entry, project) {
    const qs = `?project=${encodeURIComponent(project)}`;
    const res = await fetch(onBoard(`/api/${entry.add ? "card.add" : "card.update"}${qs}`), {
      method: "POST",
      credentials: "same-origin",
      headers: buildHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify(entry.add || Object.assign({ id: entry.id }, entry.patch)),
    });
    return parseResponse(res);
  }

  // The server looked at the request and said no. A lost session (401) is not that: the change
  // can still be saved after signing in again.
  function wasRefused(err) {
    return err instanceof ApiError && err.status < 500 && err.status !== 401;
  }

  function unsavedLayoutText() {
    const rows = Array.from(state.unsaved.values()).map((entry) => {
      if (entry.add) return Object.assign({ new: true }, entry.add);
      const card = getCard(entry.id);
      return Object.assign(
        { id: entry.id, code: (card && card.code) || null, title: card ? cardLabel(card) : null },
        entry.patch
      );
    });
    return JSON.stringify({ project: state.project, unsaved: rows }, null, 2);
  }

  async function copyUnsavedLayout() {
    const text = unsavedLayoutText();
    try {
      await navigator.clipboard.writeText(text);
      showToast("Copied the unsaved layout");
    } catch (_) {
      window.prompt("Copy the unsaved layout:", text);
    }
  }

  function dismissSaveHealth() {
    if (state.unsaved.size > 0) {
      const n = state.unsaved.size;
      const ok = window.confirm(
        `Discard ${n} unsaved ${n === 1 ? "change" : "changes"}? The board goes back to how it was last saved.`
      );
      if (!ok) return;
      state.unsaved.clear();
      persistUnsaved();
      state.saveError = null;
      renderSaveHealth();
      loadBoard({ fit: false });
      return;
    }
    state.saveError = null;
    renderSaveHealth();
  }

  function renderSaveHealth() {
    const n = state.unsaved.size;
    const load = state.loadError;
    const visible = Boolean(load) || n > 0 || Boolean(state.saveError);
    dom.saveBanner.classList.toggle("is-hidden", !visible);
    dom.saveBanner.classList.toggle("is-error", Boolean(load));
    if (load) {
      dom.saveBannerTitle.textContent =
        state.cards.length > 0
          ? "Could not reload the board. Showing the last version that loaded."
          : "Could not load the board.";
      dom.saveBannerDetail.textContent = errorDetail(load);
    } else if (n > 0) {
      dom.saveBannerTitle.textContent =
        n === 1 ? "1 change is not saved" : `${n} changes are not saved`;
      dom.saveBannerDetail.textContent =
        errorDetail(state.saveError) ||
        "These changes were not saved earlier. Retry to save them, or discard them.";
    } else if (state.saveError) {
      dom.saveBannerTitle.textContent = "The last change was not saved";
      dom.saveBannerDetail.textContent = errorDetail(state.saveError);
    }
    dom.saveBannerRetry.classList.toggle("is-hidden", !load && n === 0);
    dom.saveBannerRetry.disabled = state.retryingSaves;
    dom.saveBannerRetry.textContent = state.retryingSaves ? "Retrying..." : "Retry";
    dom.saveBannerCopy.classList.toggle("is-hidden", n === 0);
    dom.saveBannerDiscard.classList.toggle("is-hidden", Boolean(load) && n === 0);
    dom.saveBannerDiscard.textContent = n > 0 ? "Discard" : "Dismiss";
    for (const [id, node] of state.cardDom.entries()) {
      node.classList.toggle("is-unsaved", state.unsaved.has(id));
    }
    renderConnStatus();
  }

  async function apiAuthPost(path, body) {
    const res = await fetch(path, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body || {}),
    });
    return parseResponse(res);
  }

  // =========================================================================
  // Auth Flow
  // =========================================================================

  function showAuthScreen(errorMsg) {
    disconnectSse();
    dom.authScreen.classList.remove("is-hidden");
    dom.authName.value = state.agentName;
    if (errorMsg) {
      dom.authError.textContent = errorMsg;
      dom.authError.classList.remove("is-hidden");
    } else {
      dom.authError.textContent = "";
      dom.authError.classList.add("is-hidden");
    }
    setTimeout(() => dom.authToken.focus(), 30);
  }

  function hideAuthScreen() {
    dom.authScreen.classList.add("is-hidden");
    dom.authToken.value = "";
    dom.authError.classList.add("is-hidden");
  }

  function handleUnauthorized() {
    state.auth.authenticated = false;
    showAuthScreen("Session expired. Please sign in again.");
  }

  async function checkAuthAndBoot() {
    try {
      state.board = new URLSearchParams(window.location.search).get("board");
      const me = await apiGet(onBoard("/api/auth/me"));
      if (me.board) state.board = me.board;
      state.auth = {
        authRequired: Boolean(me.authRequired),
        authenticated: me.authenticated !== false,
        defaultProject: me.defaultProject || "default",
        publicUrl: me.publicUrl || null,
      };
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        state.auth = {
          authRequired: false,
          authenticated: true,
          defaultProject: "default",
          publicUrl: null,
        };
      } else {
        showToast(err.message || "Could not reach canvas server", { color: "var(--danger)" });
        return;
      }
    }

    if (state.auth.authRequired && !state.auth.authenticated) {
      showAuthScreen();
      return;
    }

    hideAuthScreen();
    await bootWorkspace();
  }

  async function onAuthSubmit(e) {
    e.preventDefault();
    const token = dom.authToken.value.trim();
    if (!token) {
      dom.authError.textContent = "Please enter your access token.";
      dom.authError.classList.remove("is-hidden");
      dom.authToken.focus();
      return;
    }
    const name = sanitizeAgentName(dom.authName.value);
    state.agentName = name;
    try {
      localStorage.setItem(STORAGE_AGENT, name);
    } catch (_) {
      // ignore
    }

    dom.authSubmit.disabled = true;
    dom.authError.classList.add("is-hidden");
    try {
      const res = await apiAuthPost("/api/auth/login", { token });
      if (res && res.authenticated !== false) {
        state.auth.authenticated = true;
        hideAuthScreen();
        await bootWorkspace();
      } else {
        dom.authError.textContent = "Invalid access token.";
        dom.authError.classList.remove("is-hidden");
      }
    } catch (err) {
      dom.authError.textContent =
        err.status === 401
          ? "Invalid access token. Please try again."
          : err.message || "Sign in failed.";
      dom.authError.classList.remove("is-hidden");
    } finally {
      dom.authSubmit.disabled = false;
    }
  }

  async function onSignOut() {
    disconnectSse();
    try {
      await apiAuthPost("/api/auth/logout", {});
    } catch (_) {
      // proceed to auth gate regardless
    }
    state.auth.authenticated = false;
    showAuthScreen();
  }

  // =========================================================================
  // Projects & Workspace Boot
  // =========================================================================

  async function loadProjects() {
    try {
      const res = await apiPost("projects.list", {}, "");
      if (Array.isArray(res.projects)) {
        state.projects = res.projects;
        state.deletedBoards = res.deleted || [];
      }
    } catch (_) {
      // Fallback if server doesn't list projects yet
      if (!state.projects.length) {
        state.projects = [{ name: state.auth.defaultProject || "default", isDefault: true }];
      }
    }
  }

  function renderBoardName() {
    dom.boardName.textContent = state.project;
    dom.btnBoards.title = `Boards. This one is ${state.project}`;
    document.title = `${state.project} · Napkin Canvas`;
  }

  async function bootWorkspace() {
    if (!state.board) {
      // Just signed in: only now does the server say which board this is.
      try {
        const me = await apiGet("/api/auth/me");
        state.board = me.board || null;
        state.auth.defaultProject = me.defaultProject || state.auth.defaultProject;
      } catch (_) {
        // an older server has one board
      }
    }
    await loadProjects();
    const params = new URLSearchParams(window.location.search);
    const requested = (params.get("project") || "").trim();
    const defaultProj =
      state.auth.defaultProject ||
      (state.projects.find((p) => p.isDefault) || state.projects[0] || { name: "default" }).name;
    const initial = requested || defaultProj;
    await switchProject(initial, { fit: true });
  }

  async function switchProject(projectName, opts = {}) {
    if (!projectName) return;
    closeTyping();
    flushCardNudge();
    exitArtboardEdit({ silent: true });
    const sameProject = state.project === projectName && state.cardDom.size > 0;
    state.selectedIds.clear();
    cancelDraft();
    if (!sameProject) {
      state.undoStack = [];
      state.redoStack = [];
      state.adding.clear();
      state.saving.clear();
      state.sources.clear();
      state.erasingIds.clear();
    }
    state.deletingIds.clear();
    state.project = projectName;
    state.hasFittedProject = sameProject && state.hasFittedProject;
    renderBoardName();
    noteOpened(projectName);

    try {
      const url = new URL(window.location.href);
      url.searchParams.set("project", projectName);
      if (state.board) url.searchParams.set("board", state.board);
      window.history.replaceState(null, "", url.toString());
    } catch (_) {
      // ignore
    }

    if (!sameProject) {
      // Another project's cards cannot stand in for this one: clear them. Reloading the same
      // project keeps what is on screen until the new board has actually arrived.
      for (const node of state.cardDom.values()) node.remove();
      state.cardDom.clear();
      for (const node of state.cursorDom.values()) node.remove();
      state.cursorDom.clear();
      dom.edgesGroup.textContent = "";
      for (const btn of state.markDom.values()) btn.remove();
      state.markDom.clear();
      state.inspects.clear();
      state.marks = [];
      state.cards = [];
      state.edges = [];
      state.areas = [];
      state.saveError = null;
      loadStoredUnsaved();
    }

    await loadBoard(opts);
    connectSse();
  }

  // Fetches the board. On failure the last board that loaded stays on screen, with the reason
  // and a Retry in the banner.
  async function loadBoard(opts = {}) {
    const project = state.project;
    try {
      const data = await apiPost("board.get", {});
      if (state.project !== project) return;
      state.loadError = null;
      state.cards = Array.isArray(data.cards) ? data.cards : [];
      state.edges = Array.isArray(data.edges) ? data.edges : [];
      state.areas = Array.isArray(data.areas) ? data.areas : [];
      state.agents = Array.isArray(data.agents) ? data.agents : [];
      state.claims = Array.isArray(data.claims) ? data.claims : [];
      if (data.selection) state.selection = data.selection;
      applyUnsavedTo(state.cards);
      renderBoard();
      renderPresence();
      if (opts.fit !== false) {
        fitAll(false);
        state.hasFittedProject = true;
      }
      retryFailedArtboards();
      if (state.unsaved.size > 0) scheduleSaveRetry();
      if (state.sse && state.sse.readyState === EventSource.CLOSED) connectSse();
    } catch (err) {
      if (state.project !== project) return;
      state.loadError = errorInfo(err);
    }
    renderSaveHealth();
  }

  // =========================================================================
  // Real-time SSE Stream
  // =========================================================================

  function disconnectSse() {
    if (state.sseReconnectTimer) {
      clearTimeout(state.sseReconnectTimer);
      state.sseReconnectTimer = null;
    }
    if (state.sse) {
      state.sse.close();
      state.sse = null;
    }
  }

  function connectSse() {
    disconnectSse();
    setConnStatus("reconnecting");
    const url = onBoard(`/api/events?project=${encodeURIComponent(state.project)}`);
    const es = new EventSource(url, { withCredentials: true });
    state.sse = es;

    es.addEventListener("open", () => {
      setConnStatus("live");
    });

    es.addEventListener("error", () => {
      if (state.sse !== es) return;
      setConnStatus("reconnecting");
      // The browser retries a dropped stream by itself, but gives up for good when the server
      // answers with an error (for example while the board cannot be read). Try again then.
      if (es.readyState === EventSource.CLOSED && !state.sseReconnectTimer) {
        state.sseReconnectTimer = setTimeout(() => {
          state.sseReconnectTimer = null;
          if (state.sse === es) connectSse();
        }, 5000);
      }
      // Check if session expired when auth is enabled
      if (state.auth.authRequired) {
        apiGet("/api/auth/me")
          .then((me) => {
            if (me.authRequired && !me.authenticated) {
              handleUnauthorized();
            }
          })
          .catch(() => {});
      }
    });

    es.addEventListener("ping", () => {
      setConnStatus("live");
    });

    es.addEventListener("board", (evt) => {
      setConnStatus("live");
      const payload = safeJsonParse(evt.data);
      if (!payload || !payload.board) return;
      if (payload.project && payload.project !== state.project) return;
      const prevEditCard = state.edit.cardId ? getCard(state.edit.cardId) : null;
      const prevRev = prevEditCard ? prevEditCard.revision : null;

      state.cards = Array.isArray(payload.board.cards) ? payload.board.cards : [];
      state.edges = Array.isArray(payload.board.edges) ? payload.board.edges : [];
      state.areas = Array.isArray(payload.areas) ? payload.areas : [];
      // A snapshot is the board as saved: positions still waiting to be saved go back on top.
      applyUnsavedTo(state.cards);
      if (state.loadError) {
        state.loadError = null;
      }

      // Prune deleted IDs from selection
      const validIds = new Set(state.cards.map((c) => c.id));
      for (const id of Array.from(state.selectedIds)) {
        if (!validIds.has(id)) state.selectedIds.delete(id);
      }
      if (!validIds.has(state.hoverCardId)) state.hoverCardId = null;

      renderBoard();
      if (!state.hasFittedProject && state.cards.length > 0) {
        fitAll(false);
        state.hasFittedProject = true;
      }

      if (state.edit.cardId) {
        const nextCard = getCard(state.edit.cardId);
        if (!nextCard) {
          exitArtboardEdit({ silent: true });
        } else if (nextCard.revision && nextCard.revision !== prevRev) {
          refreshActiveInspect();
        }
      }
    });

    es.addEventListener("artboard_reloaded", (evt) => {
      setConnStatus("live");
      const payload = safeJsonParse(evt.data);
      if (!payload) return;
      if (payload.project && payload.project !== state.project) return;
      const cardId = payload.card_id || payload.cardId;
      const revision = payload.revision;
      if (!cardId) return;
      const card = getCard(cardId);
      if (card) {
        if (revision) card.revision = revision;
        const node = state.cardDom.get(cardId);
        if (node) {
          const img = node.querySelector(".artboard-img");
          const frame = node.querySelector(".artboard-frame");
          if (img && frame) {
            updateArtboardImage(img, frame, card, true);
          }
        }
      }
      if (state.edit.cardId === cardId) refreshActiveInspect();
    });

    es.addEventListener("presence", (evt) => {
      setConnStatus("live");
      const payload = safeJsonParse(evt.data);
      if (!payload) return;
      if (payload.project && payload.project !== state.project) return;
      state.agents = Array.isArray(payload.agents) ? payload.agents : [];
      state.claims = Array.isArray(payload.claims) ? payload.claims : [];
      renderPresence();
      updateCardsPresenceChrome();
      if (state.edit.cardId) renderOverlay();
    });

    es.addEventListener("selection", (evt) => {
      const payload = safeJsonParse(evt.data);
      if (!payload || !payload.selection) return;
      if (payload.project && payload.project !== state.project) return;
      state.selection = payload.selection;
    });

    es.addEventListener("broadcast", (evt) => {
      const payload = safeJsonParse(evt.data);
      if (!payload || !payload.message) return;
      if (payload.project && payload.project !== state.project) return;
      const msg = payload.message;
      showToast(msg.text || "", {
        agent: msg.agent || "Agent",
        color: agentColorOf(msg.agent),
        cardId: msg.cardId || null,
        duration: 9000,
      });
    });
  }

  function safeJsonParse(raw) {
    try {
      return JSON.parse(raw);
    } catch (_) {
      return null;
    }
  }

  // =========================================================================
  // Camera, Adaptive Dot Grid & Scale Buckets
  // =========================================================================

  function applyCamera() {
    const { x, y, z } = state.camera;
    const invZ = 1 / z;
    dom.stage.style.transform = `translate3d(${x}px, ${y}px, 0) scale(${z})`;
    dom.stage.style.setProperty("--inv-z", String(invZ));
    dom.stage.style.setProperty("--tab-scale", String(clamp(0.8 * invZ, 1, 6)));

    // Adaptive dot-grid spacing: keep screen dot spacing cleanly between 16px and 38px
    let step = 32;
    while (step * z < 16) step *= 2;
    while (step * z > 38) step /= 2;
    const sizePx = step * z;
    const gx = ((x % sizePx) + sizePx) % sizePx;
    const gy = ((y % sizePx) + sizePx) % sizePx;
    const dotR = z < 0.28 ? 0.9 : 1.15;

    dom.viewport.style.setProperty("--grid-size", `${sizePx.toFixed(2)}px`);
    dom.viewport.style.setProperty("--grid-x", `${gx.toFixed(2)}px`);
    dom.viewport.style.setProperty("--grid-y", `${gy.toFixed(2)}px`);
    dom.viewport.style.setProperty("--grid-dot-r", `${dotR}px`);

    dom.btnZoomReset.textContent = `${Math.round(z * 100)}%`;

    scheduleArtboardScaleRefresh();
    renderOverlay();
    scheduleMap();
  }

  function scheduleArtboardScaleRefresh() {
    if (state.zoomBucketTimer) clearTimeout(state.zoomBucketTimer);
    state.zoomBucketTimer = setTimeout(() => {
      state.zoomBucketTimer = null;
      const bucket = currentScaleBucket();
      for (const card of state.cards) {
        if (card.kind !== "artboard") continue;
        const node = state.cardDom.get(card.id);
        if (!node) continue;
        const img = node.querySelector(".artboard-img");
        const frame = node.querySelector(".artboard-frame");
        if (img && frame && img.dataset.bucket !== String(bucket)) {
          updateArtboardImage(img, frame, card, false);
        }
      }
    }, 180);
  }

  function cancelCameraAnim() {
    if (state.cameraAnim) {
      cancelAnimationFrame(state.cameraAnim);
      state.cameraAnim = null;
    }
  }

  function animateCameraTo(target, durationMs = 260) {
    cancelCameraAnim();
    const start = { x: state.camera.x, y: state.camera.y, z: state.camera.z };
    const t0 = performance.now();
    const step = (now) => {
      const p = clamp((now - t0) / durationMs, 0, 1);
      const ease = 1 - Math.pow(1 - p, 3);
      state.camera.x = start.x + (target.x - start.x) * ease;
      state.camera.y = start.y + (target.y - start.y) * ease;
      state.camera.z = start.z + (target.z - start.z) * ease;
      applyCamera();
      if (p < 1) {
        state.cameraAnim = requestAnimationFrame(step);
      } else {
        state.cameraAnim = null;
      }
    };
    state.cameraAnim = requestAnimationFrame(step);
  }

  function zoomAroundScreenPoint(factor, clientX, clientY) {
    cancelCameraAnim();
    const rect = dom.viewport.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const oldZ = state.camera.z;
    const newZ = clamp(oldZ * factor, MIN_ZOOM, MAX_ZOOM);
    const ratio = newZ / oldZ;
    state.camera.x = sx - (sx - state.camera.x) * ratio;
    state.camera.y = sy - (sy - state.camera.y) * ratio;
    state.camera.z = newZ;
    applyCamera();
  }

  function zoomBy(factor) {
    const rect = dom.viewport.getBoundingClientRect();
    zoomAroundScreenPoint(factor, rect.left + rect.width * 0.5, rect.top + rect.height * 0.5);
  }

  function resetZoomTo100() {
    const rect = dom.viewport.getBoundingClientRect();
    const cx = rect.width * 0.5;
    const cy = rect.height * 0.5;
    const wx = (cx - state.camera.x) / state.camera.z;
    const wy = (cy - state.camera.y) / state.camera.z;
    animateCameraTo({ x: cx - wx, y: cy - wy, z: 1.0 }, 200);
  }

  function computeFitCamera(cards, maxZoom = 1) {
    const rect = dom.viewport.getBoundingClientRect();
    const [padTop, padBottom, padSide] = rect.width < 720 ? [72, 130, 20] : [96, 96, 96];
    const covered = state.edit.cardId && rect.width >= 720 ? 200 : 0; // by the inspector
    const vw = Math.max(200, rect.width);
    const vh = Math.max(200, rect.height);
    if (!cards.length) {
      return { x: vw * 0.15, y: vh * 0.15, z: 0.65 };
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const c of cards) {
      minX = Math.min(minX, c.x);
      minY = Math.min(minY, c.y - 28);
      maxX = Math.max(maxX, c.x + Math.max(c.w || 100, 1));
      maxY = Math.max(maxY, c.y + Math.max(c.h || 100, 1));
    }
    const bw = Math.max(100, maxX - minX);
    const bh = Math.max(100, maxY - minY);
    const availW = Math.max(120, vw - padSide * 2 - covered);
    const availH = Math.max(120, vh - padTop - padBottom);
    const z = clamp(Math.min(availW / bw, availH / bh), MIN_ZOOM, maxZoom);
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const centerScreenX = (vw - covered) * 0.5;
    const centerScreenY = padTop + availH * 0.5;
    return {
      x: centerScreenX - cx * z,
      y: centerScreenY - cy * z,
      z,
    };
  }

  function fitAll(animate = true) {
    const target = computeFitCamera(shownCards());
    if (animate) {
      animateCameraTo(target, 280);
    } else {
      cancelCameraAnim();
      state.camera = target;
      applyCamera();
    }
  }

  function fitSelection() {
    const cards = state.cards.filter((card) => state.selectedIds.has(card.id));
    if (cards.length > 0) animateCameraTo(computeFitCamera(cards, 4), 280);
  }

  function focusCard(cardId, opts = {}) {
    const card = getCard(cardId);
    if (!card) return;
    const rect = dom.viewport.getBoundingClientRect();
    const inspectorW =
      opts.accountForInspector && window.innerWidth > 720 ? 290 : 0;
    const availW = Math.max(160, rect.width - inspectorW - 110);
    // On a phone the inspector is a sheet over the lower part.
    const sheetH = opts.accountForInspector && window.innerWidth <= 720 ? rect.height * 0.42 : 0;
    const availH = Math.max(160, rect.height - sheetH - 170);
    const z = clamp(
      Math.min(availW / Math.max(card.w, 120), availH / Math.max(card.h, 120)),
      0.25,
      1.6
    );
    const cx = card.x + card.w * 0.5;
    const cy = card.y + card.h * 0.5;
    const targetX = (rect.width - inspectorW) * 0.5 - cx * z;
    const targetY = (rect.height - sheetH) * 0.5 - cy * z;
    animateCameraTo({ x: targetX, y: targetY, z }, 280);
  }

  function focusPoint(wx, wy) {
    const rect = dom.viewport.getBoundingClientRect();
    const z = clamp(state.camera.z, 0.45, 1.25);
    animateCameraTo(
      {
        x: rect.width * 0.5 - wx * z,
        y: rect.height * 0.5 - wy * z,
        z,
      },
      260
    );
  }

  // =========================================================================
  // Flicker-free Artboard Image Loader
  // =========================================================================

  function updateArtboardImage(img, frame, card, forceReload) {
    const bucket = currentScaleBucket();
    const nextUrl = artboardRenderUrl(card, bucket);
    if (!forceReload && img.dataset.currentUrl === nextUrl) {
      return;
    }
    if (!forceReload && img.dataset.pendingUrl === nextUrl) {
      return;
    }
    // A render that just failed is not asked for again on every repaint.
    if (
      !forceReload &&
      img.dataset.failedUrl === nextUrl &&
      Date.now() - Number(img.dataset.failedAt || 0) < RENDER_RETRY_MS
    ) {
      return;
    }
    img.dataset.pendingUrl = nextUrl;
    img.dataset.bucket = String(bucket);

    const loaded = () => {
      if (img.dataset.pendingUrl !== nextUrl) return;
      img.dataset.currentUrl = nextUrl;
      delete img.dataset.pendingUrl;
      delete img.dataset.failedUrl;
      frame.classList.remove("is-loading");
      clearArtboardError(frame);
      settleGhost(card.id);
    };
    const failed = () => {
      if (img.dataset.pendingUrl !== nextUrl) return;
      // Forget the pending URL, or the same request would be skipped forever.
      delete img.dataset.pendingUrl;
      img.dataset.failedUrl = nextUrl;
      img.dataset.failedAt = String(Date.now());
      frame.classList.remove("is-loading");
      showArtboardError(img, frame, card.id, nextUrl);
      settleGhost(card.id);
    };

    if (!img.dataset.currentUrl) {
      frame.classList.add("is-loading");
      img.onload = loaded;
      img.onerror = failed;
      img.src = nextUrl;
      return;
    }

    // Offscreen preload -> swap on onload for zero flicker
    const pre = new Image();
    pre.decoding = "async";
    pre.onload = () => {
      if (img.dataset.pendingUrl === nextUrl) {
        img.onload = null;
        img.onerror = null;
        img.src = nextUrl;
        loaded();
      }
    };
    pre.onerror = failed;
    pre.src = nextUrl;
  }

  // An artboard that could not be rendered says so on the card, with the server's reason and a
  // Retry. If an older picture is on screen it stays, under a note that it is out of date.
  function showArtboardError(img, frame, cardId, url) {
    let box = frame.querySelector(".artboard-error");
    if (!box) {
      box = document.createElement("div");
      box.className = "artboard-error";
      const title = document.createElement("div");
      title.className = "artboard-error-title";
      const detail = document.createElement("div");
      detail.className = "artboard-error-detail";
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "artboard-retry";
      retry.textContent = "Retry";
      retry.addEventListener("pointerdown", (e) => e.stopPropagation());
      retry.addEventListener("click", (e) => {
        e.stopPropagation();
        const card = getCard(cardId);
        if (card) updateArtboardImage(img, frame, card, true);
      });
      box.append(title, detail, retry);
      frame.appendChild(box);
    }
    frame.classList.add("is-failed");
    box.querySelector(".artboard-error-title").textContent = img.dataset.currentUrl
      ? "Could not refresh this artboard"
      : "Could not render this artboard";
    const detail = box.querySelector(".artboard-error-detail");
    detail.textContent = "";
    // An <img> cannot say why it failed; ask the same URL for the server's reason.
    fetch(url, { credentials: "same-origin", headers: buildHeaders() })
      .then((res) => (res.ok ? null : res.json().catch(() => null)))
      .then((body) => {
        if (!box.isConnected || img.dataset.failedUrl !== url) return;
        if (body && body.error) {
          detail.textContent = body.code === "permission_denied"
            ? `${body.error} Access to the file was refused.`
            : body.error;
        }
      })
      .catch(() => {
        if (box.isConnected && img.dataset.failedUrl === url) {
          detail.textContent = "The server could not be reached.";
        }
      });
  }

  function clearArtboardError(frame) {
    frame.classList.remove("is-failed");
    const box = frame.querySelector(".artboard-error");
    if (box) box.remove();
  }

  function retryFailedArtboards() {
    for (const [id, node] of state.cardDom.entries()) {
      const frame = node.querySelector(".artboard-frame.is-failed");
      const img = node.querySelector(".artboard-img");
      const card = getCard(id);
      if (frame && img && card) updateArtboardImage(img, frame, card, true);
    }
  }

  // =========================================================================
  // Card, Edge, Presence & Edit Overlay Rendering
  // =========================================================================

  function renderBoard() {
    const seen = new Set();
    let artboardTotal = 0;
    findMarks();

    for (const card of state.cards) {
      seen.add(card.id);
      if (card.kind === "artboard") artboardTotal += 1;

      let el = state.cardDom.get(card.id);
      if (!el || el.dataset.kind !== card.kind) {
        if (el) el.remove();
        el = createCardElement(card);
        state.cardDom.set(card.id, el);
        if (card.kind === "area") {
          dom.layerAreas.appendChild(el);
        } else {
          dom.layerCards.appendChild(el);
        }
      }

      placeCard(el, cardLiveRect(card));
      el.classList.toggle("is-hidden", state.erasingIds.has(card.id) || state.markIds.has(card.id));

      updateCardContent(el, card);
    }

    for (const [id, node] of state.cardDom.entries()) {
      if (!seen.has(id)) {
        node.remove();
        state.cardDom.delete(id);
      }
    }
    if (state.textEdit && !seen.has(state.textEdit.id)) closeCardText();

    dom.artboardCount.textContent =
      artboardTotal === 1 ? "1 artboard" : `${artboardTotal} artboards`;

    updateCardsSelectionAndModeClasses();
    updateCardsPresenceChrome();
    renderEdges();
    renderOverlay();
    renderNotesButton();
    if (state.mark) renderMarkBubble();
  }

  function placeCard(el, r) {
    el.style.transform = `translate3d(${r.x}px, ${r.y}px, 0)`;
    el.style.width = `${Math.max(r.w || 160, 1)}px`;
    el.style.height = `${Math.max(r.h || 80, 1)}px`;
  }

  function createCardElement(card) {
    const el = document.createElement("div");
    el.className = `card card-${card.kind}`;
    el.dataset.cardId = card.id;
    el.dataset.kind = card.kind;

    if (card.kind === "artboard") {
      const strip = document.createElement("div");
      strip.className = "card-title-strip";

      const code = document.createElement("span");
      code.className = "code-pill is-hidden";

      const title = document.createElement("span");
      title.className = "card-title-text";

      const dots = document.createElement("span");
      dots.className = "card-agent-dots";

      const claimBadge = document.createElement("span");
      claimBadge.className = "claim-badge is-hidden";

      strip.append(title, code, dots, claimBadge);

      const frame = document.createElement("div");
      frame.className = "artboard-frame is-loading";

      const img = document.createElement("img");
      img.className = "artboard-img";
      img.alt = cardLabel(card);
      img.draggable = false;
      frame.appendChild(img);

      el.append(strip, frame);
    } else if (card.kind === "note" || card.kind === "idea") {
      const body = make("div", "note-body");
      body.dir = "auto";
      const footer = make("div", "note-footer");
      footer.append(make("span", "note-dot"), make("span", "note-by"), make("span", "note-code"));
      el.append(make("div", "note-pin is-hidden"), make("div", "note-title is-hidden"), body, footer);
    } else if (card.kind === "area") {
      const tab = document.createElement("div");
      tab.className = "area-tab";
      const frame = document.createElementNS(SVG_NS, "svg");
      frame.setAttribute("class", "area-frame");
      const line = document.createElementNS(SVG_NS, "rect");
      line.setAttribute("rx", "14");
      frame.appendChild(line);
      el.append(frame, tab);
    } else if (card.kind === "image") {
      const strip = document.createElement("div");
      strip.className = "card-title-strip";
      const code = document.createElement("span");
      code.className = "code-pill is-hidden";
      const title = document.createElement("span");
      title.className = "card-title-text";
      strip.append(title, code);

      const img = document.createElement("img");
      img.className = "card-image-el";
      img.draggable = false;

      el.append(strip, img);
    } else if (card.kind === "shape") {
      const svg = document.createElementNS(SVG_NS, "svg");
      svg.classList.add("shape-svg");
      const label = document.createElement("div");
      label.className = "shape-label";
      el.append(svg, label);
    } else if (card.kind === "ink") {
      const svg = document.createElementNS(SVG_NS, "svg");
      svg.classList.add("ink-svg");
      el.appendChild(svg);
    } else if (card.kind === "text") {
      const body = document.createElement("div");
      body.className = "text-body";
      body.dir = "auto";
      el.appendChild(body);
    }

    return el;
  }

  function updateCardContent(el, card) {
    if (isTypedInto(card)) return;
    if (card.kind === "artboard") {
      const codeEl = el.querySelector(".code-pill");
      const titleEl = el.querySelector(".card-title-text");
      const frame = el.querySelector(".artboard-frame");
      const img = el.querySelector(".artboard-img");

      if (card.code) {
        codeEl.textContent = card.code;
        codeEl.classList.remove("is-hidden");
      } else {
        codeEl.classList.add("is-hidden");
      }
      const label = cardLabel(card);
      titleEl.textContent = label;
      titleEl.title = label;
      img.alt = label;
      updateArtboardImage(img, frame, card, false);
    } else if (card.kind === "note" || card.kind === "idea") {
      const by = card.updatedBy || "";
      const sig = JSON.stringify([
        card.code,
        card.title,
        card.text,
        by,
        Boolean(card.pin),
        card.picked,
        card.answered,
        card.h > 70,
        state.agents.map((agent) => agent.color),
      ]);
      if (el.dataset.sig === sig) return;
      el.dataset.sig = sig;
      const title = el.querySelector(".note-title");
      title.textContent = card.title || "";
      title.classList.toggle("is-hidden", !card.title);
      renderMentionText(el.querySelector(".note-body"), card);
      el.classList.toggle("has-footer", card.h > 70);
      const dot = el.querySelector(".note-dot");
      dot.classList.toggle("is-hidden", !by);
      dot.style.setProperty("--dot-color", agentColorOf(by));
      el.querySelector(".note-by").textContent = by;
      el.querySelector(".note-code").textContent = card.code || "";
      const pin = el.querySelector(".note-pin");
      pin.classList.toggle("is-hidden", !card.pin);
      if (card.pin) pin.title = `Pinned to ${card.pin.tag || "an element"}${card.pin.line ? `, line ${card.pin.line}` : ""}`;
    } else if (card.kind === "area") {
      const tab = el.querySelector(".area-tab");
      tab.textContent = card.title || card.text || "Area";
    } else if (card.kind === "image") {
      const codeEl = el.querySelector(".code-pill");
      const titleEl = el.querySelector(".card-title-text");
      const img = el.querySelector(".card-image-el");
      if (card.code) {
        codeEl.textContent = card.code;
        codeEl.classList.remove("is-hidden");
      } else {
        codeEl.classList.add("is-hidden");
      }
      const label = cardLabel(card);
      titleEl.textContent = label;
      titleEl.title = label;
      const url = resolveImageUrl(card, state.project);
      if (url && img.dataset.src !== url) {
        img.dataset.src = url;
        img.src = url;
        img.alt = label;
      }
    } else if (card.kind === "shape") {
      renderShapeCard(el, card);
    } else if (card.kind === "ink") {
      renderInkCard(el, card);
    } else if (card.kind === "text") {
      const body = el.querySelector(".text-body");
      body.textContent = card.text || "";
      body.style.fontSize = `${textCardSize(card)}px`;
      body.style.color = inkColorValue(card.color);
    }
  }

  function renderShapeCard(el, card) {
    const sig = JSON.stringify([
      card.figure || "rect",
      card.color || "ink",
      Boolean(card.fill),
      card.w,
      card.h,
      card.text || card.title || "",
      card.points || null,
      state.theme,
    ]);
    if (el.dataset.sig === sig) return;
    el.dataset.sig = sig;
    el.classList.toggle("is-backdrop", isBackdrop(card));

    const svg = el.querySelector(".shape-svg");
    const label = el.querySelector(".shape-label");
    svg.textContent = "";
    // No viewBox: it would shrink a level line to fit a card one pixel high.
    const w = Math.max(card.w || 120, 1);
    const h = Math.max(card.h || 80, 1);

    const stroke = inkColorValue(card.color);
    const fill = card.fill ? `${stroke}26` : "none";
    const fig = card.figure || "rect";

    if (fig === "ellipse") {
      const node = document.createElementNS(SVG_NS, "ellipse");
      node.setAttribute("cx", String(w / 2));
      node.setAttribute("cy", String(h / 2));
      node.setAttribute("rx", String(Math.max(w / 2 - 2, 1)));
      node.setAttribute("ry", String(Math.max(h / 2 - 2, 1)));
      node.setAttribute("stroke", stroke);
      node.setAttribute("fill", fill);
      svg.appendChild(node);
    } else if (fig === "triangle") {
      const node = document.createElementNS(SVG_NS, "polygon");
      node.setAttribute("points", `${w / 2},2 ${w - 2},${h - 2} 2,${h - 2}`);
      node.setAttribute("stroke", stroke);
      node.setAttribute("stroke-linejoin", "round");
      node.setAttribute("fill", fill);
      svg.appendChild(node);
    } else if (fig === "diamond") {
      const node = document.createElementNS(SVG_NS, "polygon");
      node.setAttribute("points", `${w / 2},2 ${w - 2},${h / 2} ${w / 2},${h - 2} 2,${h / 2}`);
      node.setAttribute("stroke", stroke);
      node.setAttribute("stroke-linejoin", "round");
      node.setAttribute("fill", fill);
      svg.appendChild(node);
    } else if (fig === "star") {
      const pts = [];
      const cx = w / 2;
      const cy = h / 2;
      const rx = w / 2 - 3;
      const ry = h / 2 - 3;
      for (let i = 0; i < 10; i += 1) {
        const ang = -Math.PI / 2 + (i * Math.PI) / 5;
        const r = i % 2 === 0 ? 1 : 0.42;
        pts.push(`${(cx + Math.cos(ang) * rx * r).toFixed(1)},${(cy + Math.sin(ang) * ry * r + ry * 0.06).toFixed(1)}`);
      }
      const node = document.createElementNS(SVG_NS, "polygon");
      node.setAttribute("points", pts.join(" "));
      node.setAttribute("stroke", stroke);
      node.setAttribute("stroke-linejoin", "round");
      node.setAttribute("fill", fill);
      svg.appendChild(node);
    } else if (fig === "line" || fig === "arrow") {
      const p = Array.isArray(card.points) ? card.points : [];
      const [ax, ay, bx, by] =
        p.length >= 4 ? [p[0], p[1], p[p.length - 2], p[p.length - 1]] : [0, 0, w, h];
      let d = `M ${ax} ${ay} L ${bx} ${by}`;
      if (fig === "arrow") {
        // Not an SVG marker: those take their colour from where they are defined.
        const turn = Math.atan2(by - ay, bx - ax);
        const wing = (a) => `${(bx - 12 * Math.cos(a)).toFixed(1)} ${(by - 12 * Math.sin(a)).toFixed(1)}`;
        d += ` M ${wing(turn + 0.45)} L ${bx} ${by} L ${wing(turn - 0.45)}`;
      }
      const path = document.createElementNS(SVG_NS, "path");
      path.setAttribute("d", d);
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", stroke);
      path.setAttribute("stroke-linecap", "round");
      path.setAttribute("stroke-linejoin", "round");
      svg.appendChild(path);
    } else {
      const node = document.createElementNS(SVG_NS, "rect");
      node.setAttribute("x", "1.5");
      node.setAttribute("y", "1.5");
      node.setAttribute("width", String(Math.max(w - 3, 1)));
      node.setAttribute("height", String(Math.max(h - 3, 1)));
      node.setAttribute("rx", String(Math.min(Math.min(w, h) * 0.08, 10)));
      node.setAttribute("stroke", stroke);
      node.setAttribute("fill", fill);
      svg.appendChild(node);
    }

    label.textContent = card.text || card.title || "";
  }

  function renderInkCard(el, card) {
    const sig = JSON.stringify([card.points || [], card.color || "ink", card.ink || "pen", state.theme]);
    if (el.dataset.sig === sig) return;
    el.dataset.sig = sig;

    const svg = el.querySelector(".ink-svg");
    svg.textContent = "";
    const pts = Array.isArray(card.points) ? card.points : [];
    if (pts.length < 2) return;
    const marker = card.ink === "marker";
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", smoothPath(pts));
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", inkColorValue(card.color));
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("stroke-linejoin", "round");
    path.classList.toggle("is-marker", marker);
    path.setAttribute("stroke-opacity", marker ? "0.38" : "1");
    svg.appendChild(path);
  }

  // A curve through the middle of each two neighbouring points, as the Mac app draws it.
  function smoothPath(p) {
    const n = (v) => Math.round(v * 10) / 10;
    const last = p.length - (p.length % 2) - 2;
    let d = `M ${n(p[0])} ${n(p[1])}`;
    for (let i = 2; i < last; i += 2) {
      d += ` Q ${n(p[i])} ${n(p[i + 1])} ${n((p[i] + p[i + 2]) / 2)} ${n((p[i + 1] + p[i + 3]) / 2)}`;
    }
    return `${d} L ${n(p[last])} ${n(p[last + 1])}`;
  }

  function updateCardsSelectionAndModeClasses() {
    const editId = state.edit.cardId;
    for (const card of state.cards) {
      const el = state.cardDom.get(card.id);
      if (!el) continue;
      el.classList.toggle("is-selected", state.selectedIds.has(card.id) && !editId);
      el.classList.toggle("is-active-edit", editId === card.id);
      el.classList.toggle("is-dimmed", Boolean(editId && editId !== card.id && !isTypedInto(card)));
    }
    renderToolOptions();
    renderOverlay();
    scheduleMap();
  }

  function updateCardsPresenceChrome() {
    for (const card of state.cards) {
      const el = state.cardDom.get(card.id);
      if (!el) continue;

      const claim = getClaimForCard(card.id);
      el.classList.toggle("is-claimed", Boolean(claim));
      if (claim) {
        el.style.setProperty("--claim-color", agentColorOf(claim.agent));
      } else {
        el.style.removeProperty("--claim-color");
      }

      if (card.kind === "artboard") {
        const dots = el.querySelector(".card-agent-dots");
        const claimBadge = el.querySelector(".claim-badge");

        if (dots) {
          dots.textContent = "";
          const onCard = state.agents.filter((a) => a.cardId === card.id);
          for (const ag of onCard) {
            const dot = document.createElement("span");
            dot.className = "card-agent-dot";
            dot.style.backgroundColor = ag.color || agentColorOf(ag.name);
            dot.title = `${ag.name} (${STATUS_LABELS[ag.status] || ag.status || "active"})`;
            dots.appendChild(dot);
          }
        }

        if (claimBadge) {
          if (claim) {
            if (claimBadge.dataset.agent !== claim.agent) {
              claimBadge.textContent = "";
              const lockSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
              lockSvg.setAttribute("viewBox", "0 0 12 12");
              lockSvg.setAttribute("width", "10");
              lockSvg.setAttribute("height", "10");
              lockSvg.setAttribute("fill", "none");
              lockSvg.setAttribute("stroke", "currentColor");
              lockSvg.setAttribute("stroke-width", "1.4");
              lockSvg.setAttribute("aria-hidden", "true");
              lockSvg.style.marginRight = "4px";
              lockSvg.style.verticalAlign = "-1px";
              const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
              rect.setAttribute("x", "2.2");
              rect.setAttribute("y", "5.4");
              rect.setAttribute("width", "7.6");
              rect.setAttribute("height", "5.2");
              rect.setAttribute("rx", "1.4");
              const arc = document.createElementNS("http://www.w3.org/2000/svg", "path");
              arc.setAttribute("d", "M3.8 5.4V3.8a2.2 2.2 0 0 1 4.4 0v1.6");
              lockSvg.appendChild(rect);
              lockSvg.appendChild(arc);
              claimBadge.appendChild(lockSvg);
              claimBadge.appendChild(document.createTextNode(claim.agent));
              claimBadge.dataset.agent = claim.agent;
            }
            claimBadge.style.setProperty("--claim-color", agentColorOf(claim.agent));
            claimBadge.classList.remove("is-hidden");
          } else {
            delete claimBadge.dataset.agent;
            claimBadge.classList.add("is-hidden");
          }
        }
      }
    }
  }

  // Where a card is now, with the drag or the typing that is still going on.
  function cardLiveRect(card) {
    const g = state.gesture;
    const live = (g && g.rects && g.rects.get(card.id)) || (isTypedInto(card) && state.textEdit.live);
    return live || { x: card.x, y: card.y, w: card.w, h: card.h };
  }

  function renderEdges() {
    dom.edgesGroup.textContent = "";
    const byId = new Map();
    for (const c of shownCards()) byId.set(c.id, cardLiveRect(c));

    // Wires that leave one card fan out, from the highest target down.
    const fans = new Map();
    for (const edge of state.edges) {
      if (!byId.has(edge.from) || !byId.has(edge.to)) continue;
      if (!fans.has(edge.from)) fans.set(edge.from, []);
      fans.get(edge.from).push(edge.to);
    }
    const isHot = (id) => state.selectedIds.has(id) || state.hoverCardId === id;
    for (const [from, targets] of fans) {
      const middle = (id) => centerOf(byId.get(id)).y;
      targets.sort((a, b) => middle(a) - middle(b));
      targets.forEach((to, i) => {
        const path = document.createElementNS(SVG_NS, "path");
        path.setAttribute("class", isHot(from) || isHot(to) ? "edge-path is-hot" : "edge-path");
        path.setAttribute("d", wirePath(byId.get(from), byId.get(to), i - (targets.length - 1) / 2, targets.length));
        dom.edgesGroup.appendChild(path);
      });
    }
  }

  function renderPresence() {
    // 1. Top-right overlapping avatar stack + N live pill
    dom.agentAvatars.textContent = "";
    const agents = state.agents;
    const count = agents.length;

    dom.liveCountPill.classList.toggle("is-live", count > 0);
    dom.liveCountText.textContent = `${count} live`;

    for (const ag of agents) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "agent-avatar";
      if (ag.status && ag.status !== "idle") {
        btn.classList.add("is-active");
      }
      const col = ag.color || agentColorOf(ag.name);
      btn.style.setProperty("--agent-color", col);
      btn.textContent = (ag.name || "?").trim().charAt(0).toUpperCase() || "?";
      const statusTxt = STATUS_LABELS[ag.status] || ag.status || "idle";
      btn.title = `${ag.name} · ${statusTxt}${ag.note ? ` — ${ag.note}` : ""}`;
      btn.addEventListener("click", () => {
        if (ag.cardId && getCard(ag.cardId)) {
          focusCard(ag.cardId);
          showToast(`Centered on ${ag.name}`, { color: col });
        } else if (ag.cursor && Number.isFinite(ag.cursor.x) && Number.isFinite(ag.cursor.y)) {
          focusPoint(ag.cursor.x, ag.cursor.y);
          showToast(`Centered on ${ag.name}`, { color: col });
        }
      });
      dom.agentAvatars.appendChild(btn);
    }

    // 2. Live colored agent cursors on canvas (reconciled for smooth 120ms CSS transition)
    const seen = new Set();
    for (const ag of agents) {
      if (!ag.cursor || !Number.isFinite(ag.cursor.x) || !Number.isFinite(ag.cursor.y)) {
        continue;
      }
      const key = ag.name.toLowerCase();
      seen.add(key);

      let cursorEl = state.cursorDom.get(key);
      if (!cursorEl) {
        cursorEl = document.createElement("div");
        cursorEl.className = "agent-cursor";

        const inner = document.createElement("div");
        inner.className = "agent-cursor-inner";

        const svg = document.createElementNS(SVG_NS, "svg");
        svg.setAttribute("class", "agent-cursor-arrow");
        svg.setAttribute("viewBox", "0 0 18 18");
        svg.setAttribute("width", "18");
        svg.setAttribute("height", "18");
        const path = document.createElementNS(SVG_NS, "path");
        path.setAttribute("d", "M2 1.5 L15.5 8.8 L9.5 10.6 L7.3 16.5 Z");
        path.setAttribute("stroke", "#ffffff");
        path.setAttribute("stroke-width", "1.4");
        path.setAttribute("stroke-linejoin", "round");
        svg.appendChild(path);

        const pill = document.createElement("div");
        pill.className = "agent-cursor-pill";
        const nameSpan = document.createElement("span");
        nameSpan.className = "agent-cursor-name";
        const statusSpan = document.createElement("span");
        statusSpan.className = "agent-cursor-status";
        pill.append(nameSpan, statusSpan);

        inner.append(svg, pill);
        cursorEl.appendChild(inner);
        dom.layerCursors.appendChild(cursorEl);
        state.cursorDom.set(key, cursorEl);
      }

      const col = ag.color || agentColorOf(ag.name);
      cursorEl.style.transform = `translate3d(${ag.cursor.x.toFixed(1)}px, ${ag.cursor.y.toFixed(1)}px, 0)`;
      const arrowPath = cursorEl.querySelector("path");
      const pill = cursorEl.querySelector(".agent-cursor-pill");
      const nameSpan = cursorEl.querySelector(".agent-cursor-name");
      const statusSpan = cursorEl.querySelector(".agent-cursor-status");
      if (arrowPath) arrowPath.setAttribute("fill", col);
      if (pill) pill.style.backgroundColor = col;
      if (nameSpan) nameSpan.textContent = ag.name;
      if (statusSpan) {
        const st = STATUS_LABELS[ag.status] || ag.status || "";
        statusSpan.textContent = st && st !== "idle" ? `· ${st}` : "";
      }
    }

    for (const [key, node] of state.cursorDom.entries()) {
      if (!seen.has(key)) {
        node.remove();
        state.cursorDom.delete(key);
      }
    }
  }

  // =========================================================================
  // Selection Sync to Server
  // =========================================================================

  function syncSelectionToServer() {
    const payload = {
      cardIds: Array.from(state.selectedIds).filter((id) => !isNewCard(id)),
    };
    if (state.edit.cardId) {
      payload.activeArtboardId = state.edit.cardId;
      if (!payload.cardIds.includes(state.edit.cardId)) {
        payload.cardIds = [state.edit.cardId];
      }
      if (state.edit.selectedEl && state.edit.inspect) {
        const card = getCard(state.edit.cardId);
        if (card) {
          payload.element = buildElementPin(card, state.edit.inspect, state.edit.selectedEl);
        }
      }
    }
    apiPost("selection.set", payload).catch(() => {});
  }

  function selectOnly(cardId, sync = true) {
    state.selectedIds.clear();
    if (cardId) state.selectedIds.add(cardId);
    updateCardsSelectionAndModeClasses();
    renderEdges();
    if (sync) syncSelectionToServer();
  }

  function toggleSelect(cardId) {
    if (state.selectedIds.has(cardId)) {
      state.selectedIds.delete(cardId);
    } else {
      state.selectedIds.add(cardId);
    }
    updateCardsSelectionAndModeClasses();
    renderEdges();
    syncSelectionToServer();
  }

  // =========================================================================
  // Artboard Edit Mode & Right Floating Inspector
  // =========================================================================

  async function enterArtboardEdit(cardId) {
    const card = getCard(cardId);
    if (!card || card.kind !== "artboard") return;

    state.edit = Object.assign(noEdit(), { cardId });
    state.hoverCardId = null;
    state.selectedIds.clear();
    state.selectedIds.add(cardId);

    dom.modePill.textContent = "Edit Artboard · Esc";
    dom.modePill.classList.add("is-edit");
    dom.inspector.classList.remove("is-hidden");

    updateCardsSelectionAndModeClasses();
    renderInspector();
    renderOverlay();
    syncSelectionToServer();

    // Frame artboard nicely if zoomed far out or partially offscreen
    const rect = dom.viewport.getBoundingClientRect();
    const screenW = card.w * state.camera.z;
    const screenX = card.x * state.camera.z + state.camera.x;
    const screenY = card.y * state.camera.z + state.camera.y;
    if (
      screenW < 260 ||
      screenX + screenW < 80 ||
      screenX > rect.width - 80 ||
      window.innerWidth <= 720 ||
      screenY > rect.height - 80
    ) {
      focusCard(cardId, { accountForInspector: true });
    }

    await refreshActiveInspect();
  }

  function exitArtboardEdit(opts = {}) {
    if (!state.edit.cardId) return;
    closeElementText();
    flushNudge();
    state.edit = noEdit();
    dom.modePill.textContent = "Board";
    dom.modePill.classList.remove("is-edit");
    dom.inspector.classList.add("is-hidden");
    dom.layerEdit.textContent = "";
    updateCardsSelectionAndModeClasses();
    renderEdges();
    if (!opts.silent) {
      syncSelectionToServer();
    }
  }

  async function refreshActiveInspect() {
    const { cardId } = state.edit;
    if (!cardId) return;
    const asked = (state.edit.asked += 1);
    try {
      const data = await apiPost("artboard.inspect", { cardId, limit: 400, styles: true });
      // Only the newest answer counts.
      if (state.edit.cardId !== cardId || state.edit.asked !== asked) return;
      state.edit.inspect = data;
      const sel = state.edit.selectedEl;
      if (sel && state.edit.pending === 0) {
        state.edit.selectedEl = (data.elements || []).find((el) => el.selector === sel.selector) || null;
      }
      state.edit.hoverEl = null;
      renderInspector();
      renderOverlay();
    } catch (err) {
      if (state.edit.cardId === cardId) {
        showToast(err.message || "Failed to inspect artboard", { color: "var(--danger)" });
      }
    }
  }

  function artboardRectToWorldBox(card, viewport, elRect) {
    const vw = Math.max((viewport && viewport[0]) || (card.viewport && card.viewport[0]) || 1920, 1);
    const vh = Math.max((viewport && viewport[1]) || (card.viewport && card.viewport[1]) || 1080, 1);
    const sx = card.w / vw;
    const sy = card.h / vh;
    return {
      x: card.x + elRect.x * sx,
      y: card.y + elRect.y * sy,
      w: elRect.w * sx,
      h: elRect.h * sy,
    };
  }

  function hitTestActiveArtboard(clientX, clientY) {
    const cardId = state.edit.cardId;
    const inspect = state.edit.inspect;
    if (!cardId || !inspect || !Array.isArray(inspect.elements)) return null;
    const card = getCard(cardId);
    return card && elementAt(card, inspect, clientX, clientY);
  }

  function elementAt(card, inspect, clientX, clientY) {
    const world = screenToWorld(clientX, clientY);
    if (
      world.x < card.x ||
      world.x > card.x + card.w ||
      world.y < card.y ||
      world.y > card.y + card.h
    ) {
      return null;
    }

    const vp = inspect.viewport || card.viewport || [1920, 1080];
    const ax = ((world.x - card.x) / Math.max(card.w, 1)) * (vp[0] || 1920);
    const ay = ((world.y - card.y) / Math.max(card.h, 1)) * (vp[1] || 1080);

    let best = null;
    let bestArea = Infinity;
    let bestIdx = -1;
    let fallback = null;

    for (let i = 0; i < inspect.elements.length; i += 1) {
      const el = inspect.elements[i];
      const r = el.rect;
      if (!r || r.w <= 0 || r.h <= 0) continue;
      if (ax < r.x || ax > r.x + r.w || ay < r.y || ay > r.y + r.h) continue;
      const isRoot = el.tag === "html" || el.tag === "body";
      if (isRoot) {
        fallback = el;
        continue;
      }
      const area = r.w * r.h;
      if (area < bestArea - 0.5 || (Math.abs(area - bestArea) <= 0.5 && i > bestIdx)) {
        best = el;
        bestArea = area;
        bestIdx = i;
      }
    }
    return best || fallback;
  }

  function renderInspector() {
    const cardId = state.edit.cardId;
    if (!cardId) {
      dom.inspector.classList.add("is-hidden");
      return;
    }
    const card = getCard(cardId);
    if (!card) return;

    dom.inspector.classList.remove("is-hidden");
    dom.inspCardTitle.textContent = cardLabel(card);
    if (card.code) {
      dom.inspCardCode.textContent = card.code;
      dom.inspCardCode.classList.remove("is-hidden");
    } else {
      dom.inspCardCode.classList.add("is-hidden");
    }

    // Diagnostics (overflows & netFailures)
    const inspect = state.edit.inspect;
    const overflows = (inspect && Array.isArray(inspect.overflows) && inspect.overflows) || [];
    const netFailures = (inspect && Array.isArray(inspect.netFailures) && inspect.netFailures) || [];
    const hasDiag = overflows.length > 0 || netFailures.length > 0;
    dom.inspDiagnostics.classList.toggle("is-hidden", !hasDiag);

    if (overflows.length > 0) {
      dom.btnDiagOverflows.textContent =
        overflows.length === 1 ? "1 overflow" : `${overflows.length} overflows`;
      dom.btnDiagOverflows.classList.remove("is-hidden");
      dom.btnDiagOverflows.setAttribute("aria-expanded", String(state.edit.overflowOpen));
      dom.diagOverflowsList.classList.toggle("is-hidden", !state.edit.overflowOpen);
      dom.diagOverflowsList.textContent = "";
      if (state.edit.overflowOpen) {
        for (const ov of overflows) {
          const item = document.createElement("button");
          item.type = "button";
          item.className = "diag-item diag-item-btn";
          const title = document.createElement("div");
          title.className = "diag-item-title";
          title.textContent = `${ov.selector || ov.tag}${ov.line ? ` · L${ov.line}` : ""}`;
          const sub = document.createElement("div");
          sub.className = "diag-item-sub";
          const maxPx = Array.isArray(ov.overflowPx)
            ? Math.round(Math.max(...ov.overflowPx))
            : 0;
          const edges = Array.isArray(ov.edges) ? ov.edges.join(", ") : "";
          sub.textContent = `${ov.kind || "overflow"} (${edges}${maxPx ? ` +${maxPx}px` : ""})`;
          item.append(title, sub);
          item.addEventListener("click", () => {
            if (inspect && Array.isArray(inspect.elements)) {
              const found = inspect.elements.find((e) => e.selector === ov.selector);
              if (found) selectElement(found);
            }
          });
          dom.diagOverflowsList.appendChild(item);
        }
      }
    } else {
      dom.btnDiagOverflows.classList.add("is-hidden");
      dom.diagOverflowsList.classList.add("is-hidden");
    }

    if (netFailures.length > 0) {
      dom.btnDiagNet.textContent =
        netFailures.length === 1 ? "1 missing asset" : `${netFailures.length} missing assets`;
      dom.btnDiagNet.classList.remove("is-hidden");
      dom.btnDiagNet.setAttribute("aria-expanded", String(state.edit.netFailOpen));
      dom.diagNetList.classList.toggle("is-hidden", !state.edit.netFailOpen);
      dom.diagNetList.textContent = "";
      if (state.edit.netFailOpen) {
        for (const nf of netFailures) {
          const item = document.createElement("div");
          item.className = "diag-item";
          const title = document.createElement("div");
          title.className = "diag-item-title";
          title.textContent = nf.url || "(unknown asset)";
          const sub = document.createElement("div");
          sub.className = "diag-item-sub";
          sub.textContent = nf.reason || "Failed to load";
          item.append(title, sub);
          dom.diagNetList.appendChild(item);
        }
      }
    } else {
      dom.btnDiagNet.classList.add("is-hidden");
      dom.diagNetList.classList.add("is-hidden");
    }

    // Selected Element Body vs Empty Prompt
    const el = state.edit.selectedEl;
    if (!el) {
      dom.inspEmpty.classList.remove("is-hidden");
      dom.inspBody.classList.add("is-hidden");
      return;
    }

    dom.inspEmpty.classList.add("is-hidden");
    dom.inspBody.classList.remove("is-hidden");

    dom.inspTag.textContent = el.tag || "el";
    dom.inspLabel.textContent = el.idAttr
      ? `#${el.idAttr}`
      : el.classes && el.classes.length
        ? `.${el.classes.join(".")}`
        : el.text
          ? el.text.slice(0, 32)
          : "";
    dom.inspSelector.textContent = el.selector || "";
    const fileLabel = basename((inspect && inspect.file) || card.htmlPath || "");
    dom.inspSource.textContent = fileLabel
      ? `${fileLabel}${el.line ? `:${el.line}` : ""}`
      : el.line
        ? `Line ${el.line}`
        : "";

    const r = el.rect || { x: 0, y: 0, w: 0, h: 0 };
    dom.inspX.textContent = String(Math.round(r.x));
    dom.inspY.textContent = String(Math.round(r.y));
    dom.inspW.textContent = String(Math.round(r.w));
    dom.inspH.textContent = String(Math.round(r.h));

    const styles = el.styles || {};
    dom.inspFontSize.textContent = styles["font-size"] || "—";
    dom.inspPadding.textContent = styles.padding || "—";

    const fg = styles.color || "";
    dom.inspColor.textContent = fg || "—";
    const safeFg = safeCssColor(fg);
    dom.inspColorSwatch.classList.toggle("is-hidden", !safeFg);
    if (safeFg) dom.inspColorSwatch.style.backgroundColor = safeFg;

    const bg = styles["background-color"] || "";
    dom.inspBg.textContent = bg || "—";
    const safeBg = safeCssColor(bg);
    dom.inspBgSwatch.classList.toggle("is-hidden", !safeBg);
    if (safeBg) dom.inspBgSwatch.style.backgroundColor = safeBg;

    dom.btnInspEditText.disabled = !el.editableText;
  }

  function duplicateActiveArtboard() {
    if (state.edit.cardId) duplicateArtboard(state.edit.cardId);
  }

  async function duplicateArtboard(cardId) {
    try {
      const res = await apiPost("artboard.duplicate", { cardId });
      showToast("Duplicated artboard");
      const newId = (res.card && res.card.id) || res.id || null;
      if (newId) {
        setTimeout(() => {
          if (getCard(newId)) focusCard(newId);
        }, 200);
      }
    } catch (err) {
      showToast(err.message || "Duplicate failed", { color: "var(--danger)" });
    }
  }

  // =========================================================================
  // Dialogs: a new board, a new artboard
  // =========================================================================

  function openModal(type) {
    closeTyping();
    state.modal = type;
    dom.modalBackdrop.classList.remove("is-hidden");
    dom.modalProject.classList.toggle("is-hidden", type !== "project");
    dom.modalSlide.classList.toggle("is-hidden", type !== "slide");
    const field = type === "project" ? dom.inputProjectName : dom.inputSlideTitle;
    dom.inputProjectName.value = "";
    dom.inputSlideTitle.value = "";
    dom.inputSlidePath.value = "";
    dom.errorProject.classList.add("is-hidden");
    dom.errorSlide.classList.add("is-hidden");
    setTimeout(() => field.focus(), 20);
  }

  function closeModal() {
    state.modal = null;
    dom.modalBackdrop.classList.add("is-hidden");
    if (homeIsOpen()) dom.homeFilter.focus();
    else focusViewport();
  }

  function formatPdfBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes || 0))} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  async function onProjectFormSubmit(e) {
    e.preventDefault();
    const name = dom.inputProjectName.value.trim();
    if (!name || !/^[A-Za-z0-9_-]{1,64}$/.test(name)) {
      dom.errorProject.textContent = "Use 1–64 letters, digits, underscores or hyphens.";
      dom.errorProject.classList.remove("is-hidden");
      return;
    }
    dom.errorProject.classList.add("is-hidden");
    try {
      await apiPost("projects.create", { name }, "");
      closeModal();
      closeHome();
      await loadProjects();
      await switchProject(name, { fit: true });
      showToast(`Created the board ${name}`);
    } catch (err) {
      dom.errorProject.textContent = err.message || "Could not create the board.";
      dom.errorProject.classList.remove("is-hidden");
    }
  }

  async function onSlideFormSubmit(e) {
    e.preventDefault();
    const title = dom.inputSlideTitle.value.trim();
    const rawPath = dom.inputSlidePath.value.trim();
    const vpParts = dom.inputSlideViewport.value.split(",").map((n) => parseInt(n, 10));
    const viewport =
      vpParts.length === 2 && vpParts[0] > 0 && vpParts[1] > 0 ? vpParts : [1920, 1080];

    const body = { viewport };
    if (title) body.title = title;
    if (rawPath) {
      body.path = /\.html?$/i.test(rawPath) ? rawPath : `${rawPath}.html`;
    }

    dom.errorSlide.classList.add("is-hidden");
    try {
      const res = await apiPost("artboard.create", body);
      closeModal();
      showToast(`Created artboard${title ? ` “${title}”` : ""}`);
      const createdId = (res.card && res.card.id) || res.id || null;
      if (createdId) {
        setTimeout(() => {
          if (getCard(createdId)) focusCard(createdId);
        }, 220);
      }
    } catch (err) {
      dom.errorSlide.textContent = err.message || "Could not create artboard.";
      dom.errorSlide.classList.remove("is-hidden");
    }
  }

  // =========================================================================
  // Tools & Actions
  // =========================================================================

  function setTool(tool) {
    closeTyping();
    cancelGesture();
    if (tool !== "select" && tool !== "hand") exitArtboardEdit();
    state.tool = tool;
    state.hoverCursor = null;
    state.aim = null;
    setHoveredCard(null);
    for (const btn of dom.toolButtons) {
      const on = btn.dataset.tool === tool;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-pressed", String(on));
    }
    updateViewportCursor();
    renderToolOptions();
  }

  function updateViewportCursor() {
    const g = state.gesture;
    let cursor = state.hoverCursor || "";
    if (g && (g.type === "pan" || (g.trail && g.moved))) cursor = "grabbing";
    else if (g && (g.type === "cardResize" || g.type === "elResize")) cursor = edgeCursor(g.edge);
    else if (g && g.type === "connect") cursor = "crosshair";
    else if (g && g.moved && (g.type === "cardDrag" || g.type === "elDrag")) cursor = "move";
    else if (state.spaceDown || state.tool === "hand") cursor = "grab";
    else if (state.tool === "text" || state.tool === "eraser") cursor = state.tool;
    else if (state.tool !== "select") cursor = "crosshair";
    if (cursor) dom.viewport.dataset.cursor = cursor;
    else delete dom.viewport.dataset.cursor;
  }

  // The strip above the tools: colours, and the figure for the Shape tool. With the Select tool it
  // shows the colour of the selected drawings, to change it.
  function renderToolOptions() {
    let picked = null;
    let visible = false;
    if (state.tool === "select") {
      const colors = new Set(selectedDrawings().map((card) => card.color || "ink"));
      visible = colors.size > 0;
      if (colors.size === 1) [picked] = colors;
    } else if (state.tool === "text" || (DRAW_TOOLS.has(state.tool) && state.tool !== "eraser")) {
      visible = true;
      picked = state.tool === "marker" ? state.markerColor : state.inkColor;
    }
    dom.toolOptions.classList.toggle("is-hidden", !visible);
    dom.app.classList.toggle("has-tool-options", visible);
    dom.figureOptions.classList.toggle("is-hidden", state.tool !== "shape");
    for (const btn of dom.inkButtons) {
      const on = btn.dataset.ink === picked;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-pressed", String(on));
    }
    for (const btn of dom.figureButtons) {
      const on = btn.dataset.figure === state.figure;
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-pressed", String(on));
    }
  }

  function selectedDrawings() {
    if (state.edit.cardId) return [];
    return state.cards.filter((card) => isDrawing(card) && state.selectedIds.has(card.id));
  }

  function pickInk(color) {
    if (state.tool === "marker") {
      state.markerColor = color;
    } else {
      state.inkColor = color;
    }
    if (state.tool === "select") {
      const cards = selectedDrawings().filter((card) => (card.color || "ink") !== color);
      if (cards.length > 0) {
        const step = {
          type: "patch",
          before: cards.map((card) => ({ id: card.id, patch: { color: card.color || "ink" } })),
          after: cards.map((card) => ({ id: card.id, patch: { color } })),
        };
        pushStep(step);
        applyPatches(step.after);
      }
    }
    renderToolOptions();
  }

  // =========================================================================
  // Drawings: what they are, what is under the pointer
  // =========================================================================

  function isDrawing(card) {
    return card.kind === "ink" || card.kind === "shape" || card.kind === "text";
  }

  // A tinted shape lies behind the cards; every other drawing lies over them.
  function isBackdrop(card) {
    return card.kind === "shape" && Boolean(card.fill) && !OPEN_FIGURES.has(card.figure);
  }

  function isNewCard(id) {
    return id.startsWith(NEW_CARD);
  }

  function pick(obj, keys) {
    return Object.fromEntries(keys.map((key) => [key, obj[key]]));
  }

  // The card under the pointer. A drawing counts where its line is, so the slide inside a circle
  // can still be clicked; only where nothing else is does the box around a drawing count too.
  function cardAt(e) {
    const p = screenToWorld(e.clientX, e.clientY);
    // Not the target of the event: while a button is down that is always the board.
    const at = document.elementFromPoint(e.clientX, e.clientY);
    const el = at && at.closest("#viewport .card");
    const under = el ? getCard(el.dataset.cardId) : null;
    if (state.edit.cardId) return under;
    const slack = Math.max(DRAWING_SLACK, (e.pointerType === "touch" ? 12 : 4) / state.camera.z);
    const drawings = state.cards.filter((card) => isDrawing(card)).reverse();
    return (
      drawings.find((card) => !isBackdrop(card) && isTouched(card, p, slack)) ||
      under ||
      drawings.find((card) => boxContains(card, p, slack)) ||
      null
    );
  }

  function boxContains(card, p, slack = 0) {
    return (
      p.x >= card.x - slack &&
      p.x <= card.x + card.w + slack &&
      p.y >= card.y - slack &&
      p.y <= card.y + card.h + slack
    );
  }

  // Whether a pointer at `p` that reaches `reach` around itself is on `card` as it is drawn.
  // Artboards, images and areas never count: this is for what lies over them.
  function isTouched(card, p, reach) {
    if (card.kind === "note" || card.kind === "idea" || card.kind === "text") {
      return boxContains(card, p);
    }
    if (card.kind !== "ink" && card.kind !== "shape") return false;
    if (!boxContains(card, p, reach + 8)) return false;
    if (card.kind === "ink") {
      const line = [];
      const pts = card.points || [];
      for (let i = 0; i + 1 < pts.length; i += 2) line.push([card.x + pts[i], card.y + pts[i + 1]]);
      return isNearPath(line, false, p, reach + (card.ink === "marker" ? 7 : 1.5));
    }
    if (isBackdrop(card)) return boxContains(card, p);
    return isNearPath(shapeOutline(card), !OPEN_FIGURES.has(card.figure), p, reach + 1.5);
  }

  function shapeOutline(card) {
    const { x, y, w, h } = card;
    const cx = x + w / 2;
    const cy = y + h / 2;
    const round = (count, reach, drop) =>
      Array.from({ length: count }, (_, k) => {
        const a = (k * Math.PI * 2) / count - Math.PI / 2;
        return [cx + (Math.cos(a) * w * reach(k)) / 2, cy + (Math.sin(a) * h * reach(k)) / 2 + drop];
      });
    switch (card.figure) {
      case "line":
      case "arrow": {
        const p = card.points || [];
        if (p.length < 4) return [[x, y], [x + w, y + h]];
        return [[x + p[0], y + p[1]], [x + p[p.length - 2], y + p[p.length - 1]]];
      }
      case "ellipse":
        return round(48, () => 1, 0);
      case "star":
        return round(10, (k) => (k % 2 === 0 ? 1 : 0.42), h * 0.03);
      case "triangle":
        return [[cx, y], [x + w, y + h], [x, y + h]];
      case "diamond":
        return [[cx, y], [x + w, cy], [cx, y + h], [x, cy]];
      default:
        return [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
    }
  }

  function isNearPath(line, closed, p, slack) {
    if (line.length === 1) return Math.hypot(p.x - line[0][0], p.y - line[0][1]) <= slack;
    const count = closed ? line.length : line.length - 1;
    for (let i = 0; i < count; i += 1) {
      const [ax, ay] = line[i];
      const [bx, by] = line[(i + 1) % line.length];
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = dx * dx + dy * dy;
      const t = len2 > 0 ? clamp(((p.x - ax) * dx + (p.y - ay) * dy) / len2, 0, 1) : 0;
      if (Math.hypot(p.x - ax - dx * t, p.y - ay - dy * t) <= slack) return true;
    }
    return false;
  }

  // =========================================================================
  // Drawings: what a new one looks like
  // =========================================================================

  function inkInput(points, ink, color) {
    const pad = ink === "marker" ? 8 : 3;
    let [left, top] = points[0];
    let [right, bottom] = points[0];
    for (const [px, py] of points) {
      left = Math.min(left, px);
      top = Math.min(top, py);
      right = Math.max(right, px);
      bottom = Math.max(bottom, py);
    }
    const x = Math.floor(left - pad);
    const y = Math.floor(top - pad);
    return {
      kind: "ink",
      x,
      y,
      w: Math.ceil(right + pad) - x,
      h: Math.ceil(bottom + pad) - y,
      exact: true,
      points: points.flatMap(([px, py]) => [
        Math.round((px - x) * 10) / 10,
        Math.round((py - y) * 10) / 10,
      ]),
      ink,
      color,
    };
  }

  function shapeInput(from, to, figure, color) {
    const x = Math.round(Math.min(from.x, to.x));
    const y = Math.round(Math.min(from.y, to.y));
    const input = {
      kind: "shape",
      x,
      y,
      w: Math.max(Math.round(Math.abs(from.x - to.x)), 1),
      h: Math.max(Math.round(Math.abs(from.y - to.y)), 1),
      exact: true,
      figure,
      color,
      fill: false,
    };
    if (OPEN_FIGURES.has(figure)) {
      input.points = [from.x - x, from.y - y, to.x - x, to.y - y].map(Math.round);
    }
    return input;
  }

  // Shift keeps boxes square, and lines and arrows at steps of 45 degrees.
  function constrainShape(from, to, figure) {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    if (OPEN_FIGURES.has(figure)) {
      const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
      const len = Math.hypot(dx, dy);
      return { x: from.x + len * Math.cos(angle), y: from.y + len * Math.sin(angle) };
    }
    const side = Math.max(Math.abs(dx), Math.abs(dy));
    return { x: from.x + (dx < 0 ? -side : side), y: from.y + (dy < 0 ? -side : side) };
  }

  function lineCount(text) {
    return text.split("\n").length;
  }

  // A text card is exactly as tall as its lines, so its height says how big they are.
  function textCardSize(card) {
    return Math.max((card.h || 0) / (lineCount(card.text || "") * TEXT_LINE), 1);
  }

  function textBox(text, size) {
    const ctx = document.createElement("canvas").getContext("2d");
    ctx.font = `${size}px ${getComputedStyle(document.body).fontFamily}`;
    const widest = Math.max(...text.split("\n").map((line) => ctx.measureText(line).width));
    return {
      w: Math.ceil(Math.max(widest, size * 0.4)),
      h: Math.round(lineCount(text) * size * TEXT_LINE * 100) / 100,
    };
  }

  function textInput(text, wx, wy) {
    const size = clamp(Math.round(TEXT_SCREEN_SIZE / state.camera.z), 6, 400);
    return Object.assign(
      {
        kind: "text",
        text,
        x: Math.round(wx),
        y: Math.round(wy - (size * TEXT_LINE) / 2),
        exact: true,
        color: state.inkColor,
      },
      textBox(text, size)
    );
  }

  // =========================================================================
  // Drawings: the one under the pointer
  // =========================================================================

  function isDraft(g) {
    return Boolean(g) && (g.type === "ink" || g.type === "shape" || g.type === "erase");
  }

  function beginDraft(e) {
    const world = screenToWorld(e.clientX, e.clientY);
    const common = { pointerId: e.pointerId, pointerType: e.pointerType, startedAt: performance.now() };
    if (state.tool === "eraser") {
      state.gesture = Object.assign(common, { type: "erase", last: world, erased: new Set() });
      eraseAlong(state.gesture, world);
    } else if (state.tool === "shape") {
      state.gesture = Object.assign(common, { type: "shape", from: world, to: world });
    } else {
      state.gesture = Object.assign(common, {
        type: "ink",
        ink: state.tool,
        points: [[world.x, world.y]],
      });
    }
  }

  function moveDraft(g, e) {
    if (g.type === "shape") {
      const world = screenToWorld(e.clientX, e.clientY);
      g.to = e.shiftKey ? constrainShape(g.from, world, state.figure) : world;
      showDraft(g);
      return;
    }
    // The browser hands over the moves of a whole frame at once: a quick curve needs them all.
    const moves = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    for (const move of moves.length > 0 ? moves : [e]) {
      const world = screenToWorld(move.clientX, move.clientY);
      if (g.type === "erase") eraseAlong(g, world);
      else addInkPoint(g, world);
    }
    if (g.type === "ink") showDraft(g);
  }

  function addInkPoint(g, world) {
    const [lx, ly] = g.points[g.points.length - 1];
    if (Math.hypot(world.x - lx, world.y - ly) * state.camera.z < INK_MIN_STEP) return;
    g.points.push([world.x, world.y]);
    if (g.points.length >= INK_MAX_POINTS) {
      addCard(draftInput(g));
      g.points = [[world.x, world.y]];
    }
  }

  function draftInput(g) {
    if (g.type === "shape") return shapeInput(g.from, g.to, state.figure, state.inkColor);
    return inkInput(g.points, g.ink, g.ink === "marker" ? state.markerColor : state.inkColor);
  }

  function showDraft(g) {
    if (g.raf) return;
    g.raf = requestAnimationFrame(() => {
      g.raf = 0;
      if (state.gesture !== g) return;
      const card = draftInput(g);
      let el = dom.layerDraft.firstElementChild;
      if (!el) {
        el = createCardElement(card);
        dom.layerDraft.appendChild(el);
      }
      el.style.transform = `translate3d(${card.x}px, ${card.y}px, 0)`;
      el.style.width = `${card.w}px`;
      el.style.height = `${card.h}px`;
      updateCardContent(el, card);
    });
  }

  function endDraft(g, e) {
    const world = screenToWorld(e.clientX, e.clientY);
    state.gesture = null;
    dom.layerDraft.textContent = "";
    if (g.type === "erase") {
      eraseAlong(g, world);
      finishErase(g);
    } else if (g.type === "ink") {
      addInkPoint(g, world);
      if (g.points.length >= 2) addCard(draftInput(g));
    } else {
      g.to = e.shiftKey ? constrainShape(g.from, world, state.figure) : world;
      if (Math.hypot(g.to.x - g.from.x, g.to.y - g.from.y) * state.camera.z > SHAPE_DRAG_MIN) {
        const input = draftInput(g);
        setTool("select");
        addCard(input, { select: true });
      }
    }
    updateViewportCursor();
  }

  // Drops the drawing in progress. False when there was none.
  function cancelDraft() {
    const g = state.gesture;
    if (!isDraft(g)) return false;
    state.gesture = null;
    dom.layerDraft.textContent = "";
    if (g.type === "erase" && g.erased.size > 0) {
      for (const id of g.erased) state.erasingIds.delete(id);
      renderBoard();
    }
    return true;
  }

  // A second finger means the first one was not drawing, unless it had been at it for a while.
  function endDraftForPinch() {
    const g = state.gesture;
    if (g && g.type === "ink" && g.points.length >= 2 && performance.now() - g.startedAt > 300) {
      state.gesture = null;
      dom.layerDraft.textContent = "";
      addCard(draftInput(g));
      return;
    }
    cancelDraft();
  }

  function eraseAlong(g, to) {
    const reach = (g.pointerType === "touch" ? ERASER_REACH_TOUCH : ERASER_REACH) / state.camera.z;
    const { x, y } = g.last;
    const steps = clamp(Math.ceil(Math.hypot(to.x - x, to.y - y) / (reach * 0.5)), 1, 400);
    g.last = to;
    let found = false;
    for (const card of state.cards) {
      if (state.erasingIds.has(card.id) || state.adding.has(card.id) || state.markIds.has(card.id)) continue;
      for (let i = 0; i <= steps; i += 1) {
        const at = { x: x + ((to.x - x) * i) / steps, y: y + ((to.y - y) * i) / steps };
        if (isTouched(card, at, reach)) {
          g.erased.add(card.id);
          state.erasingIds.add(card.id);
          found = true;
          break;
        }
      }
    }
    if (found) renderBoard();
  }

  function finishErase(g) {
    const ids = [];
    for (const id of g.erased) {
      if (!isNewCard(id)) {
        ids.push(id);
        continue;
      }
      state.unsaved.delete(id);
      state.erasingIds.delete(id);
      dropLocalCard(id);
      persistUnsaved();
      renderSaveHealth();
    }
    if (ids.length === 0) return;
    const step = { type: "delete", ids, cards: [], edges: [] };
    pushStep(step);
    enqueue(async (project) => {
      try {
        await deleteCards(step, project);
      } catch (err) {
        dropStep(step);
        showToast(err.message || "Could not erase", { color: "var(--danger)" });
      } finally {
        for (const id of ids) state.erasingIds.delete(id);
        renderBoard();
      }
    });
  }

  // =========================================================================
  // New cards: on screen at once, then on the server
  // =========================================================================

  // Runs `job` after the ones before it, for the project that is open now.
  function enqueue(job) {
    const project = state.project;
    state.boardQueue = state.boardQueue.then(() => job(project)).catch(() => {});
  }

  function localCard(entry) {
    return Object.assign({}, entry.add, { id: entry.id });
  }

  function findTwin(cards, input) {
    return cards.find(
      (card) =>
        !isNewCard(card.id) &&
        ["kind", "x", "y", "w", "h", "figure", "ink", "text"].every((key) => card[key] === input[key]) &&
        (card.points || []).length === (input.points || []).length
    );
  }

  function dropLocalCard(id) {
    state.cards = state.cards.filter((card) => card.id !== id);
    state.selectedIds.delete(id);
    renderBoard();
  }

  function addCard(input, { select = false } = {}) {
    state.addCount += 1;
    const entry = {
      id: `${NEW_CARD}${Date.now().toString(36)}-${state.addCount}`,
      add: input,
      at: Date.now(),
    };
    const step = { type: "add", entry };
    pushStep(step);
    if (select) state.selectedIds = new Set([entry.id]);
    showNewCard(entry);
    enqueue((project) => sendNewCard(entry, step, project));
  }

  function showNewCard(entry) {
    state.adding.set(entry.id, entry);
    state.cards.push(localCard(entry));
    renderBoard();
  }

  async function sendNewCard(entry, step, project) {
    try {
      const card = await apiPost("card.add", entry.add, project);
      entry.card = card;
      if (state.project !== project) return;
      adoptCard(entry, card);
    } catch (err) {
      const refused = wasRefused(err);
      if (state.project !== project) {
        if (!refused) storeUnsavedFor(project, entry);
        return;
      }
      state.adding.delete(entry.id);
      if (refused) {
        dropStep(step);
        dropLocalCard(entry.id);
        showToast(err.message || "Could not add the drawing", { color: "var(--danger)" });
        return;
      }
      state.unsaved.set(entry.id, entry);
      persistUnsaved();
      renderSaveHealth();
      scheduleSaveRetry();
    }
  }

  // The server's card takes the place of the one drawn here.
  function adoptCard(entry, card) {
    entry.card = card;
    entry.until = Date.now() + 3000;
    state.unsaved.delete(entry.id);
    state.adding.set(entry.id, entry);
    persistUnsaved();
    const known = state.cards.some((c) => c.id === card.id);
    if (known) {
      state.cards = state.cards.filter((c) => c.id !== entry.id);
    } else {
      const at = state.cards.findIndex((c) => c.id === entry.id);
      if (at >= 0) state.cards[at] = card;
      else state.cards.push(card);
      const node = state.cardDom.get(entry.id);
      if (node) {
        node.dataset.cardId = card.id;
        state.cardDom.delete(entry.id);
        state.cardDom.set(card.id, node);
      }
    }
    if (state.selectedIds.delete(entry.id)) state.selectedIds.add(card.id);
    renderBoard();
    renderSaveHealth();
    if (state.selectedIds.has(card.id)) syncSelectionToServer();
  }

  // =========================================================================
  // Deleting, undo and redo
  // =========================================================================

  function pushStep(step) {
    state.undoStack.push(step);
    if (state.undoStack.length > UNDO_LIMIT) state.undoStack.shift();
    state.redoStack = [];
  }

  function dropStep(step) {
    state.undoStack = state.undoStack.filter((s) => s !== step);
    state.redoStack = state.redoStack.filter((s) => s !== step);
  }

  // Takes `step.ids` off the board and keeps what they were in the step.
  async function deleteCards(step, project) {
    const res = await apiPost("card.delete", { ids: step.ids }, project);
    const goneIds = new Set(Array.isArray(res.ids) && res.ids.length ? res.ids : step.ids);
    step.cards =
      Array.isArray(res.cards) && res.cards.length
        ? res.cards
        : state.cards.filter((c) => goneIds.has(c.id));
    step.edges = Array.isArray(res.edges) ? res.edges : [];
    for (const [id, entry] of state.adding) {
      if (entry.card && goneIds.has(entry.card.id)) state.adding.delete(id);
    }
    if (state.project !== project) return;
    state.cards = state.cards.filter((c) => !goneIds.has(c.id));
    state.edges = state.edges.filter((edge) => !goneIds.has(edge.from) && !goneIds.has(edge.to));
    for (const id of goneIds) state.selectedIds.delete(id);
    if (state.toastCardId && goneIds.has(state.toastCardId)) state.toastCardId = null;
    renderBoard();
    syncSelectionToServer();
  }

  async function restoreCards(step, project) {
    const res = await apiPost("board.restore", { cards: step.cards, edges: step.edges || [] }, project);
    if (state.project !== project) return;
    const restored = new Set(step.cards.map((c) => c.id));
    const cards = Array.isArray(res.cards) && res.cards.length ? res.cards : step.cards;
    const edges = Array.isArray(res.edges) ? res.edges : [];
    const knownCards = new Set(state.cards.map((c) => c.id));
    for (const card of cards) {
      if (!knownCards.has(card.id)) state.cards.push(card);
    }
    const knownEdges = new Set(state.edges.map((edge) => edge.id));
    for (const edge of edges) {
      if (!knownEdges.has(edge.id)) state.edges.push(edge);
    }
    state.selectedIds.clear();
    for (const id of restored) state.selectedIds.add(id);
    renderBoard();
    syncSelectionToServer();
  }

  function applyPatches(rows) {
    for (const { id, patch } of rows) {
      const card = getCard(id);
      if (!card) continue;
      Object.assign(card, patch);
      saveCardLayout(id, patch);
    }
    renderBoard();
  }

  function deleteSelectedCards() {
    deleteCardIds(Array.from(state.selectedIds));
  }

  function deleteCardIds(wanted) {
    flushCardNudge();
    // The notes on a slide go with it, and the answers with a note.
    const under = state.marks
      .filter((mark) => wanted.includes(mark.host.id) || wanted.includes(mark.card.id))
      .flatMap((mark) => [mark.card.id, ...mark.replies.map((reply) => reply.id)]);
    const ids = Array.from(new Set(wanted.concat(under))).filter((id) => getCard(id) && !state.deletingIds.has(id) && !isNewCard(id));
    if (ids.length === 0) return;
    const step = { type: "delete", ids, cards: [], edges: [] };
    for (const id of ids) state.deletingIds.add(id);
    pushStep(step);
    enqueue(async (project) => {
      try {
        await deleteCards(step, project);
        if (state.project !== project) return;
        const artboards = step.cards.filter((c) => c.kind === "artboard");
        const count = step.cards.filter((c) => !under.includes(c.id)).length;
        let msg;
        if (artboards.length > 0 && artboards.length === count) {
          msg =
            artboards.length === 1
              ? `Removed ${cardLabel(artboards[0])} from board (HTML kept)`
              : `Removed ${artboards.length} artboards from board (files kept)`;
        } else if (artboards.length > 0) {
          msg = `Removed ${count} cards from board (HTML kept)`;
        } else {
          msg = count === 0 ? "Deleted note" : count === 1 ? "Deleted card" : `Deleted ${count} cards`;
        }
        showToast(msg);
      } catch (err) {
        dropStep(step);
        showToast(err.message || "Delete failed", { color: "var(--danger)" });
      } finally {
        for (const id of ids) state.deletingIds.delete(id);
      }
    });
  }

  function undo() {
    runStep(state.undoStack, state.redoStack, undoStep, "Undo failed");
  }

  function redo() {
    runStep(state.redoStack, state.undoStack, redoStep, "Redo failed");
  }

  function runStep(from, to, run, failure) {
    if (isDraft(state.gesture)) return;
    closeTyping();
    flushCardNudge();
    flushNudge();
    const { cardId } = state.edit;
    // In an artboard, only what was changed in it.
    const at = cardId
      ? from.findLastIndex((step) => step.type === "source" && step.cardId === cardId)
      : from.length - 1;
    if (at < 0) {
      if (cardId) showToast(`Nothing to ${run === undoStep ? "undo" : "redo"} in this artboard`);
      return;
    }
    const [step] = from.splice(at, 1);
    to.push(step);
    enqueue(async (project) => {
      if (state.project !== project) return;
      try {
        await run(step, project);
      } catch (err) {
        if (state.project !== project) return;
        dropStep(step);
        // It did not happen, so it stays where it was, unless it never can.
        if (!err.isGone) (run === undoStep ? state.undoStack : state.redoStack).push(step);
        showToast(err.message || failure, { color: "var(--danger)" });
      }
    });
  }

  async function undoStep(step, project) {
    if (step.type === "patch") {
      applyPatches(step.before);
    } else if (step.type === "source") {
      await stepSource(step, project, "Undo");
    } else if (step.type === "link") {
      await removeEdge(step, project);
    } else if (step.type === "delete") {
      if (step.cards.length === 0) return; // the deletion itself was refused
      await restoreCards(step, project);
      showToast(
        step.cards.length === 1
          ? `Restored ${cardLabel(step.cards[0])}`
          : `Restored ${step.cards.length} cards`
      );
    } else if (step.entry.card) {
      step.ids = [step.entry.card.id];
      await deleteCards(step, project);
    } else {
      // Never saved: it is only on this screen.
      state.unsaved.delete(step.entry.id);
      persistUnsaved();
      dropLocalCard(step.entry.id);
      renderSaveHealth();
    }
  }

  async function redoStep(step, project) {
    if (step.type === "patch") {
      applyPatches(step.after);
    } else if (step.type === "source") {
      await stepSource(step, project, "Redo");
    } else if (step.type === "link") {
      await addEdge(step, project);
    } else if (step.type === "delete") {
      await deleteCards(step, project);
    } else if (step.entry.card) {
      await restoreCards(step, project);
    } else {
      showNewCard(step.entry);
      await sendNewCard(step.entry, step, project);
    }
  }

  // =========================================================================
  // Moving, resizing and joining cards
  // =========================================================================

  function isConnectable(card) {
    return card.kind !== "ink" && card.kind !== "area" && !isNewCard(card.id);
  }

  function canResize(card, screen) {
    return card.kind !== "ink" && !isNewCard(card.id) && screen.w >= 24 && screen.h >= 16;
  }

  function loneCard() {
    if (state.tool !== "select" || state.edit.cardId || state.selectedIds.size !== 1) return null;
    return getCard(Array.from(state.selectedIds)[0]);
  }

  // Which edge or corner of box `r` is within reach of `p`: "nw", "e", … or null.
  function edgeAt(r, p, reach, corners) {
    if (p.x < r.x - reach || p.x > r.x + r.w + reach || p.y < r.y - reach || p.y > r.y + r.h + reach) return null;
    const near = (a, b) => Math.abs(a - b) <= reach;
    const ns = near(p.y, r.y) ? "n" : near(p.y, r.y + r.h) ? "s" : "";
    const ew = near(p.x, r.x) ? "w" : near(p.x, r.x + r.w) ? "e" : "";
    if (corners && (!ns || !ew)) return null;
    return ns + ew || null;
  }

  function gripAt(e) {
    const card = loneCard();
    if (!card) return null;
    const r = worldToScreen(card);
    if (!canResize(card, r)) return null;
    return edgeAt(r, viewportPoint(e), e.pointerType === "touch" ? 14 : GRIP_REACH, card.kind === "text");
  }

  function isOnPort(e) {
    const card = loneCard();
    if (!card || !isConnectable(card)) return false;
    const r = worldToScreen(card);
    const p = viewportPoint(e);
    return Math.hypot(p.x - (r.x + r.w + PORT_GAP), p.y - (r.y + r.h / 2)) <= (e.pointerType === "touch" ? 16 : 9);
  }

  function edgeCursor(edge) {
    return { n: "ns", s: "ns", e: "ew", w: "ew", nw: "nwse", se: "nwse", ne: "nesw", sw: "nesw" }[edge] + "-resize";
  }

  // `r` with its edge or corner moved by dx, dy; the opposite side stays where it is.
  function resizedBox(r, edge, dx, dy, keepShape, [minW, minH]) {
    let w = r.w + (edge.includes("e") ? dx : edge.includes("w") ? -dx : 0);
    let h = r.h + (edge.includes("s") ? dy : edge.includes("n") ? -dy : 0);
    if (keepShape && r.w > 0 && r.h > 0) {
      const k = Math.max(
        edge.length === 2 ? Math.max(w / r.w, h / r.h) : /[ew]/.test(edge) ? w / r.w : h / r.h,
        minW / r.w,
        minH / r.h
      );
      [w, h] = [r.w * k, r.h * k];
    } else {
      [w, h] = [Math.max(w, minW), Math.max(h, minH)];
    }
    return { x: edge.includes("w") ? r.x + r.w - w : r.x, y: edge.includes("n") ? r.y + r.h - h : r.y, w, h };
  }

  function resizedCard(g, e) {
    const card = getCard(g.cardId);
    const keep = e.shiftKey || ["artboard", "image", "text"].includes(card.kind);
    const dx = (e.clientX - g.startX) / state.camera.z;
    const dy = (e.clientY - g.startY) / state.camera.z;
    const box = resizedBox(g.orig, g.edge, dx, dy, keep, MIN_CARD_SIZE[card.kind] || [12, 12]);
    // The height of a text says how big its letters are: whole pixels would be too coarse for it.
    const steps = card.kind === "text" ? 100 : 1;
    for (const key of ["x", "y", "w", "h"]) box[key] = Math.round(box[key] * steps) / steps;
    if (Array.isArray(card.points) && card.points.length) {
      const [kx, ky] = [box.w / g.orig.w, box.h / g.orig.h];
      box.points = card.points.map((v, i) => n1(v * (i % 2 ? ky : kx)));
    }
    return box;
  }

  // The selected cards, and what lies in the selected areas.
  function cardsToMove() {
    const ids = new Set(state.selectedIds);
    for (const area of state.cards) {
      if (area.kind !== "area" || !state.selectedIds.has(area.id)) continue;
      for (const card of state.cards) {
        if (boxContains(area, { x: card.x + card.w / 2, y: card.y + card.h / 2 })) ids.add(card.id);
      }
    }
    for (const mark of state.marks) if (ids.has(mark.host.id)) ids.add(mark.card.id);
    return state.cards.filter((card) => ids.has(card.id) && !isNewCard(card.id));
  }

  function beginCardDrag(e, cardId, wasSelected) {
    const orig = new Map(cardsToMove().map((card) => [card.id, { x: card.x, y: card.y, w: card.w, h: card.h }]));
    state.gesture = {
      type: "cardDrag",
      cardId,
      wasSelected,
      additive: e.shiftKey || e.metaKey || e.ctrlKey,
      startX: e.clientX,
      startY: e.clientY,
      orig,
      rects: new Map(orig),
      isTouch: e.pointerType === "touch",
      moved: false,
    };
  }

  function moveCardDrag(g, e) {
    const dx = (e.clientX - g.startX) / state.camera.z;
    const dy = (e.clientY - g.startY) / state.camera.z;
    for (const [id, r] of g.orig) g.rects.set(id, { x: r.x + dx, y: r.y + dy, w: r.w, h: r.h });
    showLiveCards(g);
  }

  function showLiveCards(g) {
    if (g.raf) return;
    g.raf = requestAnimationFrame(() => {
      g.raf = 0;
      if (state.gesture !== g) return;
      for (const [id, r] of g.rects) {
        const node = state.cardDom.get(id);
        if (!node) continue;
        placeCard(node, r);
        if (g.type === "cardResize") updateCardContent(node, Object.assign({}, getCard(id), r));
      }
      renderEdges();
      renderOverlay();
      scheduleMap();
    });
  }

  // Ends a drag or a resize: the new places become one step and go to the server.
  function commitRects(g) {
    const before = [];
    const after = [];
    for (const [id, now] of g.rects) {
      const card = getCard(id);
      if (!card) continue;
      const patch = Object.assign({}, now);
      if (g.type === "cardDrag") {
        delete patch.w;
        delete patch.h;
        patch.x = Math.round(patch.x);
        patch.y = Math.round(patch.y);
      }
      before.push({ id, patch: pick(card, Object.keys(patch)) });
      after.push({ id, patch });
    }
    pushStep({ type: "patch", before, after });
    applyPatches(after);
  }

  function moveMarquee(g, e) {
    g.to = screenToWorld(e.clientX, e.clientY);
    const box = boxOf(g.from, g.to);
    state.selectedIds = new Set(g.base);
    for (const card of shownCards()) {
      const touched =
        card.x < box.x + box.w && card.x + card.w > box.x && card.y < box.y + box.h && card.y + card.h > box.y;
      const inside =
        card.x >= box.x && card.x + card.w <= box.x + box.w && card.y >= box.y && card.y + card.h <= box.y + box.h;
      if (card.kind === "area" ? inside : touched) state.selectedIds.add(card.id);
    }
    updateCardsSelectionAndModeClasses();
    renderEdges();
  }

  // Arrow keys. What is pressed within a second is one step.
  function nudgeCards(dx, dy) {
    const cards = cardsToMove();
    if (state.nudge && state.nudge.rows.length !== cards.length) flushCardNudge();
    if (cards.length === 0) return;
    const now = Date.now();
    const last = state.undoStack[state.undoStack.length - 1];
    const ids = cards.map((card) => card.id).join();
    const goesOn = last && last.nudge && last.nudge.ids === ids && now - last.nudge.at < 1000;
    const before = goesOn ? last.before : cards.map((card) => ({ id: card.id, patch: { x: card.x, y: card.y } }));
    for (const card of cards) {
      card.x = Math.round(card.x + dx);
      card.y = Math.round(card.y + dy);
    }
    const after = cards.map((card) => ({ id: card.id, patch: { x: card.x, y: card.y } }));
    const step = { type: "patch", before, after, nudge: { ids, at: now } };
    if (goesOn) state.undoStack.pop();
    pushStep(step);
    renderBoard();
    for (const { id, patch } of after) state.saving.set(id, Object.assign({}, state.saving.get(id), patch));
    if (state.nudge) clearTimeout(state.nudge.timer);
    state.nudge = { rows: after, timer: setTimeout(flushCardNudge, 200) };
  }

  function flushCardNudge() {
    if (!state.nudge) return;
    const { rows, timer } = state.nudge;
    clearTimeout(timer);
    state.nudge = null;
    applyPatches(rows);
  }

  // ---- wires

  function centerOf(r) {
    return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
  }

  // The way of a wire between two cards, as model.wire in pkg/model/geometry.blood finds it: from the
  // right side of one into the left side of the other, or down from under the first.
  function wirePath(a, b, lane, lanes) {
    const gap = WIRE_GAP;
    const end = { x: b.x - gap, y: b.y + b.h / 2 };
    const head = `M${n1(end.x - 8)} ${n1(end.y - 4)}L${n1(end.x)} ${n1(end.y)}L${n1(end.x - 8)} ${n1(end.y + 4)}`;
    const start = { x: a.x + a.w + gap, y: a.y + a.h / 2 };
    const run = end.x - start.x;
    if (run >= 24) {
      const fall = end.y - start.y;
      const side = Math.sign(fall);
      const x = (start.x + end.x) / 2 - side * lane * Math.min(14, (run - 24) / Math.max(lanes, 1));
      const turn = Math.min(12, Math.abs(fall) / 2, x - start.x, end.x - x);
      return (
        `M${n1(start.x)} ${n1(start.y)}L${n1(x - turn)} ${n1(start.y)}` +
        `Q${n1(x)} ${n1(start.y)} ${n1(x)} ${n1(start.y + side * turn)}L${n1(x)} ${n1(end.y - side * turn)}` +
        `Q${n1(x)} ${n1(end.y)} ${n1(x + turn)} ${n1(end.y)}L${n1(end.x)} ${n1(end.y)}${head}`
      );
    }
    const x = a.x + 36;
    const turn = 14;
    if (b.y < a.y + a.h + 24 || end.x < x + turn + 12) return straightWire(a, b);
    return `M${n1(x)} ${n1(a.y + a.h + gap)}L${n1(x)} ${n1(end.y - turn)}Q${n1(x)} ${n1(end.y)} ${n1(x + turn)} ${n1(end.y)}L${n1(end.x)} ${n1(end.y)}${head}`;
  }

  // Where the way from the middle of `r` to `p` leaves the card, and how far along that is.
  function leaveCard(r, p) {
    const c = centerOf(r);
    const [dx, dy] = [p.x - c.x, p.y - c.y];
    const t = Math.min(
      dx ? (r.w / 2 + WIRE_GAP) / Math.abs(dx) : Infinity,
      dy ? (r.h / 2 + WIRE_GAP) / Math.abs(dy) : Infinity
    );
    if (!Number.isFinite(t)) return { x: c.x, y: c.y, reach: 0 };
    return { x: c.x + dx * t, y: c.y + dy * t, reach: t * Math.hypot(dx, dy) };
  }

  // Straight from card `a` to card `b`, or to the point `b`. Empty when there is no room for an arrow.
  function straightWire(a, b) {
    const target = b.w === undefined ? b : centerOf(b);
    const from = leaveCard(a, target);
    const to = b.w === undefined ? { x: b.x, y: b.y, reach: 0 } : leaveCard(b, centerOf(a));
    const c = centerOf(a);
    if (from.reach + to.reach >= Math.hypot(target.x - c.x, target.y - c.y) - 4) return "";
    const angle = Math.atan2(to.y - from.y, to.x - from.x);
    const wing = (turn) => `${n1(to.x - 9 * Math.cos(turn))} ${n1(to.y - 9 * Math.sin(turn))}`;
    return `M${n1(from.x)} ${n1(from.y)}L${n1(to.x)} ${n1(to.y)}M${wing(angle + 0.42)}L${n1(to.x)} ${n1(to.y)}L${wing(angle - 0.42)}`;
  }

  function draftWire(g) {
    const from = getCard(g.cardId);
    if (!from) return "";
    const p = worldToScreen({ x: g.to.x, y: g.to.y, w: 0, h: 0 });
    const d = straightWire(worldToScreen(from), { x: p.x, y: p.y });
    return `<path class="ov-draft" d="${d}"/><circle class="ov-dot" cx="${n1(p.x)}" cy="${n1(p.y)}" r="4"/>`;
  }

  function moveConnect(g, e) {
    g.to = screenToWorld(e.clientX, e.clientY);
    const card = cardAt(e);
    const target = card && card.id !== g.cardId && isConnectable(card) ? card.id : null;
    if (target !== g.targetId) {
      for (const id of [g.targetId, target]) {
        const node = id && state.cardDom.get(id);
        if (node) node.classList.toggle("is-target", id === target);
      }
      g.targetId = target;
    }
    renderOverlay();
  }

  function clearTarget(g) {
    const node = g.targetId && state.cardDom.get(g.targetId);
    if (node) node.classList.remove("is-target");
  }

  function connectCards(from, to) {
    if (state.edges.some((edge) => edge.from === from && edge.to === to)) return;
    const step = { type: "link", edge: { id: `${NEW_CARD}${from}-${to}`, from, to } };
    pushStep(step);
    enqueue(async (project) => {
      try {
        await addEdge(step, project);
      } catch (err) {
        dropStep(step);
        renderEdges();
        showToast(err.message || "Could not connect the cards", { color: "var(--danger)" });
      }
    });
    state.edges.push(step.edge);
    renderEdges();
  }

  async function addEdge(step, project) {
    const draft = step.edge;
    try {
      const { from, to } = draft;
      step.edge = await apiPost("connect", { from, to }, project);
    } finally {
      if (state.project === project) state.edges = state.edges.filter((edge) => edge !== draft && edge.id !== step.edge.id);
    }
    if (state.project !== project) return;
    state.edges.push(step.edge);
    renderEdges();
  }

  async function removeEdge(step, project) {
    await apiPost("disconnect", { id: step.edge.id }, project);
    if (state.project !== project) return;
    state.edges = state.edges.filter((edge) => edge.id !== step.edge.id);
    renderEdges();
  }

  // =========================================================================
  // Typing into a card, where it is
  // =========================================================================

  function isTyping() {
    return Boolean(state.textEdit || state.edit.typing);
  }

  // Ends whatever is being typed; what was typed is kept.
  function closeTyping(keep = true) {
    closeCardText(keep);
    closeElementText(keep);
    closeMark(keep);
  }

  function isTypedInto(card) {
    return Boolean(state.textEdit) && state.textEdit.id === card.id;
  }

  function textField(value, label, close) {
    const area = document.createElement("textarea");
    area.className = "text-editor";
    area.rows = 1;
    area.value = value;
    area.dir = "auto";
    area.setAttribute("aria-label", label);
    area.addEventListener("pointerdown", (e) => e.stopPropagation());
    area.addEventListener("keydown", (e) => {
      if (e.isComposing) return;
      e.stopPropagation();
      if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) {
        e.preventDefault();
        close(!(e.key === "Escape" && e.shiftKey));
        focusViewport();
      }
    });
    // Going to another window and back goes on where it was.
    area.addEventListener("blur", () => document.hasFocus() && close(true));
    return area;
  }

  // Puts a card on the board that is only on this screen until something is typed.
  function placeTypedCard(input) {
    closeTyping();
    const card = Object.assign({}, input, { id: `${NEW_CARD}typed` });
    state.typedCard = card;
    state.cards.push(card);
    renderBoard();
    openCardText(card, { input });
  }

  // The caret goes where the text was clicked, or after its last letter.
  function placeCaret(area, at) {
    const spot = at && document.caretPositionFromPoint && document.caretPositionFromPoint(at.x, at.y);
    const end = spot && spot.offsetNode === area ? spot.offset : area.value.length;
    area.setSelectionRange(end, end);
  }

  function openCardText(card, { input = null, at = null } = {}) {
    if (!input) closeTyping();
    const el = state.cardDom.get(card.id);
    if (!el) return;
    const holder = el.querySelector({ area: ".area-tab", text: ".text-body" }[card.kind] || ".note-body");
    const area = textField(card.kind === "area" ? card.title || "" : card.text || "", "Text of the card", closeCardText);
    state.textEdit = {
      id: card.id,
      input,
      area,
      size: { w: card.w, h: card.h },
      letters: card.kind === "text" ? textCardSize(card) : 0,
    };
    holder.textContent = "";
    holder.appendChild(area);
    if (card.kind === "area") {
      area.addEventListener("keydown", (e) => {
        if (e.key !== "Enter" || e.isComposing) return;
        e.preventDefault();
        closeCardText(true);
        focusViewport();
      });
    }
    area.addEventListener("input", fitCardToText);
    fitCardToText();
    area.focus({ preventScroll: true });
    if (card.kind === "area") area.select();
    else placeCaret(area, at);
    if (!state.edit.cardId) selectOnly(card.id, !input);
    else updateCardsSelectionAndModeClasses();
    // On a phone the keyboard takes the lower half.
    if (window.innerWidth < 720) reveal(cardLiveRect(card), 0.45);
  }

  // How big the card must be for what is typed.
  function typedSize(card, t, text) {
    if (card.kind === "text") return textBox(text, t.letters);
    if (card.kind === "area") return t.size;
    const el = state.cardDom.get(card.id);
    const body = el.querySelector(".note-body");
    return { w: card.w, h: Math.max(t.size.h, Math.ceil(body.offsetTop + t.area.offsetHeight + NOTE_FOOTER)) };
  }

  function fitCardToText() {
    const t = state.textEdit;
    const card = t && getCard(t.id);
    if (!card) return;
    if (card.kind === "area") {
      t.area.style.width = `${Math.max(textBox(t.area.value, 14).w * 1.1, 60)}px`;
      return;
    }
    if (card.kind === "text") {
      const box = textBox(t.area.value, t.letters);
      t.area.style.width = `${box.w + t.letters}px`;
      t.area.style.height = `${box.h}px`;
    } else {
      t.area.style.height = "auto";
      t.area.style.height = `${t.area.scrollHeight}px`;
    }
    t.live = Object.assign({ x: card.x, y: card.y }, typedSize(card, t, t.area.value));
    placeCard(state.cardDom.get(card.id), t.live);
    renderEdges();
    renderOverlay();
  }

  function onlyTags(text) {
    return !text.replace(/@[A-Za-z0-9._-]+/g, "").trim();
  }

  function closeCardText(keep = true) {
    const t = state.textEdit;
    if (!t) return;
    const card = getCard(t.id);
    const text = t.area.value.trimEnd();
    const size = card && keep ? typedSize(card, t, text) : t.size;
    state.textEdit = null; // before the field goes: that ends in a blur, which comes here again
    state.typedCard = null;
    t.area.remove();
    const node = state.cardDom.get(t.id);
    if (node) delete node.dataset.sig;
    if (t.input) {
      state.cards = state.cards.filter((c) => c.id !== t.id);
      state.selectedIds.delete(t.id);
      const typed = keep ? text : "";
      // A text without letters cannot be seen.
      if (t.input.kind === "text" && !typed) {
        renderBoard();
        return;
      }
      addCard(Object.assign({}, t.input, size, typed ? { text: typed } : { text: undefined }), {
        select: !state.edit.cardId,
      });
      return;
    }
    if (!card) {
      showToast("That card was deleted while you typed", { color: "var(--warn)" });
      return;
    }
    const field = card.kind === "area" ? "title" : "text";
    const was = (card[field] || "").trimEnd();
    if (!keep || text === was || (card.kind === "area" && !text)) {
      renderBoard();
      return;
    }
    if ((card.kind === "text" && !text) || (card.pin && onlyTags(text))) {
      renderBoard();
      deleteCardIds([card.id]);
      return;
    }
    const patch = card.kind === "area" ? { title: text } : Object.assign({ text }, size);
    const step = {
      type: "patch",
      before: [{ id: card.id, patch: Object.assign({ [field]: "" }, pick(card, Object.keys(patch).filter((k) => card[k] !== undefined))) }],
      after: [{ id: card.id, patch }],
    };
    pushStep(step);
    applyPatches(step.after);
  }

  // Where a new note goes that belongs to `rect` of artboard `host`: beside the artboard, as near to
  // it as there is room.
  function spotBeside(host, rect, w, h) {
    const gap = 40;
    const taken = state.cards.filter((card) => card.kind !== "area" && card.id !== host.id);
    const isFree = (at) =>
      !taken.some(
        (c) => at.x < c.x + c.w + 16 && at.x + w + 16 > c.x && at.y < c.y + c.h + 30 && at.y + h + 30 > c.y
      );
    const mid = centerOf(rect);
    const y = clamp(mid.y - h / 2, host.y, Math.max(host.y + host.h - h, host.y));
    const x = clamp(mid.x - w / 2, host.x, Math.max(host.x + host.w - w, host.x));
    const sides = [
      { x: host.x + host.w + gap, y },
      { x: host.x - gap - w, y },
      { x, y: host.y + host.h + gap },
      { x, y: host.y - gap - h - 24 },
    ].filter(isFree);
    const away = (at) => Math.hypot(at.x + w / 2 - mid.x, at.y + h / 2 - mid.y);
    if (sides.length > 0) return sides.sort((a, b) => away(a) - away(b))[0];
    const down = { x: host.x + host.w + gap, y };
    while (!isFree(down)) down.y += 40;
    return down;
  }

  // Moves the camera as little as shows `r`, and zooms out when it is too big.
  function reveal(r, share = 1) {
    const view = dom.viewport.getBoundingClientRect();
    const [left, top, right] = [24, 76, view.width - 24];
    const bottom = share < 1 ? view.height * share : view.height - 90;
    const z = Math.min(state.camera.z, (right - left) / r.w, (bottom - top) / r.h);
    const k = z / state.camera.z;
    let x = view.width / 2 - (view.width / 2 - state.camera.x) * k;
    let y = view.height / 2 - (view.height / 2 - state.camera.y) * k;
    x += Math.max(left - (r.x * z + x), 0) + Math.min(right - ((r.x + r.w) * z + x), 0);
    y += Math.max(top - (r.y * z + y), 0) + Math.min(bottom - ((r.y + r.h) * z + y), 0);
    animateCameraTo({ x, y, z }, 220);
  }

  // =========================================================================
  // Changing an element of an artboard
  // =========================================================================

  function editedPage() {
    const card = getCard(state.edit.cardId);
    if (!card) return null;
    const [w, h] = (state.edit.inspect && state.edit.inspect.viewport) || card.viewport || [1920, 1080];
    return { card, w: Math.max(w, 1), h: Math.max(h, 1) };
  }

  function pointInArtboard(e) {
    const { card, w, h } = editedPage();
    const world = screenToWorld(e.clientX, e.clientY);
    return { x: ((world.x - card.x) / Math.max(card.w, 1)) * w, y: ((world.y - card.y) / Math.max(card.h, 1)) * h };
  }

  function elementOnScreen(rect) {
    const { card, w, h } = editedPage();
    return worldToScreen(artboardRectToWorldBox(card, [w, h], rect));
  }

  // The box of the selected element, with the drag or the arrow keys that are still going on.
  function liveElementRect() {
    const el = state.edit.selectedEl;
    const g = state.gesture;
    if (g && g.type === "elResize") return g.rect;
    const by = g && g.type === "elDrag" ? g : state.edit.nudge;
    return by ? { x: el.rect.x + by.dx, y: el.rect.y + by.dy, w: el.rect.w, h: el.rect.h } : el.rect;
  }

  function isSameElement(a, b) {
    return Boolean(a && b) && a.selector === b.selector;
  }

  function elementOverlay() {
    const page = editedPage();
    if (!page) return "";
    const { hoverEl, selectedEl } = state.edit;
    const ab = elementOnScreen({ x: 0, y: 0, w: page.w, h: page.h });
    const hovered = hoverEl && !isSameElement(hoverEl, selectedEl) && !state.gesture ? hoverEl : null;
    let svg = svgRect("ov-page", ab, 1);
    if (hovered) {
      const r = elementOnScreen(hovered.rect);
      svg += svgRect("ov-element-hover", r);
      elementChip(`${formatElShort(hovered)} · ${Math.round(hovered.rect.w)}×${Math.round(hovered.rect.h)}`, r, ab, false);
    }
    if (!selectedEl || state.edit.typing) return svg;
    const rect = liveElementRect();
    const r = elementOnScreen(rect);
    svg += hovered ? measures(rect, hovered.rect) : spacing(rect, page);
    svg += agentRings(selectedEl, r) + svgRect("ov-element", r) + svgHandles("ov-element-handle", r, true);
    elementChip(`${formatElShort(selectedEl)}${selectedEl.line ? ` · L${selectedEl.line}` : ""}`, r, ab, true);
    return svg;
  }

  function elementChip(text, r, ab, below) {
    const chip = addChip("", text, 0, 0);
    const view = dom.viewport.getBoundingClientRect();
    const x = Math.max(Math.min(Math.max(r.x, ab.x), view.width - chip.offsetWidth - 4), 4);
    let y = below ? r.y + r.h + 7 : r.y - 22;
    if (!below && y < ab.y) y = r.y + 4;
    if (below && y + 18 > view.height) y = r.y + r.h - 22;
    chip.style.transform = `translate(${n1(x)}px, ${n1(y)}px)`;
  }

  // A distance between two points of the artboard, in its own pixels.
  function guide(x0, y0, x1, y1, css) {
    const a = elementOnScreen({ x: x0, y: y0, w: 0, h: 0 });
    const b = elementOnScreen({ x: x1, y: y1, w: 0, h: 0 });
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (css <= 0.5 || len < 6) return "";
    const level = Math.abs(b.y - a.y) < Math.abs(b.x - a.x);
    const tick = (p) => (level ? `M${n1(p.x)} ${n1(p.y - 4)}v8` : `M${n1(p.x - 4)} ${n1(p.y)}h8`);
    if (len >= 28) {
      addChip("chip-guide", String(n1(css)), (a.x + b.x) / 2, (a.y + b.y) / 2, "translate(-50%, -50%)");
    }
    return `<path class="ov-guide" d="M${n1(a.x)} ${n1(a.y)}L${n1(b.x)} ${n1(b.y)}${tick(a)}${tick(b)}"/>`;
  }

  // How far the element is from the edges of its artboard.
  function spacing(r, page) {
    const { x, y } = centerOf(r);
    return (
      guide(0, y, r.x, y, r.x) +
      guide(r.x + r.w, y, page.w, y, page.w - r.x - r.w) +
      guide(x, 0, x, r.y, r.y) +
      guide(x, r.y + r.h, x, page.h, page.h - r.y - r.h)
    );
  }

  // How far the selected element is from the one under the pointer, or from its edges when inside it.
  function measures(s, h) {
    const [sr, sb, hr, hb] = [s.x + s.w, s.y + s.h, h.x + h.w, h.y + h.h];
    const middle = (from, to, otherwise) => (to > from ? (from + to) / 2 : otherwise);
    const y = middle(Math.max(s.y, h.y), Math.min(sb, hb), s.y + s.h / 2);
    const x = middle(Math.max(s.x, h.x), Math.min(sr, hr), s.x + s.w / 2);
    let svg = "";
    if (h.x >= sr) svg += guide(sr, y, h.x, y, h.x - sr);
    else if (hr <= s.x) svg += guide(hr, y, s.x, y, s.x - hr);
    if (h.y >= sb) svg += guide(x, sb, x, h.y, h.y - sb);
    else if (hb <= s.y) svg += guide(x, hb, x, s.y, s.y - hb);
    if (h.x <= s.x && h.y <= s.y && hr >= sr && hb >= sb) {
      const c = centerOf(s);
      svg += guide(h.x, c.y, s.x, c.y, s.x - h.x) + guide(sr, c.y, hr, c.y, hr - sr);
      svg += guide(c.x, h.y, c.x, s.y, s.y - h.y) + guide(c.x, sb, c.x, hb, hb - sb);
    }
    return svg;
  }

  // Dashed rings around an element that agents are working on.
  function agentRings(el, r) {
    return state.agents
      .filter((agent) => agent.cardId === state.edit.cardId && agent.elementSelector === el.selector)
      .slice(0, 3)
      .map((agent, i) => {
        const color = safeCssColor(agentColorOf(agent.name)) || "#3b82f6";
        const reach = 4 + i * 3;
        const chip = addChip("chip-guide", agent.name, r.x + r.w + reach, r.y - reach, "translate(-100%, -100%)");
        chip.style.background = color;
        return svgRect("ov-agent", r, reach).replace("/>", ` style="--agent-color: ${color}"/>`);
      })
      .join("");
  }

  function selectElement(el) {
    flushNudge();
    state.edit.selectedEl = el;
    state.edit.hoverEl = null;
    renderOverlay();
    renderInspector();
    syncSelectionToServer();
  }

  // ---- the pointer

  // The handle of the selected element that a pointer is on.
  function elementGripAt(e) {
    const el = state.edit.selectedEl;
    if (!el || !editedPage()) return null;
    const reach = e.pointerType === "touch" ? 14 : GRIP_REACH + 1;
    const edge = edgeAt(elementOnScreen(el.rect), viewportPoint(e), reach, false);
    return edge && hasHandle(el, edge) ? edge : null;
  }

  function pressArtboard(e) {
    const at = pointInArtboard(e);
    const isTouch = e.pointerType === "touch";
    const sel = state.edit.selectedEl;
    const common = {
      startX: e.clientX,
      startY: e.clientY,
      camStartX: state.camera.x,
      camStartY: state.camera.y,
      isTouch,
      moved: false,
    };
    const edge = elementGripAt(e);
    if (edge) {
      flushNudge();
      state.gesture = Object.assign(common, { type: "elResize", edge, orig: sel.rect, rect: sel.rect });
      return;
    }
    const hit = hitTestActiveArtboard(e.clientX, e.clientY);
    const isPage = hit && (hit.tag === "html" || hit.tag === "body");
    const onSelected = isSameElement(hit, sel);
    // A finger moves only what was selected before: otherwise it could not move the board any more.
    if (!hit || isPage || (isTouch && !onSelected)) {
      state.gesture = Object.assign(common, { type: "editTap", hit });
      return;
    }
    if (!onSelected) selectElement(hit);
    else flushNudge();
    dropGhost();
    state.gesture = Object.assign(common, { type: "elDrag", hit, start: at, dx: 0, dy: 0 });
  }

  function hasHandle(el, edge) {
    if (edge.length === 2) return true;
    const r = elementOnScreen(el.rect);
    return r.h >= 40 && (edge === "e" || edge === "w" || r.w >= 56);
  }

  function moveElement(g, e) {
    const at = pointInArtboard(e);
    if (g.type === "elResize") {
      const { card, w } = editedPage();
      const k = w / Math.max(card.w, 1) / state.camera.z;
      const box = resizedBox(g.orig, g.edge, (e.clientX - g.startX) * k, (e.clientY - g.startY) * k, e.shiftKey, [1, 1]);
      g.rect = { x: Math.round(box.x), y: Math.round(box.y), w: Math.round(box.w), h: Math.round(box.h) };
    } else {
      g.dx = Math.round(at.x - g.start.x);
      g.dy = Math.round(at.y - g.start.y);
      if (e.shiftKey) {
        if (Math.abs(g.dx) >= Math.abs(g.dy)) g.dy = 0;
        else g.dx = 0;
      }
      showGhost(g.dx, g.dy);
    }
    renderOverlay();
  }

  function dropElement(g) {
    const el = state.edit.selectedEl;
    if (!el) return;
    const fields = {};
    if (g.type === "elResize") {
      const { orig, rect, edge } = g;
      const byShape = edge.length === 1 && Math.round(orig.w) !== rect.w && Math.round(orig.h) !== rect.h;
      const w = /[ew]/.test(edge) || byShape ? rect.w : null;
      const h = /[ns]/.test(edge) || byShape ? rect.h : null;
      fields.resize = [w, h];
      const by = [edge.includes("w") ? Math.round(rect.x - orig.x) : 0, edge.includes("n") ? Math.round(rect.y - orig.y) : 0];
      if (by[0] || by[1]) fields.nudge = by;
      state.edit.selectedEl = Object.assign({}, el, { rect });
    } else {
      if (!g.dx && !g.dy) return dropGhost();
      fields.nudge = [g.dx, g.dy];
      state.edit.selectedEl = Object.assign({}, el, { rect: { x: el.rect.x + g.dx, y: el.rect.y + g.dy, w: el.rect.w, h: el.rect.h } });
    }
    renderOverlay();
    patchElement(fields);
  }

  // The part of the artboard's picture that shows the element goes along with the pointer.
  function showGhost(dx, dy) {
    const { card, w, h } = editedPage();
    const node = state.cardDom.get(card.id);
    const img = node && node.querySelector(".artboard-img");
    if (!img || !img.currentSrc) return;
    let ghost = dom.layerEdit.querySelector(".element-ghost");
    const box = artboardRectToWorldBox(card, [w, h], state.edit.selectedEl.rect);
    if (!ghost) {
      ghost = make("div", "element-ghost");
      ghost.style.width = `${box.w}px`;
      ghost.style.height = `${box.h}px`;
      ghost.style.backgroundImage = `url("${img.currentSrc}")`;
      ghost.style.backgroundSize = `${card.w}px ${card.h}px`;
      ghost.style.backgroundPosition = `${card.x - box.x}px ${card.y - box.y}px`;
      dom.layerEdit.appendChild(ghost);
    }
    ghost.style.transform = `translate(${box.x + (dx * card.w) / w}px, ${box.y + (dy * card.h) / h}px)`;
  }

  function dropGhost() {
    const ghost = dom.layerEdit.querySelector(".element-ghost");
    if (ghost) ghost.remove();
  }

  // The new picture of the artboard is there, and the element in its place in it.
  function settleGhost(cardId) {
    const g = state.gesture;
    if (state.edit.cardId === cardId && !(g && g.type === "elDrag")) dropGhost();
  }

  // ---- the keyboard

  // Arrow keys: the frame moves at once, the file once they rest.
  function nudgeElement(dx, dy) {
    if (!state.edit.selectedEl) return;
    const by = state.edit.nudge || { dx: 0, dy: 0 };
    clearTimeout(by.timer);
    state.edit.nudge = { dx: by.dx + dx, dy: by.dy + dy, timer: setTimeout(flushNudge, 260) };
    renderOverlay();
  }

  function flushNudge() {
    const { nudge, selectedEl } = state.edit;
    if (!nudge) return;
    clearTimeout(nudge.timer);
    state.edit.nudge = null;
    if (!selectedEl || (!nudge.dx && !nudge.dy)) return;
    const { x, y, w, h } = selectedEl.rect;
    patchElement({ nudge: [nudge.dx, nudge.dy] });
    state.edit.selectedEl = Object.assign({}, selectedEl, { rect: { x: x + nudge.dx, y: y + nudge.dy, w, h } });
  }

  function toggleStyle(name) {
    const el = state.edit.selectedEl;
    const now = (el && el.styles && el.styles[name]) || "";
    if (name === "font-weight") setStyle(name, parseInt(now, 10) >= 600 || now === "bold" ? "400" : "700");
    else setStyle(name, now === "italic" ? "normal" : "italic");
  }

  function stepFont(larger) {
    const el = state.edit.selectedEl;
    const size = parseFloat(el && el.styles && el.styles["font-size"]) || 16;
    setStyle("font-size", `${Math.max(Math.round(size + (larger ? 2 : -2)), 6)}px`);
  }

  function setStyle(name, value) {
    const el = state.edit.selectedEl;
    if (!el) return;
    patchElement({ style: { [name]: value } });
    // The next press counts from here, even before the file is written.
    state.edit.selectedEl = Object.assign({}, el, { styles: Object.assign({}, el.styles, { [name]: value }) });
    renderInspector();
  }

  function hideElement() {
    patchElement({ visible: false }, "Hidden. Undo shows it again.");
  }

  function deleteElement() {
    const el = state.edit.selectedEl;
    if (!el || el.tag === "html" || el.tag === "body") return;
    patchElement({ delete: true }, "Deleted from the page");
    selectElement(null);
  }

  function copyElementRef() {
    const el = state.edit.selectedEl;
    if (!el) return;
    const file = basename((state.edit.inspect && state.edit.inspect.file) || editedPage().card.htmlPath);
    const what = `${file}:${el.line || 0} (${el.selector})`;
    copyText(what, `Copied ${what}`);
  }

  function pinNote() {
    const el = state.edit.selectedEl;
    const page = editedPage();
    if (!el || !page) return;
    flushNudge();
    closeTyping();
    writeMark(page.card, state.edit.inspect, el, null);
  }

  // ---- typing

  // What is behind the element, as far as the page's styles say.
  function backgroundBehind(el) {
    const around = (state.edit.inspect.elements || [])
      .filter((o) => o.byteSpan && el.byteSpan && o.byteSpan.start <= el.byteSpan.start && o.byteSpan.end >= el.byteSpan.end)
      .sort((a, b) => b.byteSpan.start - a.byteSpan.start);
    for (const o of around) {
      const color = safeCssColor(o.styles && o.styles["background-color"]);
      if (color && !/^rgba\(.*, 0(\.\d+)?\)$/.test(color)) return color;
    }
    return "rgb(255, 255, 255)";
  }

  function brightness(color) {
    const [r, g, b] = (String(color).match(/[\d.]+/g) || [0, 0, 0]).map(Number);
    return (r * 0.299 + g * 0.587 + b * 0.114) / 255;
  }

  function openElementText(at) {
    const el = state.edit.selectedEl;
    const page = editedPage();
    if (!el || !page) return;
    if (!el.editableText) {
      showToast("This element has no text of its own that could be edited here");
      return;
    }
    flushNudge();
    closeCardText();
    const styles = el.styles || {};
    const box = artboardRectToWorldBox(page.card, [page.w, page.h], el.rect);
    const area = textField(el.text || "", "Text of the element", closeElementText);
    area.classList.add("element-editor");
    const css = area.style;
    css.transform = `translate(${box.x}px, ${box.y}px) scale(${page.card.w / page.w}, ${page.card.h / page.h})`;
    for (const name of ["font-family", "font-size", "font-weight", "font-style", "line-height", "letter-spacing", "text-align", "padding"]) {
      if (styles[name]) css.setProperty(name, styles[name]);
    }
    const ink = safeCssColor(styles.color) || "rgb(0, 0, 0)";
    let ground = backgroundBehind(el);
    // Over a photo or a gradient the styles do not say what is behind the letters.
    if (Math.abs(brightness(ink) - brightness(ground)) < 0.3) ground = brightness(ink) > 0.5 ? "rgb(24, 25, 28)" : "rgb(255, 255, 255)";
    css.color = ink;
    css.caretColor = ink;
    css.background = ground;
    css.outline = `${(2 / state.camera.z) * (page.w / page.card.w)}px solid var(--accent)`;
    const isBlock = !/^inline|^flex|^grid/.test(styles.display || "block") && el.tag !== "span";
    if (isBlock) {
      css.width = `${Math.ceil(el.rect.w) + 1}px`;
    } else {
      css.setProperty("field-sizing", "content");
      css.width = "auto";
      css.minWidth = `${Math.ceil(el.rect.w) + 1}px`;
      css.maxWidth = `${Math.max(page.w - el.rect.x, el.rect.w + 1)}px`;
    }
    const fit = () => {
      css.height = "auto";
      css.height = `${Math.max(area.scrollHeight, el.rect.h)}px`;
    };
    area.addEventListener("input", fit);
    state.edit.typing = { el, area };
    dom.layerEdit.appendChild(area);
    fit();
    area.focus({ preventScroll: true });
    placeCaret(area, at);
    renderOverlay();
  }

  function closeElementText(keep = true) {
    const t = state.edit.typing;
    if (!t) return;
    state.edit.typing = null;
    const text = t.area.value;
    t.area.remove();
    renderOverlay();
    if (keep && text !== (t.el.text || "")) patchElement({ text });
  }

  // ---- the file

  async function readSource(card, project) {
    const file = await apiPost("file.read", { path: card.htmlPath }, project);
    const source = { revision: file.revision, text: file.content };
    state.sources.set(card.id, source);
    return source;
  }

  // Changes the selected element in the file, one change after the other, and remembers how to take
  // each back.
  function patchElement(fields, done) {
    const { edit } = state;
    const { cardId, selectedEl: el } = edit;
    if (!cardId || !el) return;
    const step = { type: "source", cardId, change: null };
    pushStep(step);
    edit.pending += 1;
    enqueue(async (project) => {
      const card = getCard(cardId);
      if (!card) return dropStep(step);
      const seen = state.edit === edit && edit.inspect ? edit.inspect.revision : card.revision;
      try {
        let before = state.sources.get(cardId);
        // A page that cannot be read as text can still be changed, only not taken back.
        if (!before || before.revision !== seen) before = await readSource(card, project).catch(() => null);
        const body = Object.assign({ cardId, selector: el.selector }, fields);
        if (seen) body.revision = seen;
        const out = await apiPost("artboard.patch", body, project);
        if (out.changed && state.project === project) showRevision(card, out.revision);
        else dropGhost();
        const after = before && out.changed && (await readSource(card, project).catch(() => null));
        if (after && after.revision === out.revision && before.revision === out.previousRevision) {
          step.change = changeBetween(before.text, after.text, after.revision);
        } else {
          dropStep(step);
          if (out.changed) done = "Changed. This one cannot be undone: the file was changed again at the same moment";
        }
        if (state.project !== project) return;
        if (out.warning) showToast(out.warning, { color: "var(--warn)" });
        else if (done) showToast(done);
      } catch (err) {
        dropStep(step);
        dropGhost();
        if (state.project === project) {
          showToast(`Not changed: ${err.message || "no answer from the server"}`, { color: "var(--danger)" });
        }
      } finally {
        edit.pending -= 1;
      }
      if (state.edit === edit) await refreshActiveInspect();
    });
  }

  function showRevision(card, revision) {
    card.revision = revision;
    const node = state.cardDom.get(card.id);
    if (node) updateArtboardImage(node.querySelector(".artboard-img"), node.querySelector(".artboard-frame"), card, false);
  }

  // One change of a text that can be taken back after others wrote to the file: only its own letters
  // go back, and only where they are certain to be. As SourceChange in pkg/src/change.blood.
  function changeBetween(before, after, revision) {
    const isWord = (code) => (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code >= 128 || "-_.#%".includes(String.fromCharCode(code));
    const shorter = Math.min(before.length, after.length);
    let head = 0;
    while (head < shorter && before.charCodeAt(head) === after.charCodeAt(head)) head += 1;
    let tail = 0;
    while (tail < shorter - head && before.charCodeAt(before.length - 1 - tail) === after.charCodeAt(after.length - 1 - tail)) tail += 1;
    // Whole words: when someone makes 440px of the 44px written here, that is no longer this change.
    while (head > 0) {
      head -= 1;
      if (!isWord(after.charCodeAt(head))) break;
    }
    while (tail > 0) {
      tail -= 1;
      if (!isWord(after.charCodeAt(after.length - 1 - tail))) break;
    }
    const end = after.length - tail;
    const text = after.slice(head, end);
    let left = "";
    for (let far = 32; far <= 4096; far *= 2) {
      left = after.slice(Math.max(head - far, 0), head);
      if (far >= head || onlyPlace(after, left + text) >= 0) break;
    }
    let right = "";
    for (let far = 32; far <= 4096; far *= 2) {
      right = after.slice(end, end + far);
      if (far >= tail || onlyPlace(after, text + right) >= 0) break;
    }
    return { at: head, old: before.slice(head, before.length - tail), text, left, right, revision };
  }

  // `now` with the change taken back, or null when what it wrote is not there any more as it was.
  function takeBack(change, now) {
    let at = change.at;
    if (now.revision !== change.revision) {
      const byLeft = change.left.length >= 32 ? onlyPlace(now.text, change.left + change.text) : -1;
      const byRight = change.right.length >= 32 ? onlyPlace(now.text, change.text + change.right) : -1;
      const afterLeft = byLeft >= 0 ? byLeft + change.left.length : -1;
      if (afterLeft >= 0 && byRight >= 0 && afterLeft !== byRight) return null;
      at = afterLeft >= 0 ? afterLeft : byRight;
      if (at < 0) return null;
    }
    return now.text.slice(0, at) + change.old + now.text.slice(at + change.text.length);
  }

  function onlyPlace(text, part) {
    if (!part) return -1;
    const at = text.indexOf(part);
    return at >= 0 && text.indexOf(part, at + 1) < 0 ? at : -1;
  }

  async function stepSource(step, project, verb) {
    if (!step.change) return; // it was refused, and has said so
    const card = getCard(step.cardId);
    const now = card && (await readSource(card, project));
    const text = card ? takeBack(step.change, now) : null;
    if (text === null) {
      const err = new Error(card ? `${verb}: that place in the file was changed since` : `${verb}: the artboard is gone`);
      err.isGone = true;
      throw err;
    }
    const out = await apiPost("file.write", { path: card.htmlPath, content: text }, project);
    step.change = changeBetween(now.text, text, out.revision);
    state.sources.set(card.id, { revision: out.revision, text });
    if (state.project !== project) return;
    showRevision(card, out.revision);
    if (state.edit.cardId === card.id) await refreshActiveInspect();
    showToast(`${verb} in ${card.code || cardLabel(card)}`);
  }

  // =========================================================================
  // Notes on slides: a mark on an element or a part of an artboard, and what should change there.
  // Each is a note that tags an agent and is pinned to its place, so an agent finds it among its
  // mentions, and the Mac app shows it as a card.
  // =========================================================================

  const SMALL_SLIDE = 200; // px: on a slide narrower than this a finger covers several elements at once
  const isDone = (card) => (card.answered || []).length > 0;

  // Which notes are drawn as marks, with their artboards and the answers to them. None of these are
  // drawn as cards.
  function findMarks() {
    const byId = new Map(state.cards.map((card) => [card.id, card]));
    const marks = new Map();
    for (const card of state.cards) {
      const host = (card.kind === "note" || card.kind === "idea") && card.pin && byId.get(card.pin.artboardId);
      if (host) marks.set(card.id, { card, host, replies: [] });
    }
    for (const edge of state.edges) {
      const mark = marks.get(edge.from);
      const reply = byId.get(edge.to);
      if (mark && reply && reply.kind === "note" && !reply.pin) mark.replies.push(reply);
    }
    const wasOpen = new Set(state.marks.filter((mark) => !isDone(mark.card)).map((mark) => mark.card.id));
    state.marks = Array.from(marks.values());
    state.markIds = new Set(state.marks.flatMap((mark) => [mark.card.id, ...mark.replies.map((reply) => reply.id)]));
    const done = state.marks.filter((mark) => isDone(mark.card) && wasOpen.has(mark.card.id));
    if (done.length > 0) {
      const names = done.map((mark) => mark.card.code || cardLabel(mark.host)).join(", ");
      showToast(`Done: ${names}`, { agent: done[0].card.picked || "", color: "var(--mark-done)" });
    }
    if (state.mark && !openMarkRow()) {
      closeMark(false);
      showToast("That note or its slide was deleted while you had it open", { color: "var(--warn)" });
    }
    // An element may have moved since it was marked.
    for (const { card, host } of state.marks) {
      const had = state.inspects.get(host.id);
      if (!card.pin.mark && !(had && had.revision === host.revision)) inspectOf(host).catch(() => {});
    }
  }

  // The cards that are on the board as cards.
  function shownCards() {
    return state.cards.filter((card) => !state.markIds.has(card.id));
  }

  // The text without the tag that every one of these notes starts with.
  function markText(card) {
    return String(card.text || "").replace(/^\s*@agent\b\s*/i, "");
  }

  function taggedText(text) {
    const first = /^@([A-Za-z][\w-]*)/.exec(text);
    const isAgent = first && state.agents.some((a) => a.name && a.name.toLowerCase() === first[1].toLowerCase());
    return isAgent ? text : `@agent ${text}`;
  }

  function markNumber(card) {
    const found = /-(\d+)$/.exec(card.code || "");
    return found ? Number(found[1]) : 0;
  }

  function nextMarkCode(host) {
    const taken = state.marks.filter((mark) => mark.host.id === host.id).map((mark) => markNumber(mark.card));
    return `${host.code || "S"}-${Math.max(0, ...taken) + 1}`;
  }

  function markPlace(pin) {
    const el = pin.selector.split(">").pop().trim() || pin.tag;
    return pin.mark ? `a part of ${el}` : el;
  }

  function markInWorld(pin, host) {
    const at = Object.assign({ viewport: host.viewport }, cardLiveRect(host));
    const seen = state.inspects.get(host.id);
    const now = seen && seen.rects && seen.rects.get(pin.selector);
    return artboardRectToWorldBox(at, host.viewport, pin.mark || now || pin.rect);
  }

  const markOnScreen = (pin, host) => worldToScreen(markInWorld(pin, host));

  // The note that is open: one on the board, or the one being written.
  function openMarkRow() {
    if (!state.mark) return null;
    const { id, draft } = state.mark;
    if (!draft) return state.marks.find((mark) => mark.card.id === id) || null;
    const host = getCard(draft.pin.artboardId);
    return host && { card: draft, host, replies: [] };
  }

  // ---- pointing at a place

  function artboardAt(p) {
    return state.cards.filter((card) => card.kind === "artboard" && boxContains(card, p)).pop() || null;
  }

  // What the renderer says about an artboard; asked once for every state of its file.
  function inspectOf(card) {
    if (state.edit.cardId === card.id && state.edit.inspect) return Promise.resolve(state.edit.inspect);
    const had = state.inspects.get(card.id);
    if (had && had.revision === card.revision && !had.failed) return had.data;
    const entry = {
      revision: card.revision,
      data: apiPost("artboard.inspect", { cardId: card.id, limit: 400 }),
      rects: had && had.rects, // selector -> where the element is
    };
    state.inspects.set(card.id, entry);
    entry.data.then(
      (data) => {
        entry.rects = new Map(data.elements.map((el) => [el.selector, el.rect]));
        renderOverlay();
      },
      () => {
        entry.failed = true; // the next click asks again, drawing the board does not
      }
    );
    return entry.data;
  }

  // Outlines the element a click would mark.
  async function aimAt(e) {
    const { clientX, clientY } = e;
    const host = artboardAt(screenToWorld(clientX, clientY));
    state.aimAt = e;
    let el = null;
    if (host) {
      const data = await inspectOf(host).catch(() => null);
      if (state.aimAt !== e) return;
      el = data && elementAt(host, data, clientX, clientY);
    }
    const aim = el && state.tool === "annotate" && !state.gesture ? { host, el } : null;
    const same = aim && state.aim && state.aim.host.id === aim.host.id && state.aim.el === aim.el;
    if (same || (!aim && !state.aim)) return;
    state.aim = aim;
    renderOverlay();
  }

  // The smallest element that holds all of `r`.
  function elementAround(data, r) {
    const slack = 4;
    const holds = (el) =>
      el.rect.x <= r.x + slack &&
      el.rect.y <= r.y + slack &&
      el.rect.x + el.rect.w >= r.x + r.w - slack &&
      el.rect.y + el.rect.h >= r.y + r.h - slack;
    const around = data.elements.filter((el) => el.rect && holds(el));
    around.sort((a, b) => a.rect.w * a.rect.h - b.rect.w * b.rect.h);
    return around[0] || data.elements.find((el) => el.tag === "body") || data.elements[0] || null;
  }

  async function finishMark(g) {
    const host = getCard(g.hostId);
    if (!host) {
      if (!g.wasWriting) showToast("Click something on a slide, or drag over a part of it");
      return;
    }
    if (g.isTouch && !g.moved && host.w * state.camera.z < SMALL_SLIDE) {
      focusCard(host.id, { accountForInspector: true });
      showToast("Now tap what you mean, or draw a frame around it");
      return;
    }
    let data;
    try {
      data = await inspectOf(host);
    } catch (err) {
      showToast(err.message || "The slide could not be read", { color: "var(--danger)" });
      return;
    }
    if (state.tool !== "annotate" || state.mark || !getCard(host.id)) return;
    let region = null;
    if (g.moved) {
      const [vw, vh] = data.viewport || host.viewport || [1920, 1080];
      const across = (v) => Math.round(clamp((v - host.x) / host.w, 0, 1) * vw);
      const down = (v) => Math.round(clamp((v - host.y) / host.h, 0, 1) * vh);
      const box = boxOf({ x: across(g.from.x), y: down(g.from.y) }, { x: across(g.to.x), y: down(g.to.y) });
      if (box.w >= 4 && box.h >= 4) region = box;
    }
    const el = region ? elementAround(data, region) : elementAt(host, data, g.startX, g.startY);
    if (el) writeMark(host, data, el, region);
    else showToast("There is nothing to mark here");
  }

  // ---- writing one

  function writeMark(host, data, el, region) {
    const pin = buildElementPin(host, data, el);
    if (region) pin.mark = region;
    showMark({ draft: { id: "draft", code: nextMarkCode(host), pin, text: "" } });
  }

  function openMark(id) {
    closeTyping();
    closeMenu();
    if (!isNewCard(id)) showMark({ id });
  }

  function showMark(mark) {
    state.mark = mark;
    state.aim = null;
    const row = openMarkRow();
    if (!row) {
      state.mark = null;
      return;
    }
    dom.markText.value = markText(row.card);
    dom.markBubble.classList.remove("is-hidden");
    hideToast();
    renderMarkBubble();
    renderOverlay();
    // On a phone the bubble and the keyboard cover the lower part.
    if (window.innerWidth <= 720) reveal(markInWorld(row.card.pin, row.host), 0.4);
    dom.markText.focus({ preventScroll: true });
    dom.markText.setSelectionRange(dom.markText.value.length, dom.markText.value.length);
  }

  function closeMark(keep = true) {
    const row = openMarkRow();
    const wasOpen = Boolean(state.mark);
    const text = dom.markText.value.trim();
    state.mark = null;
    if (!wasOpen) return false;
    dom.markBubble.classList.add("is-hidden");
    if (row && keep && text && text !== markText(row.card)) {
      if (row.card.id === "draft") addMark(row, text);
      else patchMark(row.card, text);
    }
    renderOverlay();
    focusViewport();
    return true;
  }

  function addMark({ card, host }, text) {
    const size = { w: 240, h: 160 };
    const box = artboardRectToWorldBox(host, host.viewport, card.pin.mark || card.pin.rect);
    const at = spotBeside(host, box, size.w, size.h);
    addCard({
      kind: "note",
      text: taggedText(text),
      code: card.code,
      x: Math.round(at.x),
      y: Math.round(at.y),
      w: size.w,
      h: size.h,
      exact: true,
      after: host.id,
      pin: card.pin,
    });
    showToast(`Noted as ${card.code}. In your chat, say that you marked it on the board`);
  }

  function patchMark(card, text) {
    const step = {
      type: "patch",
      before: [{ id: card.id, patch: { text: card.text || "" } }],
      after: [{ id: card.id, patch: { text: taggedText(text) } }],
    };
    pushStep(step);
    applyPatches(step.after);
  }

  function deleteOpenMark() {
    const id = state.mark && state.mark.id;
    closeMark(false);
    if (id) deleteCardIds([id]);
  }

  function onMarkKey(e) {
    e.stopPropagation();
    if (e.isComposing) return;
    // On a touch keyboard there is no Shift+Enter for a new line.
    const isTouch = window.matchMedia("(pointer: coarse)").matches;
    const saves = e.key === "Enter" && (e.metaKey || e.ctrlKey || (!e.shiftKey && !isTouch));
    if (!saves && e.key !== "Escape") return;
    e.preventDefault();
    closeMark(!(e.key === "Escape" && e.shiftKey));
  }

  // ---- drawing them

  // Everything in the bubble but the text, which is the person's while it is open.
  function renderMarkBubble() {
    const row = openMarkRow();
    if (!row) return;
    const { card, replies } = row;
    dom.markWhere.textContent = [card.code, markPlace(card.pin)].filter(Boolean).join(" · ");
    dom.markWhere.title = `${basename(card.pin.file)}:${card.pin.line} ${card.pin.selector}`;
    dom.markReplies.textContent = "";
    for (const reply of replies) {
      const item = make("div", "mark-reply");
      item.append(make("strong", "", reply.updatedBy || "Agent"), document.createTextNode(` ${reply.text || ""}`));
      dom.markReplies.appendChild(item);
    }
    const isDraft = card.id === "draft";
    dom.markStatus.textContent = isDraft ? "" : markStatus(card);
    dom.markStatus.dataset.state = markState(card);
    dom.btnMarkDelete.title = isDraft ? "Drop it (Shift+Esc)" : "Delete this note";
    dom.btnMarkDelete.setAttribute("aria-label", dom.btnMarkDelete.title);
    placeMarkBubble();
  }

  function markState(card) {
    return isDone(card) ? "done" : card.picked ? "busy" : "open";
  }

  function markStatus(card) {
    if (isDone(card)) return `Done${card.picked ? ` by ${card.picked}` : ""}. Change the text to ask again`;
    return card.picked ? `${card.picked} has it` : "Open";
  }

  function placeMarkBubble() {
    const row = openMarkRow();
    if (!row) return;
    const { style } = dom.markBubble;
    if (window.innerWidth <= 720) {
      style.left = style.top = ""; // a sheet at the bottom
      return;
    }
    const r = markOnScreen(row.card.pin, row.host);
    const view = dom.viewport.getBoundingClientRect();
    const [w, h, gap] = [dom.markBubble.offsetWidth, dom.markBubble.offsetHeight, 16];
    const [left, top, right, bottom] = [12, 60, view.width - (state.edit.cardId ? 296 : 12), view.height - 72];
    const spots = [
      [r.x + r.w + gap, r.y],
      [r.x - w - gap, r.y],
      [r.x, r.y + r.h + gap],
      [r.x, r.y - h - gap],
    ];
    const fits = ([x, y]) => x >= left && y >= top && x + w <= right && y + h <= bottom;
    const [x, y] = spots.find(fits) || [r.x + gap, r.y + r.h + gap];
    style.left = `${n1(clamp(x, left, Math.max(right - w, left)))}px`;
    style.top = `${n1(clamp(y, top, Math.max(bottom - h, top)))}px`;
  }

  function markOverlay() {
    let svg = "";
    const g = state.gesture;
    const open = openMarkRow();
    for (const { card, host } of visibleMarks()) {
      const on = (open && open.card.id === card.id) || state.hoverMarkId === card.id;
      if (!on && !card.pin.mark) continue;
      svg += svgRect(`ov-mark is-${markState(card)}${on ? " is-on" : ""}`, markOnScreen(card.pin, host), 1, 4);
    }
    if (g && g.type === "mark" && g.moved && g.hostId) {
      svg += svgRect("ov-mark is-open is-on", worldToScreen(boxOf(g.from, g.to)), 0, 4);
    } else if (state.aim && !g) {
      const { host, el } = state.aim;
      const r = markOnScreen({ rect: el.rect }, host);
      svg += svgRect("ov-element-hover", r);
      elementChip(formatElShort(el), r, worldToScreen(cardLiveRect(host)), false);
    }
    return svg;
  }

  function visibleMarks() {
    const only = state.edit.cardId;
    const open = openMarkRow();
    const rows = open && open.card.id === "draft" ? state.marks.concat(open) : state.marks;
    return rows.filter(({ host }) => (!only || host.id === only) && !state.erasingIds.has(host.id));
  }

  function renderMarks() {
    const seen = new Set();
    const taken = new Map();
    for (const { card, host } of visibleMarks()) {
      seen.add(card.id);
      let btn = state.markDom.get(card.id);
      if (!btn) {
        btn = make("button", "mark");
        btn.addEventListener("pointerdown", (e) => e.stopPropagation());
        btn.addEventListener("click", () => card.id !== "draft" && openMark(btn.dataset.id));
        for (const type of ["pointerenter", "pointerleave"]) {
          btn.addEventListener(type, () => {
            state.hoverMarkId = type === "pointerenter" ? btn.dataset.id : null;
            renderOverlay();
          });
        }
        btn.dataset.id = card.id;
        state.markDom.set(card.id, btn);
        dom.marks.appendChild(btn);
      }
      const look = markState(card);
      const label = look === "done" ? "✓" : String(markNumber(card) || "•");
      if (btn.textContent !== label) btn.textContent = label;
      btn.dataset.state = look;
      btn.title = `${card.code || ""} ${markText(card)}`.trim();
      btn.setAttribute("aria-label", `Note ${card.code || ""}: ${markText(card)}`);
      // Marks that begin at one place stand side by side.
      const r = markOnScreen(card.pin, host);
      const key = `${Math.round(r.x / 8)} ${Math.round(r.y / 8)}`;
      const nth = taken.get(key) || 0;
      taken.set(key, nth + 1);
      btn.style.transform = `translate(${n1(r.x + nth * 24)}px, ${n1(r.y)}px)`;
    }
    for (const [id, btn] of state.markDom) {
      if (seen.has(id)) continue;
      btn.remove();
      state.markDom.delete(id);
      if (state.hoverMarkId === id) state.hoverMarkId = null;
    }
    placeMarkBubble();
  }

  // ---- the list of them

  function renderNotesButton() {
    const open = state.marks.filter((mark) => !isDone(mark.card)).length;
    dom.btnNotes.classList.toggle("is-hidden", state.marks.length === 0);
    dom.app.classList.toggle("has-notes", state.marks.length > 0);
    dom.notesCount.textContent = open > 0 ? String(open) : "✓";
    dom.notesCount.classList.toggle("is-done", open === 0);
    if (state.marks.length === 0 && state.menu === "notes") closeMenu();
    else if (state.menu === "notes") renderNotesMenu();
  }

  function renderNotesMenu() {
    dom.notesList.textContent = "";
    const rank = { open: 0, busy: 1, done: 2 };
    const rows = state.marks.slice().sort((a, b) => rank[markState(a.card)] - rank[markState(b.card)]);
    for (const { card, host, replies } of rows) {
      const row = make("button", "menu-row note-row");
      const badge = make("span", "mark", isDone(card) ? "✓" : String(markNumber(card) || "•"));
      badge.dataset.state = markState(card);
      const last = replies[replies.length - 1];
      const where = `${card.code || host.code || cardLabel(host)} · ${markPlace(card.pin)}`;
      row.append(
        badge,
        make("span", "menu-row-title", markText(card)),
        make("span", "menu-row-detail", last ? `${last.updatedBy || "Agent"}: ${last.text}` : where)
      );
      row.addEventListener("click", () => goToMark(card.id));
      dom.notesList.appendChild(row);
    }
    const done = rows.filter((mark) => isDone(mark.card)).length;
    dom.btnNotesCopy.classList.toggle("is-hidden", done === rows.length);
    dom.btnNotesClear.classList.toggle("is-hidden", done === 0);
    dom.btnNotesClear.textContent = `Clear done (${done})`;
  }

  function goToMark(id) {
    const mark = state.marks.find((m) => m.card.id === id);
    closeMenu();
    if (!mark) return;
    if (!state.edit.cardId) focusCard(mark.host.id, { accountForInspector: window.innerWidth <= 720 });
    else if (state.edit.cardId !== mark.host.id) exitArtboardEdit();
    openMark(id);
  }

  function clearDoneMarks() {
    closeMenu();
    deleteCardIds(state.marks.filter((mark) => isDone(mark.card)).map((mark) => mark.card.id));
  }

  // For an agent that is not connected to the board, or to say it in one go.
  function copyMarks() {
    const open = state.marks.filter((mark) => !isDone(mark.card));
    const lines = open.map(({ card, host }) => {
      const { pin } = card;
      const where = [`${basename(host.htmlPath || pin.file)}:${pin.line}`, pin.selector];
      if (pin.mark) where.push(`the part at x ${pin.mark.x}, y ${pin.mark.y}, ${pin.mark.w}×${pin.mark.h} px`);
      return `- ${card.code || host.code || ""}: ${markText(card)}\n  (${where.join(", ")})`;
    });
    closeMenu();
    copyText(
      `Please do my notes on the board "${state.project}" at ${window.location.origin}:\n\n${lines.join("\n")}\n\n` +
        "If you are connected to the board, its mentions tool has them too: call mention_done for each when it is done.",
      open.length === 1 ? "Copied the note" : `Copied ${open.length} notes`
    );
  }

  // =========================================================================
  // Around the board: what is drawn in screen pixels, the map, the menus
  // =========================================================================

  function worldToScreen(r) {
    const { x, y, z } = state.camera;
    return { x: r.x * z + x, y: r.y * z + y, w: r.w * z, h: r.h * z };
  }

  // The pointer in the pixels of the viewport.
  function viewportPoint(e) {
    const rect = dom.viewport.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  const n1 = (v) => Math.round(v * 10) / 10;

  function svgRect(cls, r, out = 0, radius = 0) {
    const w = Math.max(r.w + out * 2, 0);
    const h = Math.max(r.h + out * 2, 0);
    return `<rect class="${cls}" x="${n1(r.x - out)}" y="${n1(r.y - out)}" width="${n1(w)}" height="${n1(h)}" rx="${n1(radius)}"/>`;
  }

  function svgHandles(cls, r, sides) {
    const spots = [[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]];
    if (sides && r.w >= 56 && r.h >= 40) spots.push([r.x + r.w / 2, r.y], [r.x + r.w / 2, r.y + r.h]);
    if (sides && r.h >= 40) spots.push([r.x, r.y + r.h / 2], [r.x + r.w, r.y + r.h / 2]);
    return spots.map(([x, y]) => svgRect(cls, { x: x - 4, y: y - 4, w: 8, h: 8 }, 0, 2)).join("");
  }

  function addChip(cls, text, x, y, anchor = "") {
    const chip = document.createElement("div");
    chip.className = `chip ${cls}`;
    chip.textContent = text;
    chip.style.transform = `translate(${n1(x)}px, ${n1(y)}px) ${anchor}`;
    dom.overlayChips.appendChild(chip);
    return chip;
  }

  function cardRadius(card) {
    return ({ note: 10, area: 14, image: 8, idea: 4 }[card.kind] || 2) * state.camera.z;
  }

  function renderOverlay() {
    dom.overlayChips.textContent = "";
    const g = state.gesture;
    let svg = state.edit.cardId ? elementOverlay() : cardOverlay();
    if (g && g.type === "marquee") svg += svgRect("ov-marquee", worldToScreen(boxOf(g.from, g.to)));
    if (g && g.type === "area" && g.moved) svg += svgRect("ov-area", worldToScreen(boxOf(g.from, g.to)), 0, 14);
    if (g && g.type === "connect") svg += draftWire(g);
    dom.overlaySvg.innerHTML = svg + markOverlay();
    renderMarks();
  }

  function boxOf(a, b) {
    return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
  }

  function boundsOf(rects) {
    const x = Math.min(...rects.map((r) => r.x));
    const y = Math.min(...rects.map((r) => r.y));
    return {
      x,
      y,
      w: Math.max(...rects.map((r) => r.x + r.w)) - x,
      h: Math.max(...rects.map((r) => r.y + r.h)) - y,
    };
  }

  function cardOverlay() {
    let svg = "";
    const hovered = state.hoverCardId && !state.selectedIds.has(state.hoverCardId) && getCard(state.hoverCardId);
    if (hovered) svg += svgRect("ov-hover", worldToScreen(cardLiveRect(hovered)), 1, cardRadius(hovered));
    const cards = state.cards.filter((card) => state.selectedIds.has(card.id));
    for (const card of cards) {
      svg += svgRect("ov-selected", worldToScreen(cardLiveRect(card)), 1, cardRadius(card));
    }
    if (cards.length > 1) return svg + svgRect("ov-group", worldToScreen(boundsOf(cards.map(cardLiveRect))), 6);
    if (cards.length === 1 && !isTyping()) {
      const r = worldToScreen(cardLiveRect(cards[0]));
      if (canResize(cards[0], r)) svg += svgHandles("ov-handle", r, false);
      if (isConnectable(cards[0])) {
        svg += `<circle class="ov-port" cx="${n1(r.x + r.w + PORT_GAP)}" cy="${n1(r.y + r.h / 2)}" r="5"/>`;
      }
    }
    return svg;
  }

  // ---- map

  function visibleWorldRect() {
    const { x, y, z } = state.camera;
    const rect = dom.viewport.getBoundingClientRect();
    return { x: -x / z, y: -y / z, w: rect.width / z, h: rect.height / z };
  }

  function mapProjection(width, height) {
    const all = boundsOf(shownCards().map(cardLiveRect).concat(visibleWorldRect()));
    const pad = Math.max(all.w, all.h) * 0.04;
    const [w, h] = [all.w + pad * 2, all.h + pad * 2];
    const k = Math.min((width - 16) / w, (height - 16) / h);
    return { k, x: width / 2 - (all.x + all.w / 2) * k, y: height / 2 - (all.y + all.h / 2) * k };
  }

  function scheduleMap() {
    if (state.mapRaf || dom.app.classList.contains("no-map")) return;
    state.mapRaf = requestAnimationFrame(() => {
      state.mapRaf = 0;
      drawMap();
    });
  }

  function drawMap() {
    const canvas = dom.minimapCanvas;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    // The map holds still while it is dragged on: it would run away under the pointer.
    const map = state.mapDrag || mapProjection(width, height);
    state.map = map;
    const c = canvas.getContext("2d");
    c.scale(dpr, dpr);
    const css = getComputedStyle(document.documentElement);
    const color = (name) => css.getPropertyValue(name).trim();
    const fill = (card, name, alpha) => {
      const r = cardLiveRect(card);
      c.globalAlpha = alpha;
      c.fillStyle = color(name);
      c.fillRect(r.x * map.k + map.x, r.y * map.k + map.y, Math.max(r.w * map.k, 1), Math.max(r.h * map.k, 1));
    };
    const looks = [
      ["area", "--area-border", 0.18],
      ["artboard", "--text-muted", 0.55],
      ["image", "--text-muted", 0.35],
      ["note", "--text-muted", 0.4],
      ["idea", "--idea-border", 1],
    ];
    const cards = shownCards();
    for (const [kind, name, alpha] of looks) {
      for (const card of cards) {
        if (card.kind !== kind) continue;
        const on = kind === "artboard" && state.selectedIds.has(card.id);
        fill(card, on ? "--selection" : name, on ? 1 : alpha);
      }
    }
    const seen = visibleWorldRect();
    const box = [seen.x * map.k + map.x, seen.y * map.k + map.y, seen.w * map.k, seen.h * map.k];
    c.globalAlpha = 0.08;
    c.fillStyle = color("--accent");
    c.fillRect(...box);
    c.globalAlpha = 1;
    c.strokeStyle = color("--accent");
    c.lineWidth = 1.5;
    c.strokeRect(...box);
  }

  function onMapPointer(e) {
    if (e.type === "pointerdown") {
      e.preventDefault();
      cancelCameraAnim();
      dom.minimap.setPointerCapture(e.pointerId);
      state.mapDrag = state.map;
    }
    const map = state.mapDrag;
    if (!map) return;
    if (e.type === "pointerup" || e.type === "pointercancel") {
      state.mapDrag = null;
      scheduleMap();
      return;
    }
    const at = dom.minimapCanvas.getBoundingClientRect();
    const rect = dom.viewport.getBoundingClientRect();
    state.camera.x = rect.width / 2 - ((e.clientX - at.left - map.x) / map.k) * state.camera.z;
    state.camera.y = rect.height / 2 - ((e.clientY - at.top - map.y) / map.k) * state.camera.z;
    applyCamera();
  }

  // Whether there is room for the map, and for the zoom beside the tools.
  function layoutHud() {
    const crowded = window.innerWidth < 920;
    dom.app.classList.toggle("is-crowded", crowded);
    dom.app.classList.toggle("no-map", crowded || window.innerHeight < 520);
    applyCamera();
  }

  // ---- menus

  const MENUS = {
    boards: ["boardsMenu", "btnBoards"],
    notes: ["notesMenu", "btnNotes"],
    pdf: ["pdfMenu", "btnPdf"],
  };

  // ---- the menu of a right click, or of a finger that rests

  const LONG_PRESS = 500; // ms
  const IS_MAC = /Mac/.test(navigator.platform);

  function onContextMenu(e) {
    if (isEditableTarget(e.target)) return; // there the browser's own menu has Paste
    e.preventDefault();
    if (e.pointerType === "touch" || state.activePointers.size > 0) return;
    openContextMenu(e);
  }

  // Browsers on iPhone and iPad send no contextmenu event, so the time is taken here.
  function watchLongPress(e) {
    clearTimeout(state.longPress);
    const g = state.gesture;
    if (e.pointerType !== "touch" || !g || !["panOrSelect", "panOrClear", "cardDrag", "editTap"].includes(g.type)) return;
    const at = { clientX: e.clientX, clientY: e.clientY, pointerType: "touch", target: e.target };
    state.longPress = setTimeout(() => {
      if (state.gesture !== g || g.moved) return;
      cancelGesture();
      openContextMenu(at);
    }, LONG_PRESS);
  }

  function openContextMenu(e) {
    cancelCameraAnim();
    closeMenu();
    closeTyping();
    flushCardNudge();
    const mark = e.target.closest && e.target.closest(".mark");
    showContextMenu(mark ? markActions(mark.dataset.id) : placeActions(e), e);
  }

  function showContextMenu(rows, e) {
    closeMenu();
    dom.contextMenu.textContent = "";
    for (const row of rows) {
      if (!row) {
        dom.contextMenu.appendChild(make("div", "popover-rule"));
        continue;
      }
      const [label, run, { key = "", danger = false, title = "" } = {}] = row;
      const btn = onPress(make("button", danger ? "context-row is-danger" : "context-row"), run);
      btn.setAttribute("role", "menuitem");
      btn.title = title;
      btn.append(make("span", "", label), make("kbd", "", key));
      dom.contextMenu.appendChild(btn);
    }
    state.menu = "context";
    dom.contextMenu.classList.remove("is-hidden");
    const { offsetWidth: w, offsetHeight: h, style } = dom.contextMenu;
    style.left = `${clamp(e.clientX, 8, Math.max(window.innerWidth - w - 8, 8))}px`;
    style.top = `${clamp(e.clientY, 8, Math.max(window.innerHeight - h - 8, 8))}px`;
    dom.contextMenu.focus({ preventScroll: true });
  }

  function markActions(id) {
    return [
      ["Open note", () => openMark(id)],
      ["Delete note", () => deleteCardIds([id]), { danger: true }],
    ];
  }

  function placeActions(e) {
    const card = cardAt(e);
    if (state.edit.cardId) {
      if (card && card.id === state.edit.cardId) return elementActions(e, card);
      exitArtboardEdit();
    }
    if (!card || isNewCard(card.id)) return boardActions();
    if (!state.selectedIds.has(card.id)) selectOnly(card.id, true);
    const ids = Array.from(state.selectedIds);
    if (ids.length > 1) {
      const slides = pickedArtboards().length;
      return [
        ["Show selection", fitSelection, { key: "⇧2" }],
        slides > 0 && [`Export ${slides === 1 ? "1 artboard" : `${slides} artboards`} as PDF…`, exportPicked],
        null,
        deleteRow(`Delete ${ids.length} cards`, ids, slides > 0),
      ].filter((row) => row !== false);
    }
    if (card.kind === "artboard") return artboardActions(card, ["Edit artboard", () => openCard(card), { key: "↵" }]);
    return [
      TYPED_KINDS.has(card.kind) && ["Edit text", () => openCard(card), { key: "↵" }],
      TYPED_KINDS.has(card.kind) && null,
      deleteRow("Delete", ids),
    ].filter((row) => row !== false);
  }

  function artboardActions(card, first) {
    return [
      first,
      ["Annotate", () => setTool("annotate"), { key: "K" }],
      ["Duplicate", () => duplicateArtboard(card.id)],
      ["Export as PDF…", exportPicked],
      null,
      deleteRow("Delete artboard", [card.id], true),
    ];
  }

  function deleteRow(label, ids, keepsFile) {
    const title = keepsFile ? "Takes it off the board. The HTML file stays in the folder" : "";
    // In an open artboard that key deletes the element.
    return [label, () => deleteCardIds(ids), { key: state.edit.cardId ? "" : "⌫", danger: true, title }];
  }

  function exportPicked() {
    state.pdfSelectedOnly = true;
    openMenu("pdf");
  }

  function elementActions(e, card) {
    const el = hitTestActiveArtboard(e.clientX, e.clientY);
    const rest = artboardActions(card, ["Close artboard", () => exitArtboardEdit(), { key: "Esc" }]);
    if (!el || el.tag === "html" || el.tag === "body") return rest;
    if (!isSameElement(el, state.edit.selectedEl)) selectElement(el);
    return [
      el.editableText && ["Edit text", () => openElementText(), { key: "↵" }],
      ["Note for an agent", pinNote, { key: "M" }],
      ["Copy file:line", copyElementRef],
      ["Hide element", hideElement],
      ["Delete element", deleteElement, { key: "⌫", danger: true }],
      null,
      ...rest,
    ].filter((row) => row !== false && row !== undefined);
  }

  function boardActions() {
    return [
      ["New artboard…", () => openModal("slide")],
      ["Select all", selectAll, { key: IS_MAC ? "⌘A" : "Ctrl+A" }],
      ["Show everything", () => fitAll(true), { key: "⇧1" }],
    ];
  }

  function onContextKey(e) {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (e.key === "Enter" || e.key === " ") e.stopPropagation();
    if (!step) return;
    e.preventDefault();
    e.stopPropagation();
    const rows = Array.from(dom.contextMenu.querySelectorAll("button"));
    const at = rows.indexOf(document.activeElement);
    rows[at < 0 ? (step > 0 ? 0 : rows.length - 1) : (at + step + rows.length) % rows.length].focus();
  }

  function openMenu(name) {
    const was = state.menu;
    closeMenu();
    closeMark();
    if (was === name) return;
    state.menu = name;
    if (name === "boards") {
      renderBoardsMenu();
      loadProjects().then(() => state.menu === "boards" && renderBoardsMenu());
    } else if (name === "notes") {
      renderNotesMenu();
    } else {
      renderPdfMenu();
    }
    const [menu, btn] = MENUS[name];
    dom[menu].classList.remove("is-hidden");
    dom[btn].setAttribute("aria-expanded", "true");
  }

  function closeMenu() {
    if (!state.menu) return false;
    state.menu = null;
    dom.contextMenu.classList.add("is-hidden");
    for (const [menu, btn] of Object.values(MENUS)) {
      dom[menu].classList.add("is-hidden");
      dom[btn].setAttribute("aria-expanded", "false");
    }
    return true;
  }

  function make(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    if (tag === "button") el.type = "button";
    return el;
  }

  function onPress(el, run) {
    el.addEventListener("click", (e) => {
      closeMenu();
      run(e);
    });
    return el;
  }

  function boardLink(name) {
    const url = new URL(window.location.href);
    url.search = "";
    url.hash = "";
    url.searchParams.set("project", name);
    if (state.board) url.searchParams.set("board", state.board);
    return url.toString();
  }

  // A link, so that a new tab, a copied address and the like work as with any other link.
  function linkToBoard(el, name) {
    el.href = boardLink(name);
    el.addEventListener("click", (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
      e.preventDefault();
      openBoard(name);
    });
    return el;
  }

  function openBoard(name) {
    closeMenu();
    closeHome();
    if (name !== state.project) switchProject(name, { fit: true });
  }

  function artboardWords(n) {
    return n === 1 ? "1 artboard" : `${n} artboards`;
  }

  function mcpAddress() {
    // The app has several boards behind one port; a server with an address of its own has one.
    if (!state.auth.publicUrl) return onBoard(`${window.location.origin}/mcp`);
    return `${state.auth.publicUrl.replace(/\/+$/, "")}/mcp`;
  }

  function connectMessage() {
    const signIn = state.auth.authRequired
      ? " It asks you to sign in: open the page it names and I will confirm there. If you cannot, ask me for the access token and send it as a bearer token."
      : "";
    return `Connect to Napkin Canvas with this MCP server: ${mcpAddress()}

Napkin Canvas is the board I look at your designs on. Add that address to your own MCP settings as a remote (HTTP) server named napkin.${signIn} If it only loads after a restart, tell me. Then call its agent_join tool and follow the instructions the server gives you.

The board I have open is the project "${state.project}": name it on every call. Look at a screenshot of your work before you tell me it is done.`;
  }

  async function copyText(text, done) {
    try {
      await navigator.clipboard.writeText(text);
      showToast(done);
    } catch (_) {
      window.prompt("Copy this:", text);
    }
  }

  function renderBoardsMenu() {
    const menu = dom.boardsMenu;
    menu.textContent = "";
    const home = onPress(make("button", "menu-row"), openHome);
    home.append(make("span", "menu-row-title", "‹  All boards"), make("span", "menu-row-side", `${MOD_KEY}O`));
    const buttons = make("div", "popover-buttons");
    buttons.append(
      onPress(make("button", "menu-btn", "Copy link"), () => copyText(boardLink(state.project), "Copied the link to this board")),
      onPress(make("button", "menu-btn", "Copy for an agent"), () => copyText(connectMessage(), "Copied. Paste it into your agent's chat."))
    );
    menu.append(
      home,
      make("div", "popover-label", "THIS BOARD IS SAVED ON"),
      make("div", "", window.location.host),
      make("div", "popover-note", `Agents connect to ${mcpAddress()}`),
      buttons,
      make("div", "popover-rule"),
      make("div", "popover-label", "OTHER BOARDS")
    );
    const others = sortedBoards().filter((p) => p.name !== state.project);
    for (const board of others.slice(0, 6)) {
      const row = linkToBoard(make("a", "menu-row"), board.name);
      row.append(
        make("span", "menu-row-title", board.name),
        make("span", "menu-row-side", artboardWords(board.artboardCount || 0))
      );
      menu.appendChild(row);
    }
    if (others.length > 6) menu.appendChild(make("div", "popover-note", `${others.length - 6} more in All boards.`));
    if (others.length === 0) menu.appendChild(make("div", "popover-note", "Other boards will be listed here."));
    const more = make("div", "popover-buttons");
    more.appendChild(onPress(make("button", "menu-btn", "New board…"), () => openModal("project")));
    const here = state.projects.find((p) => p.name === state.project);
    if (here && !here.isDefault) {
      const remove = () => openHome().then(() => deleteBoard(here.name));
      more.appendChild(onPress(make("button", "menu-btn is-danger", "Delete this board"), remove));
    }
    if (state.auth.authRequired) more.appendChild(onPress(make("button", "menu-btn", "Sign out"), onSignOut));
    menu.appendChild(more);
  }

  function pickedArtboards() {
    const ids = state.edit.cardId ? [state.edit.cardId] : Array.from(state.selectedIds);
    return ids.map(getCard).filter((card) => card && card.kind === "artboard");
  }

  function renderPdfMenu() {
    const total = state.cards.filter((card) => card.kind === "artboard").length;
    const picked = pickedArtboards().length;
    const scoped = total > 1 && picked >= 1 && picked < total;
    if (!scoped) state.pdfSelectedOnly = false;
    dom.pdfScope.classList.toggle("is-hidden", !scoped);
    for (const btn of dom.pdfScope.children) {
      const selected = btn.dataset.scope === "selected";
      btn.textContent = selected ? `Selected (${picked})` : `All (${total})`;
      btn.classList.toggle("is-active", selected === Boolean(state.pdfSelectedOnly));
      btn.setAttribute("aria-pressed", String(selected === Boolean(state.pdfSelectedOnly)));
    }
  }

  async function exportPdf(compression) {
    const ids = state.pdfSelectedOnly ? pickedArtboards().map((card) => card.id) : [];
    closeMenu();
    const suffix = compression === "original" ? "" : `-${compression}`;
    const filename = `${state.project}-${ids.length === 1 ? "slide" : "deck"}${suffix}.pdf`;
    const params = new URLSearchParams({ compression });
    if (ids.length > 0) params.set("cardIds", ids.join(","));
    dom.btnPdf.disabled = true;
    showToast("Exporting the PDF…", { duration: 120000 });
    try {
      const res = await fetch(
        onBoard(`/export/${encodeURIComponent(state.project)}/${encodeURIComponent(filename)}?${params}`),
        { credentials: "same-origin" }
      );
      if (!res.ok) await parseResponse(res);
      const blob = await res.blob();
      const pages = Number(res.headers.get("X-Canvas-Pdf-Pages") || "0");
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      const pageText = pages > 0 ? `${pages} ${pages === 1 ? "page" : "pages"}, ` : "";
      showToast(`Exported ${filename} (${pageText}${formatPdfBytes(blob.size)})`);
    } catch (err) {
      showToast(`PDF export failed: ${err.message || "no answer from the server"}`, { color: "var(--danger)" });
    } finally {
      dom.btnPdf.disabled = false;
    }
  }

  // =========================================================================
  // All boards
  // =========================================================================

  function openedTimes() {
    try {
      return safeJsonParse(localStorage.getItem(STORAGE_OPENED) || "{}") || {};
    } catch (_) {
      return {};
    }
  }

  function noteOpened(name) {
    try {
      localStorage.setItem(STORAGE_OPENED, JSON.stringify(Object.assign(openedTimes(), { [name]: Date.now() })));
    } catch (_) {
      // storage unavailable: the boards are listed by name then
    }
  }

  // The board opened last comes first.
  function sortedBoards() {
    const opened = openedTimes();
    return state.projects
      .slice()
      .sort((a, b) => (opened[b.name] || 0) - (opened[a.name] || 0) || a.name.localeCompare(b.name));
  }

  function openedWords(name) {
    const at = openedTimes()[name];
    if (!at) return "";
    const day = (t) => new Date(t).setHours(0, 0, 0, 0);
    const days = Math.round((day(Date.now()) - day(at)) / 86400000);
    if (days <= 0) return " · opened today";
    if (days === 1) return " · opened yesterday";
    return days < 30 ? ` · opened ${days} days ago` : ` · opened ${new Date(at).toLocaleDateString()}`;
  }

  async function openHome() {
    closeTyping();
    closeMenu();
    state.home = { selected: 0, pictures: state.home ? state.home.pictures : new Map() };
    dom.home.classList.remove("is-hidden");
    dom.homeFilter.value = "";
    dom.homeBackName.textContent = `Back to ${state.project}`;
    renderHome();
    dom.homeFilter.focus();
    await loadProjects();
    if (!homeIsOpen()) return;
    renderHome();
    await Promise.all(state.projects.map(loadHomePicture));
  }

  function homeIsOpen() {
    return !dom.home.classList.contains("is-hidden");
  }

  function closeHome() {
    if (!homeIsOpen()) return;
    dom.home.classList.add("is-hidden");
    focusViewport();
  }

  async function loadHomePicture(board) {
    try {
      const data = await apiPost("board.get", {}, board.name);
      const artboards = (data.cards || [])
        .filter((card) => card.kind === "artboard")
        .sort((a, b) => (a.order || 0) - (b.order || 0))
        .slice(0, 6);
      state.home.pictures.set(board.name, artboards);
    } catch (_) {
      return; // the card stays without a picture
    }
    for (const el of dom.homeCards.querySelectorAll(".home-card")) {
      if (el.dataset.name === board.name) fillHomePicture(el.querySelector(".home-picture"), board.name);
    }
  }

  // All artboards of one height, in one row or two, whichever shows them larger.
  function arrangePictures(aspects) {
    const [width, height, gap] = [100 * 1.6, 100, 4];
    const [roomW, roomH] = [width - 20, height - 20];
    const rowsOf = (columns) => {
      const rows = [];
      for (let i = 0; i < aspects.length; i += columns) rows.push(aspects.slice(i, i + columns));
      return rows;
    };
    const heightOf = (columns) => {
      const rows = rowsOf(columns);
      return Math.min(
        (roomH - gap * (rows.length - 1)) / rows.length,
        ...rows.map((row) => (roomW - gap * (row.length - 1)) / row.reduce((sum, a) => sum + a, 0))
      );
    };
    const two = Math.ceil(aspects.length / 2);
    const columns = heightOf(two) > heightOf(aspects.length) * 1.15 ? two : aspects.length;
    const each = heightOf(columns);
    const rows = rowsOf(columns);
    const widest = Math.max(...rows.map((row) => row.reduce((sum, a) => sum + a * each + gap, -gap)));
    const top = (height - each * rows.length - gap * (rows.length - 1)) / 2;
    return rows.flatMap((row, i) => {
      let x = (width - widest) / 2;
      return row.map((aspect) => {
        const at = { left: (x / width) * 100, top: top + i * (each + gap), width: ((aspect * each) / width) * 100, height: each };
        x += aspect * each + gap;
        return at;
      });
    });
  }

  function fillHomePicture(box, name) {
    const artboards = state.home.pictures.get(name);
    for (const old of box.querySelectorAll("img, .home-blank")) old.remove();
    if (!artboards) return;
    if (artboards.length === 0) {
      box.appendChild(make("div", "home-blank", "No artboards yet"));
      return;
    }
    const aspects = artboards.map((card) => {
      const [w, h] = card.viewport || [1920, 1080];
      return w / Math.min(h, w * 1.6);
    });
    arrangePictures(aspects).forEach((at, i) => {
      const img = make("img");
      img.alt = "";
      img.loading = "lazy";
      img.draggable = false;
      img.src = artboardRenderUrl(artboards[i], 0.5, name);
      for (const key of ["left", "top", "width", "height"]) img.style[key] = `${at[key].toFixed(2)}%`;
      box.appendChild(img);
    });
  }

  function shownBoards() {
    const wanted = dom.homeFilter.value.trim().toLowerCase();
    return sortedBoards().filter((board) => board.name.toLowerCase().includes(wanted));
  }

  function boardRowActions(board) {
    const rows = [
      ["Open", () => openBoard(board.name), { key: "↵" }],
      ["Open in a new tab", () => window.open(boardLink(board.name), "_blank", "noopener")],
      ["Copy link", () => copyText(boardLink(board.name), "Copied the link to this board")],
    ];
    if (board.isDefault) return rows; // the server always has this one
    return rows.concat([null, ["Delete board", () => deleteBoard(board.name), { danger: true }]]);
  }

  async function deleteBoard(name) {
    try {
      if (name === state.project) {
        const main = state.projects.find((p) => p.isDefault);
        flushCardNudge();
        closeTyping();
        await state.boardQueue; // a late change would make the folder again
        await switchProject(main ? main.name : state.auth.defaultProject || "default", { fit: true });
        dom.homeBackName.textContent = `Back to ${state.project}`;
      }
      await apiPost("projects.delete", { name }, "");
      showToast(`Deleted ${name}. You can restore it below the boards.`);
    } catch (err) {
      showToast(err.message || "The board could not be deleted", { color: "var(--danger)" });
    }
    await showBoardsAgain();
  }

  async function restoreBoard(gone) {
    try {
      await apiPost("projects.restore", { id: gone.id }, "");
      showToast(`${gone.name} is back`);
    } catch (err) {
      showToast(err.message || "The board could not be restored", { color: "var(--danger)" });
    }
    await showBoardsAgain();
  }

  async function showBoardsAgain() {
    await loadProjects();
    if (!homeIsOpen()) return;
    renderHome();
    dom.homeFilter.focus();
    await Promise.all(state.projects.filter((board) => !state.home.pictures.has(board.name)).map(loadHomePicture));
  }

  function renderDeletedBoards() {
    if (state.deletedBoards.length === 0 || dom.homeFilter.value.trim()) return;
    const box = make("div", "home-deleted");
    box.appendChild(make("div", "popover-label", "DELETED BOARDS"));
    for (const gone of state.deletedBoards) {
      const row = make("div", "home-deleted-row");
      const restore = make("button", "menu-btn", "Restore");
      restore.setAttribute("aria-label", `Restore ${gone.name}`);
      restore.addEventListener("click", () => restoreBoard(gone));
      row.append(
        make("span", "home-deleted-name", gone.name),
        make("span", "popover-note", new Date(gone.deletedAtMs).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })),
        restore
      );
      box.appendChild(row);
    }
    dom.homeCards.appendChild(box);
  }

  function renderHome() {
    const boards = shownBoards();
    state.home.selected = clamp(state.home.selected, 0, Math.max(boards.length - 1, 0));
    dom.homeCards.textContent = "";
    boards.forEach((board, i) => {
      const card = linkToBoard(make("a", "home-card"), board.name);
      card.dataset.name = board.name;
      card.classList.toggle("is-selected", i === state.home.selected);
      const picture = make("div", "home-picture");
      if (board.name === state.project) picture.appendChild(make("span", "home-open", "Open now"));
      const text = make("div", "home-card-text");
      text.append(
        make("div", "home-card-name", board.name),
        make("div", "home-card-detail", artboardWords(board.artboardCount || 0) + openedWords(board.name))
      );
      const more = make("button", "home-more", "⋯");
      more.title = "More";
      more.setAttribute("aria-label", `Actions for ${board.name}`);
      const openMore = (e, at) => {
        e.preventDefault();
        e.stopPropagation();
        showContextMenu(boardRowActions(board), at);
      };
      more.addEventListener("click", (e) => {
        const r = more.getBoundingClientRect();
        openMore(e, { clientX: r.left, clientY: r.bottom + 4 });
      });
      card.addEventListener("contextmenu", (e) => openMore(e, e));
      card.append(picture, text, more);
      dom.homeCards.appendChild(card);
      fillHomePicture(picture, board.name);
    });
    if (boards.length === 0) {
      dom.homeCards.appendChild(make("div", "home-none", `No board is called “${dom.homeFilter.value.trim()}”. Esc shows every board again.`));
    }
    renderDeletedBoards();
  }

  function onHomeKey(e) {
    const cards = Array.from(dom.homeCards.querySelectorAll(".home-card"));
    const columns = Math.max(cards.filter((c) => c.offsetTop === (cards[0] && cards[0].offsetTop)).length, 1);
    const steps = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns };
    if (e.key === "Escape") {
      if (dom.homeFilter.value) {
        dom.homeFilter.value = "";
        renderHome();
      } else {
        closeHome();
      }
    } else if (steps[e.key]) {
      const next = state.home.selected + steps[e.key];
      if (next >= 0 && next < cards.length) state.home.selected = next;
      cards.forEach((card, i) => card.classList.toggle("is-selected", i === state.home.selected));
      if (cards[state.home.selected]) cards[state.home.selected].scrollIntoView({ block: "nearest" });
    } else if (e.key === "Enter" && cards[state.home.selected] && e.target === dom.homeFilter) {
      const name = cards[state.home.selected].dataset.name;
      if (e.metaKey || e.ctrlKey) window.open(boardLink(name), "_blank", "noopener");
      else openBoard(name);
    } else if ((e.metaKey || e.ctrlKey) && e.shiftKey && matchesShortcutKey(e, "l", "KeyL")) {
      toggleTheme();
    } else {
      return;
    }
    e.preventDefault();
  }

  // =========================================================================
  // Pointer, wheel and keyboard
  // =========================================================================

  function pinchMetrics() {
    const pts = Array.from(state.activePointers.values());
    if (pts.length < 2) return null;
    const [a, b] = pts;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    return {
      dist: Math.hypot(dx, dy) || 1,
      midX: (a.x + b.x) * 0.5,
      midY: (a.y + b.y) * 0.5,
    };
  }

  function onViewportPointerDown(e) {
    // The right button, which on a Mac is also Control and a click: see onContextMenu.
    if (e.button === 2 || (IS_MAC && e.ctrlKey && e.pointerType === "mouse")) return;
    cancelCameraAnim();
    closeMenu();

    if (DRAW_TOOLS.has(state.tool) && !state.spaceDown) {
      // A palm resting on the screen neither ends a stylus stroke nor starts one of its own.
      if (e.pointerType === "touch" && state.gesture && state.gesture.pointerType === "pen") return;
      if (e.pointerType === "pen") {
        state.activePointers.clear();
        cancelDraft();
      }
    }

    state.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY, pointerType: e.pointerType });
    try {
      dom.viewport.setPointerCapture(e.pointerId);
    } catch (_) {
      // ignore if capture unavailable
    }

    // Two fingers: zoom and pan
    if (state.activePointers.size === 2) {
      const m = pinchMetrics();
      endDraftForPinch();
      cancelGesture();
      state.gesture = { type: "pinch", lastDist: m.dist, lastMidX: m.midX, lastMidY: m.midY };
      return;
    }
    if (state.activePointers.size > 2) return;

    const wasWriting = Boolean(state.mark);
    closeTyping();
    flushCardNudge();
    // Focus viewport and clear stale HUD focus so keyboard shortcuts work cleanly
    focusViewport();
    startGesture(e, wasWriting);
    watchLongPress(e);
    updateViewportCursor();
  }

  function startGesture(e, wasWriting) {
    const isTouch = e.pointerType === "touch";
    const press = (type, more) => {
      state.gesture = Object.assign(
        {
          type,
          startX: e.clientX,
          startY: e.clientY,
          camStartX: state.camera.x,
          camStartY: state.camera.y,
          isTouch,
          moved: false,
        },
        more
      );
    };

    // Middle-mouse drag, Space+drag, or Hand tool -> Pan
    if (e.button === 1 || state.spaceDown || state.tool === "hand") {
      press("pan");
      return;
    }

    if (state.edit.cardId) {
      if (elementGripAt(e) || boxContains(getCard(state.edit.cardId), screenToWorld(e.clientX, e.clientY))) {
        pressArtboard(e);
        return;
      }
      if (isTouch) {
        press("editTap", { outside: true });
        return;
      }
      exitArtboardEdit();
    }

    const world = screenToWorld(e.clientX, e.clientY);
    if (state.tool === "annotate") {
      const host = artboardAt(world);
      // The mouse events that follow a tap would take the focus from the note it opens.
      e.preventDefault();
      press("mark", { hostId: host && host.id, from: world, to: world, wasWriting });
      if (host) inspectOf(host).catch(() => {});
      return;
    }
    if (PLACE_TOOLS.has(state.tool)) {
      press("place", { tool: state.tool, at: world });
      return;
    }
    if (DRAW_TOOLS.has(state.tool)) {
      beginDraft(e);
      return;
    }
    if (state.tool === "area") {
      press("area", { from: world, to: world });
      return;
    }

    const card = cardAt(e);
    if (state.tool === "connect") {
      if (card && isConnectable(card)) press("connect", { cardId: card.id, to: world });
      else if (isTouch) press("panOrClear");
      return;
    }

    // Select tool
    if (isOnPort(e)) {
      press("connect", { cardId: loneCard().id, to: world });
      return;
    }
    const edge = gripAt(e);
    if (edge) {
      const { id, x, y, w, h } = loneCard();
      const orig = { x, y, w, h };
      press("cardResize", { cardId: id, edge, orig, rects: new Map([[id, orig]]) });
      return;
    }
    const additive = e.shiftKey || e.metaKey || e.ctrlKey;
    if (!card) {
      if (isTouch) press("panOrClear");
      else press("marquee", { from: world, to: world, base: additive ? new Set(state.selectedIds) : new Set() });
      return;
    }
    const wasSelected = state.selectedIds.has(card.id);
    // A finger drags only a card that is already selected; otherwise it moves the board, and a
    // tap selects.
    if (isTouch && !wasSelected) {
      press("panOrSelect", { cardId: card.id });
      return;
    }
    if (!wasSelected) {
      if (additive) toggleSelect(card.id);
      else selectOnly(card.id, true);
    }
    beginCardDrag(e, card.id, wasSelected);
  }

  function onViewportPointerMove(e) {
    const tracked = state.activePointers.get(e.pointerId);
    if (tracked) {
      tracked.x = e.clientX;
      tracked.y = e.clientY;
    }
    const g = state.gesture;
    if (!g) {
      if (e.pointerType !== "touch") hoverAt(e);
      return;
    }
    if (g.type === "pinch") {
      if (state.activePointers.size >= 2) movePinch(g);
      return;
    }
    if (isDraft(g)) {
      if (g.pointerId === e.pointerId) moveDraft(g, e);
      return;
    }
    if (!tracked) return;

    const dx = e.clientX - g.startX;
    const dy = e.clientY - g.startY;
    if (!g.moved && Math.hypot(dx, dy) <= (g.isTouch ? 6 : 4)) return;
    if (!g.moved) {
      g.moved = true;
      updateViewportCursor();
    }

    if (g.type === "cardDrag") {
      moveCardDrag(g, e);
    } else if (g.type === "cardResize") {
      g.rects.set(g.cardId, resizedCard(g, e));
      showLiveCards(g);
    } else if (g.type === "marquee") {
      moveMarquee(g, e);
    } else if (g.type === "area" || (g.type === "mark" && g.hostId)) {
      g.to = screenToWorld(e.clientX, e.clientY);
      renderOverlay();
    } else if (g.type === "connect") {
      moveConnect(g, e);
    } else if (g.type === "elDrag" || g.type === "elResize") {
      moveElement(g, e);
    } else if (g.type !== "place" || g.isTouch) {
      state.camera.x = g.camStartX + dx;
      state.camera.y = g.camStartY + dy;
      g.trail = (g.trail || []).concat({ t: e.timeStamp, x: e.clientX, y: e.clientY }).slice(-8);
      applyCamera();
    }
  }

  function movePinch(g) {
    const m = pinchMetrics();
    const rect = dom.viewport.getBoundingClientRect();
    const oldZ = state.camera.z;
    const z = clamp((oldZ * m.dist) / g.lastDist, MIN_ZOOM, MAX_ZOOM);
    const worldX = (g.lastMidX - rect.left - state.camera.x) / oldZ;
    const worldY = (g.lastMidY - rect.top - state.camera.y) / oldZ;
    state.camera = { x: m.midX - rect.left - worldX * z, y: m.midY - rect.top - worldY * z, z };
    Object.assign(g, { lastDist: m.dist, lastMidX: m.midX, lastMidY: m.midY });
    applyCamera();
  }

  // What the pointer is over, while no button is down.
  function hoverAt(e) {
    if (state.edit.cardId) {
      const edge = elementGripAt(e);
      const hit = edge ? null : hitTestActiveArtboard(e.clientX, e.clientY);
      state.hoverCursor = edge ? edgeCursor(edge) : null;
      if ((hit && hit.selector) !== (state.edit.hoverEl && state.edit.hoverEl.selector)) {
        state.edit.hoverEl = hit;
        renderOverlay();
      }
    } else if (state.tool === "select" || state.tool === "connect") {
      const edge = state.tool === "select" ? gripAt(e) : null;
      const isPort = state.tool === "select" && isOnPort(e);
      const card = edge || isPort ? null : cardAt(e);
      state.hoverCursor = edge ? edgeCursor(edge) : isPort ? "crosshair" : null;
      setHoveredCard(card ? card.id : null);
    } else if (state.tool === "annotate") {
      aimAt(e);
    }
    updateViewportCursor();
  }

  function setHoveredCard(id) {
    if (state.hoverCardId === id) return;
    state.hoverCardId = id;
    renderEdges();
    renderOverlay();
  }

  // The second press on the same thing within a moment.
  function isSecondTap(key, e) {
    const now = performance.now();
    const prev = state.lastTap;
    const again = prev.key === key && now - prev.time < 340 && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < 28;
    state.lastTap = again ? { time: 0, x: 0, y: 0, key: null } : { time: now, x: e.clientX, y: e.clientY, key };
    return again;
  }

  function openCard(card, at) {
    if (!card || isNewCard(card.id)) return;
    if (card.kind === "artboard") enterArtboardEdit(card.id);
    else if (TYPED_KINDS.has(card.kind)) openCardText(card, { at });
  }

  function onViewportPointerUp(e) {
    state.activePointers.delete(e.pointerId);
    try {
      dom.viewport.releasePointerCapture(e.pointerId);
    } catch (_) {
      // ignore
    }

    const g = state.gesture;
    if (!g) return;

    if (isDraft(g)) {
      if (g.pointerId !== e.pointerId) return;
      if (e.type === "pointercancel") cancelDraft();
      else endDraft(g, e);
      return;
    }
    if (g.type === "pinch") {
      if (state.activePointers.size < 2) state.gesture = null;
      return;
    }
    if (e.type === "pointercancel") {
      cancelGesture();
      return;
    }

    state.gesture = null;
    state.hoverCursor = null;
    finishGesture(g, e);
    updateViewportCursor();
    renderOverlay();
  }

  function finishGesture(g, e) {
    switch (g.type) {
      case "cardDrag":
      case "cardResize":
        cancelAnimationFrame(g.raf || 0);
        if (g.moved) commitRects(g);
        else if (g.type === "cardDrag") clickCard(g, e);
        break;
      case "panOrSelect":
        if (!g.moved) {
          selectOnly(g.cardId, true);
          clickCard(g, e);
        }
        break;
      case "panOrClear":
        if (!g.moved && state.selectedIds.size > 0) selectOnly(null, true);
        break;
      case "marquee":
        if (g.moved) syncSelectionToServer();
        else if (g.base.size === 0 && state.selectedIds.size > 0) selectOnly(null, true);
        renderToolOptions();
        break;
      case "area":
        placeArea(g);
        break;
      case "mark":
        if (!g.trail) finishMark(g);
        break;
      case "connect":
        clearTarget(g);
        if (g.targetId) connectCards(g.cardId, g.targetId);
        break;
      case "place":
        if (!g.moved || !g.isTouch) placeCardFor(g.tool, g.at);
        break;
      case "editTap":
        if (g.moved) break;
        if (g.hit) clickElement(g.hit, e);
        else if (g.outside) exitArtboardEdit();
        break;
      case "elDrag":
      case "elResize":
        if (g.moved) dropElement(g);
        else if (g.hit) clickElement(g.hit, e);
        break;
    }
    if (g.trail) flingCamera(g, e);
  }

  function clickCard(g, e) {
    if (g.additive) {
      if (g.wasSelected) toggleSelect(g.cardId);
      return;
    }
    if (state.selectedIds.size > 1) selectOnly(g.cardId, true);
    if (isSecondTap(g.cardId, e)) openCard(getCard(g.cardId), { x: e.clientX, y: e.clientY });
  }

  function clickElement(el, e) {
    if (!isSameElement(el, state.edit.selectedEl)) selectElement(el);
    if (isSecondTap(`${state.edit.cardId} ${el.selector}`, e)) openElementText({ x: e.clientX, y: e.clientY });
  }

  function placeArea(g) {
    const box = boxOf(g.from, g.to);
    if (box.w < MIN_CARD_SIZE.area[0] || box.h < MIN_CARD_SIZE.area[1]) return;
    for (const key of ["x", "y", "w", "h"]) box[key] = Math.round(box[key]);
    const count = state.cards.filter((card) => card.kind === "area").length;
    setTool("select");
    addCard(Object.assign({ kind: "area", title: `Area ${count + 1}`, exact: true }, box), { select: true });
  }

  function placeCardFor(tool, at) {
    setTool("select");
    if (tool === "text") {
      placeTypedCard(textInput("", at.x, at.y));
      return;
    }
    const w = tool === "note" ? 240 : 220;
    placeTypedCard({
      kind: tool,
      x: Math.round(at.x - w / 2),
      y: Math.round(at.y - 20),
      w,
      h: 160,
      exact: true,
    });
  }

  // Drops what the pointer is in the middle of; everything goes back to where it was.
  function cancelGesture() {
    if (cancelDraft()) return true;
    const g = state.gesture;
    if (!g || g.type === "pinch") return false;
    state.gesture = null;
    cancelAnimationFrame(g.raf || 0);
    if (g.type === "marquee") state.selectedIds = new Set(g.base);
    if (g.type === "connect") clearTarget(g);
    if (g.type === "cardResize") {
      const node = state.cardDom.get(g.cardId);
      if (node) delete node.dataset.sig;
    }
    dropGhost();
    renderBoard();
    updateViewportCursor();
    return g.type !== "pan" && g.type !== "panOrClear";
  }

  // The board goes on for a moment when it is let go in motion.
  function flingCamera(g, e) {
    const last = g.trail[g.trail.length - 1];
    const first = g.trail.find((p) => last.t - p.t <= 80);
    if (e.timeStamp - last.t > 80 || last.t - first.t < 8) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const perStep = 1000 / 120;
    const speed = (d) => clamp((d / (last.t - first.t)) * perStep, -90, 90);
    let [vx, vy] = [speed(last.x - first.x), speed(last.y - first.y)];
    let before = performance.now();
    const step = (now) => {
      const kept = Math.pow(0.92, Math.max(now - before, 0) / perStep);
      before = now;
      state.camera.x += (vx * (1 - kept)) / 0.08;
      state.camera.y += (vy * (1 - kept)) / 0.08;
      vx *= kept;
      vy *= kept;
      applyCamera();
      state.cameraAnim = Math.hypot(vx, vy) > 0.15 ? requestAnimationFrame(step) : null;
    };
    state.cameraAnim = requestAnimationFrame(step);
  }

  function onViewportWheel(e) {
    e.preventDefault();
    if (state.menu === "context") closeMenu();
    cancelCameraAnim();

    // Ctrl+wheel (and macOS trackpad pinch which emits ctrlKey: true) -> Zoom around cursor
    if (e.ctrlKey || e.metaKey) {
      const intensity = e.deltaMode === 1 ? 0.06 : 0.008;
      const factor = Math.exp(-e.deltaY * intensity);
      zoomAroundScreenPoint(factor, e.clientX, e.clientY);
      return;
    }

    // Standard wheel / trackpad two-finger scroll -> Pan
    const scale = e.deltaMode === 1 ? 24 : 1;
    const sideways = e.shiftKey && !e.deltaX;
    state.camera.x -= (sideways ? e.deltaY : e.deltaX) * scale;
    state.camera.y -= (sideways ? 0 : e.deltaY) * scale;
    applyCamera();
  }

  function onKeyDown(e) {
    if (e.isComposing || !dom.authScreen.classList.contains("is-hidden")) return;

    if (state.modal) {
      if (e.key === "Escape") {
        e.preventDefault();
        closeModal();
      }
      return;
    }
    if (homeIsOpen()) {
      if (e.key === "Escape" && closeMenu()) {
        dom.homeFilter.focus();
        return;
      }
      onHomeKey(e);
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      stepBack();
      return;
    }
    if (isEditableTarget(e.target) || isEditableTarget(document.activeElement)) return;

    const run = shortcutFor(e);
    if (!run) return;
    e.preventDefault();
    run();
  }

  // Esc: one thing at a time.
  function stepBack() {
    if (closeMenu() || cancelGesture() || closeMark()) return;
    if (state.edit.cardId) {
      if (state.edit.selectedEl) selectElement(null);
      else exitArtboardEdit();
    } else if (state.selectedIds.size > 0) {
      selectOnly(null, true);
    } else if (state.tool !== "select") {
      setTool("select");
    }
  }

  function shortcutFor(e) {
    const mod = e.metaKey || e.ctrlKey;
    const { shiftKey: shift } = e;
    const isKey = (letter) => matchesShortcutKey(e, letter, `Key${letter.toUpperCase()}`);
    const editing = Boolean(state.edit.cardId);
    const el = state.edit.selectedEl;
    // A key held down repeats these, and nothing else.
    const arrow = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (arrow && !mod && !e.altKey) {
      if (editing ? !el : state.selectedIds.size === 0) return null;
      const [dx, dy] = arrow.map((v) => v * (shift ? 10 : 1));
      return () => (editing ? nudgeElement(dx, dy) : nudgeCards(dx, dy));
    }
    if (e.altKey) return null;
    // Shift+0 before the signs: on some keyboards it is where "=" is.
    if (e.code === "Digit0" || e.code === "Numpad0") {
      return mod || (shift && e.code === "Digit0") ? resetZoomTo100 : null;
    }
    if (e.key === "+" || e.key === "=") return () => zoomBy(ZOOM_STEP);
    if (e.key === "-" || e.key === "_") return () => zoomBy(1 / ZOOM_STEP);
    if (mod && isKey("z")) return shift ? redo : undo;
    if (e.repeat) return e.key === " " || e.key === "Tab" ? null : () => {};

    if (mod && shift) {
      if (isKey("l")) return toggleTheme;
      if (editing && el && isKey("h")) return hideElement;
      if (editing && el && isKey("c")) return copyElementRef;
      return null;
    }
    if (mod) {
      if (e.ctrlKey && isKey("y")) return redo;
      if (isKey("a")) return selectAll;
      if (isKey("e")) return () => openMenu("pdf");
      if (isKey("o")) return openHome;
      if (editing && el && isKey("b")) return () => toggleStyle("font-weight");
      if (editing && el && isKey("i")) return () => toggleStyle("font-style");
      return null;
    }

    if (shift && e.code === "Digit1") return () => fitAll(true);
    if (shift && e.code === "Digit2") return fitSelection;
    if (e.code === "Space") {
      return () => {
        state.spaceDown = true;
        updateViewportCursor();
      };
    }
    if (e.key === "Enter") {
      if (editing) return el ? () => openElementText() : null;
      const card = state.selectedIds.size === 1 ? getCard(Array.from(state.selectedIds)[0]) : null;
      return card ? () => openCard(card) : null;
    }
    if (e.key === "Delete" || e.key === "Backspace") return editing ? deleteElement : deleteSelectedCards;
    if (editing && el && isKey("m")) return pinNote;
    for (const [letter, tool] of TOOL_KEYS) {
      if (isKey(letter)) return () => setTool(tool);
    }
    return null;
  }

  function selectAll() {
    if (state.edit.cardId) return;
    state.selectedIds = new Set(shownCards().filter((card) => !isNewCard(card.id)).map((card) => card.id));
    updateCardsSelectionAndModeClasses();
    renderEdges();
    syncSelectionToServer();
  }

  function onKeyUp(e) {
    if (e.code === "Space" && state.spaceDown) {
      state.spaceDown = false;
      updateViewportCursor();
    }
  }

  // =========================================================================
  // Event Wiring & Bootstrap
  // =========================================================================

  function bindEvents() {
    // Auth
    dom.authForm.addEventListener("submit", onAuthSubmit);

    // Top-left HUD
    dom.btnBoards.addEventListener("click", () => openMenu("boards"));
    dom.modePill.addEventListener("click", () => {
      if (state.edit.cardId) exitArtboardEdit();
      focusViewport();
    });

    // Top-right HUD
    dom.btnNewSlide.addEventListener("click", () => openModal("slide"));
    dom.btnPdf.addEventListener("click", () => openMenu("pdf"));
    dom.btnNotes.addEventListener("click", () => openMenu("notes"));
    dom.btnNotesCopy.addEventListener("click", copyMarks);
    dom.btnNotesClear.addEventListener("click", clearDoneMarks);
    dom.markText.addEventListener("keydown", onMarkKey);
    dom.markText.addEventListener("input", placeMarkBubble);
    dom.btnMarkSave.addEventListener("click", () => closeMark());
    dom.btnMarkDelete.addEventListener("click", deleteOpenMark);
    if (window.visualViewport) {
      const onKeyboard = () => {
        const { height, offsetTop } = window.visualViewport;
        const covered = Math.max(0, window.innerHeight - height - offsetTop);
        document.documentElement.style.setProperty("--keyboard", `${Math.round(covered)}px`);
      };
      window.visualViewport.addEventListener("resize", onKeyboard);
      window.visualViewport.addEventListener("scroll", onKeyboard);
    }
    for (const btn of dom.pdfMenu.querySelectorAll("[data-pdf]")) {
      btn.addEventListener("click", () => exportPdf(btn.dataset.pdf));
    }
    for (const btn of dom.pdfScope.children) {
      btn.addEventListener("click", () => {
        state.pdfSelectedOnly = btn.dataset.scope === "selected";
        renderPdfMenu();
      });
    }
    dom.btnTheme.addEventListener("click", () => {
      toggleTheme();
      focusViewport();
    });
    document.addEventListener("pointerdown", (e) => {
      if (state.menu && !e.target.closest(".popover, #btn-boards, #btn-notes, #btn-pdf")) closeMenu();
    });

    // Bottom-left Toast
    dom.toast.addEventListener("click", () => {
      if (state.toastCardId && getCard(state.toastCardId)) {
        focusCard(state.toastCardId);
      }
      hideToast();
      focusViewport();
    });

    // Bottom-center Toolbar
    for (const btn of dom.toolButtons) {
      btn.addEventListener("click", () => {
        setTool(btn.dataset.tool);
        focusViewport();
      });
    }

    for (const btn of dom.inkButtons) {
      btn.addEventListener("click", () => {
        pickInk(btn.dataset.ink);
        focusViewport();
      });
    }
    for (const btn of dom.figureButtons) {
      btn.addEventListener("click", () => {
        state.figure = btn.dataset.figure;
        renderToolOptions();
        focusViewport();
      });
    }

    // Bottom-right Zoom Pill
    dom.btnZoomOut.addEventListener("click", () => {
      zoomBy(1 / ZOOM_STEP);
      focusViewport();
    });
    dom.btnZoomIn.addEventListener("click", () => {
      zoomBy(ZOOM_STEP);
      focusViewport();
    });
    dom.btnZoomReset.addEventListener("click", () => {
      resetZoomTo100();
      focusViewport();
    });
    dom.btnZoomFit.addEventListener("click", () => {
      fitAll(true);
      focusViewport();
    });
    for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel"]) {
      dom.minimap.addEventListener(type, onMapPointer);
    }

    // Inspector
    dom.btnInspClose.addEventListener("click", () => exitArtboardEdit());
    // A press on a button of the inspector must not end the typing before its click counts.
    const inspectorButtons = [
      [dom.btnInspDuplicate, duplicateActiveArtboard],
      [dom.btnInspEditText, openElementText],
      [dom.btnInspFontDec, () => stepFont(false)],
      [dom.btnInspFontInc, () => stepFont(true)],
      [dom.btnInspHide, hideElement],
      [dom.btnInspCopy, copyElementRef],
      [dom.btnInspPin, pinNote],
    ];
    for (const [btn, run] of inspectorButtons) btn.addEventListener("click", run);

    dom.inspSelector.addEventListener("click", () => {
      const text = dom.inspSelector.textContent;
      if (text) copyText(text, "Copied selector");
    });

    dom.btnDiagOverflows.addEventListener("click", () => {
      state.edit.overflowOpen = !state.edit.overflowOpen;
      renderInspector();
    });
    dom.btnDiagNet.addEventListener("click", () => {
      state.edit.netFailOpen = !state.edit.netFailOpen;
      renderInspector();
    });

    // Modals
    // The tap that opened a dialog also ends in a click, on the backdrop that is there by then:
    // only a press that began on the backdrop closes it.
    let pressedBackdrop = false;
    dom.modalBackdrop.addEventListener("pointerdown", (e) => {
      pressedBackdrop = e.target === dom.modalBackdrop;
    });
    dom.modalBackdrop.addEventListener("click", (e) => {
      if (pressedBackdrop && e.target === dom.modalBackdrop) closeModal();
      pressedBackdrop = false;
    });
    for (const btn of document.querySelectorAll(".modal-close")) {
      btn.addEventListener("click", closeModal);
    }
    dom.formProject.addEventListener("submit", onProjectFormSubmit);
    dom.formSlide.addEventListener("submit", onSlideFormSubmit);

    // All boards
    dom.homeBack.addEventListener("click", closeHome);
    dom.homeNew.addEventListener("click", () => openModal("project"));
    dom.homeTheme.addEventListener("click", toggleTheme);
    dom.homeConnect.addEventListener("click", () =>
      copyText(connectMessage(), "Copied. Paste it into your agent's chat.")
    );
    dom.homeFilter.addEventListener("input", () => {
      state.home.selected = 0;
      renderHome();
    });

    // Canvas Viewport Input
    dom.viewport.addEventListener("pointerdown", onViewportPointerDown);
    dom.viewport.addEventListener("pointermove", onViewportPointerMove);
    dom.viewport.addEventListener("pointerup", onViewportPointerUp);
    dom.viewport.addEventListener("pointercancel", onViewportPointerUp);
    dom.viewport.addEventListener("pointerleave", () => state.gesture || setHoveredCard(null));
    dom.viewport.addEventListener("contextmenu", onContextMenu);
    dom.contextMenu.addEventListener("contextmenu", (e) => e.preventDefault());
    dom.contextMenu.addEventListener("keydown", onContextKey);
    dom.viewport.addEventListener("wheel", onViewportWheel, { passive: false });

    // Keyboard & Window
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", () => {
      state.spaceDown = false;
      state.activePointers.clear();
      updateViewportCursor();
    });
    window.addEventListener("resize", layoutHud);

    // Save health
    dom.saveBannerRetry.addEventListener("click", () => {
      if (state.loadError) {
        loadBoard({ fit: !state.hasFittedProject });
      } else {
        retryUnsaved();
      }
    });
    dom.saveBannerCopy.addEventListener("click", copyUnsavedLayout);
    dom.saveBannerDiscard.addEventListener("click", dismissSaveHealth);
    window.addEventListener("pagehide", () => {
      closeTyping();
      flushCardNudge();
      flushNudge();
      // A stroke drawn a moment ago may not have reached the server: the next visit looks.
      const sent = Array.from(state.adding.values()).filter((entry) => !entry.card);
      if (sent.length > 0) persistUnsaved(sent.map(({ id, add, at }) => ({ id, add, at })));
    });
    window.addEventListener("beforeunload", (e) => {
      if (state.unsaved.size === 0) return;
      // They are kept in localStorage too, but leaving should still be a choice.
      e.preventDefault();
      e.returnValue = "";
    });
  }

  function init() {
    try {
      const savedTheme = localStorage.getItem(STORAGE_THEME);
      if (savedTheme === "light" || savedTheme === "dark") {
        state.theme = savedTheme;
      }
      const savedName = localStorage.getItem(STORAGE_AGENT);
      if (savedName) {
        state.agentName = sanitizeAgentName(savedName);
      }
    } catch (_) {
      // ignore storage errors
    }

    applyTheme(state.theme);
    layoutHud();
    bindEvents();
    checkAuthAndBoot();
  }

  init();
})();
