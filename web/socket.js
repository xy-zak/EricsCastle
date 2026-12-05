// The app's one WebSocket (/ws), for what the server says when it likes: the engine's status and install progress
// ("hello", "engine"), live analysis ("live.info", "live.stopped"), the analysis queue ("analysis", "queue"), a
// search's progress ("search"), syncs ("sync") and the Lichess sign-in ("account"). Messages are JSON with their
// type in "t".
//
//   const off = socket.on("live.info", (msg) => …);    // also "hello", "engine", "live.stopped", "open", "close"
//   socket.send({ t: "live.start", fen, multipv: 3 });  // false if not connected: re-send on "open"
//   socket.connected                                    // bool
//
// It connects on the first on() or send(), and reconnects by itself: after 0.5 s, doubling to 5 s, and at once when
// the window comes back into view or the computer comes back online. It never throws, and logs nothing on a normal
// disconnect. The app works without it: every HTTP route still does. Handlers are removed with the function on()
// returns (a view does that in its cleanup).

const handlers = new Map();  // type → Set of functions
let ws = null, open = false, wanted = false, timer = 0, delay = 500;

function emit(type, msg) {
  for (const fn of [...(handlers.get(type) || [])]) {
    try { fn(msg); } catch (err) { queueMicrotask(() => { throw err; }); }  // one broken handler doesn't stop the rest
  }
}

function connect() {
  wanted = true;
  if (ws) return;
  clearTimeout(timer);
  timer = 0;
  let s;
  try {
    s = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws");
  } catch {
    retry();
    return;
  }
  ws = s;
  s.onopen = () => { open = true; delay = 500; emit("open", { t: "open" }); };
  s.onmessage = (e) => {
    let msg;
    try { msg = JSON.parse(e.data); } catch { return; }
    if (msg && typeof msg.t === "string") emit(msg.t, msg);
  };
  s.onerror = () => {};  // onclose follows
  s.onclose = () => {
    const was = open;
    ws = null;
    open = false;
    if (was) emit("close", { t: "close" });
    retry();
  };
}

function retry() {
  if (timer) return;
  timer = setTimeout(() => { timer = 0; connect(); }, delay);
  delay = Math.min(delay * 2, 5000);
}

// back in view, or back online: try now rather than at the end of the wait
function now() {
  if (!wanted || ws) return;
  delay = 500;
  clearTimeout(timer);
  timer = 0;
  connect();
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") now(); });
addEventListener("online", now);

export const socket = {
  on(type, fn) {
    if (!handlers.has(type)) handlers.set(type, new Set());
    handlers.get(type).add(fn);
    connect();
    return () => handlers.get(type)?.delete(fn);
  },
  send(msg) {
    connect();
    if (!open) return false;
    try { ws.send(JSON.stringify(msg)); return true; } catch { return false; }
  },
  get connected() { return open; },
};
