// SOVE7GN Outreach Bot (LinkedIn + X): runs in your Chrome while it's open. Four jobs, two loops (one per site, one tab each):
// 1. Read chats on LinkedIn and X: who accepted, who replied. Replies go to the CRM's Needs you with an answer ready to copy.
// 2. X DMs and their follow-ups, one at a time.
// 3. LinkedIn connection requests and follow-ups, one at a time.
// 4. Replies to ICP founders' posts on X, 30 a day, and reading X for fresh posts to reply to.
// LinkedIn loop, every 2 minutes: the chat check every 20 minutes, otherwise the next request/message; the slow extras
// (who engaged with our posts, the daily catch-up) only when nothing is waiting.
// X loop, every minute, one job a turn: read chats (every 10 min), post a reply (every 5), read posts (every 10), else DMs.
import { liOp } from "./linkedin.js";
import { xOp } from "./x.js";

const FN = "https://rmadxyyvdiqdujuwecdt.supabase.co/functions/v1/li-bot";
const VERSION = chrome.runtime.getManifest().version;
const store = chrome.storage.local;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rand = (lo, hi) => lo + Math.random() * (hi - lo);
let busy = false, busyAt = 0, xbusy = false, xbusyAt = 0;
// (16 Nov) Chrome freezes background tabs to save power; a script sent into a frozen tab waits forever and the bot stalled.
// Every call into a bot tab now has a time limit, a frozen or sleeping tab is woken (reloaded), and a lock older than
// 10 minutes is treated as stuck.
const within = (p, ms, msg) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(msg)), ms))]);
const lockFree = () => !busy || Date.now() - busyAt > 10 * 60e3;
// (16 Nov) Background tabs only run their timers about once a minute, so a "wait and check again" loop inside the page could take
// many minutes. Pages now get quick looks (pageRun) and every wait happens here in the extension.
async function pageRun(id, func, args = [], all = false) {
  const run = () => within(chrome.scripting.executeScript({ target: { tabId: id, allFrames: all }, world: "MAIN", func, args }), 30e3, "The X tab didn't answer");
  let r; try { r = await run(); } catch (e) { if (!/frame|removed|showing error page/i.test(String(e.message || e))) throw e; await sleep(1500); r = await run(); }
  return all ? (r || []).map((x) => x && x.result) : (r && r[0] && r[0].result);
}
const X_GRAB = (kind) => {
  const items = []; const users = kind === "my_followers" || kind === "follow_src";
  if (users) {
    // (19 Nov) only the list in the main column: the sidebar's "Who to follow" cells are not followers
    for (const c of document.querySelectorAll('[data-testid="primaryColumn"] [data-testid="UserCell"]')) {
      const link = [...c.querySelectorAll('a[href^="/"]')].map((a) => a.getAttribute("href")).find((h) => /^\/\w{1,15}$/.test(h || "")); if (!link) continue;
      const handle = link.slice(1); const texts = [...c.querySelectorAll('div[dir="auto"], span')].map((e) => e.innerText.trim()).filter(Boolean);
      const name = (texts[0] || handle).split("\n")[0];
      const bio = [...c.querySelectorAll('div[dir="auto"]')].map((e) => e.innerText.trim()).filter((t) => t && t !== name && !t.startsWith("@") && t.length > 12).pop() || "";
      items.push({ handle, name, bio });
    }
  } else {
    for (const a of document.querySelectorAll('article[data-testid="tweet"]')) {
      const t = a.querySelector("time"); const link = t && t.closest("a"); if (!link) continue;
      const url = new URL(link.getAttribute("href"), location.origin).href.split("?")[0]; const m = url.match(/x\.com\/(\w{1,15})\/status\/(\d+)/); if (!m) continue;
      const un = a.querySelector('[data-testid="User-Name"]'); const name = un ? (un.innerText.split("\n")[0] || m[1]) : m[1];
      const txt = a.querySelector('[data-testid="tweetText"]'); const grp = a.querySelector('[role="group"][aria-label]'); const lab = grp ? grp.getAttribute("aria-label") : "";
      const pick = (w) => { const mm = lab.match(new RegExp("([\\d,.]+[KM]?)\\s+" + w, "i")); return mm ? mm[1] : null; };
      items.push({ url, handle: m[1], name, text: txt ? txt.innerText : "", time: t.getAttribute("datetime"), reply: /Replying to/i.test(a.innerText.slice(0, 300)), replies: pick("repl"), likes: pick("like"), views: pick("view") });
    }
  }
  if (kind === "our_posts") { const f = [...document.querySelectorAll('a[href$="/verified_followers"], a[href$="/followers"]')].map((e) => e.innerText).find((t) => /follower/i.test(t)); if (f) items.push({ _followers: f.replace(/followers?/i, "").trim() }); }
  return items;
};
const X_CHAT = () => {
  const deep = (root, sel, acc) => { root.querySelectorAll(sel).forEach((e) => acc.push(e)); root.querySelectorAll("*").forEach((e) => { if (e.shadowRoot) deep(e.shadowRoot, sel, acc); }); return acc; };
  const SEL = 'a[href*="/i/chat/"], a[href*="/messages/"], [data-testid="conversation"], [data-testid*="onversation"], [role="listitem"], [role="option"]';
  const items = deep(document, SEL, []).filter((e) => { const t = String(e.innerText || "").trim(); return t.includes("\n") && t.length < 500; });
  const cells = items.map((c) => { const a = c.matches("a") ? c : c.querySelector("a[href]"); return { href: (a && a.getAttribute("href")) || c.getAttribute("data-testid") || "", text: String(c.innerText || "").trim().slice(0, 400) }; });
  const body = document.body ? String(document.body.innerText || "") : "";
  return { url: location.href, cells, locked: /passcode|enter your pin|recover your|set up encryption/i.test(body) && cells.length < 2, sample: cells.length ? "" : body.slice(0, 900) };
};
const X_CHAT_SCROLL = () => {
  const a = document.querySelector('a[href*="/i/chat/"], [role="listitem"], [data-testid="conversation"]'); let sc = a && a.parentElement;
  while (sc && sc.parentElement && !(sc.scrollHeight > sc.clientHeight + 20 && /auto|scroll/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement;
  if (sc && sc !== document.body) sc.scrollBy(0, 1200); return 1;
};
async function wake(t) {
  try { await chrome.tabs.update(t.id, { autoDiscardable: false }); } catch (_) {}
  if (t.discarded || t.frozen) { await chrome.tabs.reload(t.id); await loaded(t.id); await sleep(2500); return true; }
  return false;
}

// What each X job last did, so the CRM's Bots page (and Claude) can see it.
async function xReport(name, ok, note) { try { await api("x_job", { name, ok, note: String(note || "").slice(0, 300), version: VERSION }); } catch (_) {} }
// A fresh worker means nothing is running (Chrome may have stopped the last one midway), so clear stale flags.
store.get("test").then(({ test }) => store.set({ syncing: false, ...(test && test.running ? { test: { ...test, running: false, lines: ["The last test was cut off. Press Test again."] } } : {}) }));

// (16 Nov) Three alarms: the LinkedIn loop, the X loop, and the self-update check. Older versions' extra alarms are removed.
const ALARMS = { li: 2, x: 1, selfupdate: 3 };
async function setup() {
  for (const a of await chrome.alarms.getAll()) if (!(a.name in ALARMS) || a.periodInMinutes !== ALARMS[a.name]) await chrome.alarms.clear(a.name);
  for (const [n, m] of Object.entries(ALARMS)) if (!(await chrome.alarms.get(n))) chrome.alarms.create(n, { periodInMinutes: m, delayInMinutes: n === "x" ? 1 : 2 });
}
chrome.runtime.onInstalled.addListener(setup);
chrome.runtime.onStartup.addListener(setup);
setup();
chrome.alarms.onAlarm.addListener((a) => (a.name === "li" ? liLoop() : a.name === "x" ? xLoop() : a.name === "selfupdate" ? selfUpdate() : null));
chrome.runtime.onMessage.addListener((m, _s, reply) => {
  if (m.cmd === "sync") { sync(true).then(reply); return true; }
  if (m.cmd === "test") { selfTest().then(reply, (e) => reply({ error: String(e.message || e) })); return true; }
});

async function log(line, isError = false) {
  const { logs = [] } = await store.get("logs");
  logs.unshift({ at: new Date().toISOString(), line, err: isError });
  await store.set({ logs: logs.slice(0, 40) });
  if (isError) chrome.action.setBadgeText({ text: "!" }), chrome.action.setBadgeBackgroundColor({ color: "#d93f00" });
}

async function api(action, body = {}) {
  const { key } = await store.get("key");
  if (!key) throw new Error("No bot key yet. Open the extension and paste it.");
  const r = await fetch(FN, { method: "POST", headers: { "Content-Type": "application/json", "x-bot-token": key }, body: JSON.stringify({ action, ...body }) });
  const j = await r.json().catch(() => ({ error: "li-bot answered " + r.status }));
  if (!r.ok || j.error) throw new Error(j.error || "li-bot answered " + r.status);
  return j;
}

// The bot works in its own pinned LinkedIn tab, so it never touches the tabs you're using. If that tab shows an error
// page (it failed to load, or Chrome put it to sleep), it's reloaded, and replaced if it still won't load.
async function botTab() {
  const { tabId } = await store.get("tabId");
  if (tabId) {
    try {
      const t = await chrome.tabs.get(tabId);
      if (/linkedin\.com/.test(t.url || t.pendingUrl || "")) {
        if (!(await wake(t)) && t.status !== "complete") { await chrome.tabs.reload(t.id); await loaded(t.id); }
        if (await alive(t.id)) return t.id;
        await chrome.tabs.reload(t.id); await loaded(t.id); await sleep(2500);
        if (await alive(t.id)) return t.id;
        await log("The bot's LinkedIn tab wouldn't load (" + ((await chrome.tabs.get(t.id)).url || "").slice(0, 80) + "). Opening a fresh one.", true);
        await chrome.tabs.remove(t.id).catch(() => {});
      }
    } catch (_) {}
  }
  const t = await openTab("https://www.linkedin.com/feed/");
  await store.set({ tabId: t.id });
  await loaded(t.id); await sleep(2500);
  if (!(await alive(t.id))) throw new Error("LinkedIn won't load in Chrome right now. Open linkedin.com in a normal tab to check you're online and signed in.");
  return t.id;
}
async function alive(id) {
  try { const r = await chrome.scripting.executeScript({ target: { tabId: id }, world: "MAIN", func: () => location.hostname }); return /linkedin\.com$/.test((r && r[0] && r[0].result) || ""); }
  catch (_) { return false; }
}
async function loaded(id) { for (let i = 0; i < 60; i++) { const t = await chrome.tabs.get(id); if (t.status === "complete") return; await sleep(500); } }
async function go(url) { const id = await botTab(); await chrome.tabs.update(id, { url }); await sleep(800); await loaded(id); await sleep(3000); }
async function op(name, args = {}) {
  let id = await botTab(), res;
  const run = () => within(chrome.scripting.executeScript({ target: { tabId: id }, world: "MAIN", func: liOp, args: [name, args] }), name === "engagers" || name === "threads" ? 240e3 : 90e3, "LinkedIn tab didn't answer (" + name + ")");
  try { res = await run(); }
  catch (e) {
    if (!/error page|Cannot access|No tab|frame|didn't answer/i.test(String(e.message))) throw e;
    await chrome.tabs.reload(id); await loaded(id); await sleep(3000);                 // one retry after a reload
    res = await run();
  }
  const r = res && res[0];
  if (!r) throw new Error("LinkedIn tab didn't answer");
  if (r.error) throw new Error(r.error.message || String(r.error));
  return r.result;
}
const keepAlive = () => setInterval(() => chrome.runtime.getPlatformInfo(), 20e3);
// (12 Nov) Chrome can keep running with every window closed, and then tabs.create fails with "No current window": open a small
// minimized window for the bot's tab instead.
async function openTab(url) {
  try { return await chrome.tabs.create({ url, active: false, pinned: true }); }
  catch (e) {
    if (!/no current window|no window/i.test(String(e.message || e))) throw e;
    const w = await chrome.windows.create({ url, focused: false, state: "minimized" });
    return w.tabs && w.tabs[0] ? w.tabs[0] : (await chrome.tabs.query({ windowId: w.id }))[0];
  }
}

// LinkedIn's comments call needs a query id that changes when LinkedIn ships a new version. Opening one of our posts makes
// the page use it, so it's read from there and kept until LinkedIn rejects it.
async function commentsQid(me, extra, force) {
  let { cqid, cqidAt = 0 } = await store.get(["cqid", "cqidAt"]);
  if (!force && (cqid || Date.now() - cqidAt < 24 * 3600e3)) return cqid || "";
  await store.set({ cqidAt: Date.now() });
  let id = (await op("latestPost", { me })).id || (extra || [])[0] || "";
  if (!id) return "";
  await go("https://www.linkedin.com/feed/update/urn:li:activity:" + id + "/");
  const q = await op("findQid");
  cqid = (q.qids || []).find((x) => /^voyagerSocialDashComments\./.test(x)) || "";
  await store.set({ cqid, qids_seen: q.qids || [] });
  await go("https://www.linkedin.com/feed/");
  return cqid;
}

// Opens each of our posts that has new comments and reads them off the page (a few seconds per post).
async function pageComments(me, e) {
  const { ccount = {} } = await store.get("ccount");
  const todo = (e.dom || []).filter((p) => p.n == null || (p.n > 0 && p.n !== ccount[p.id])).slice(0, 12);
  let added = 0, err = "";
  for (const p of todo) {
    try {
      await go("https://www.linkedin.com/feed/update/urn:li:activity:" + p.id + "/");
      const r = await op("domComments", { me });
      for (const c of r.list) {
        e.items.push({ type: "comment", postId: p.id, commentary: c.text, createdAt: null,
          actor: { id: c.id || c.pid, linkedinUrl: "https://www.linkedin.com/in/" + (c.pid || c.id), name: c.name, position: c.headline } });
        added++;
      }
      if (p.n != null && (r.list.length || !p.n)) ccount[p.id] = p.n;
      if (!r.found && p.n) err = "couldn't find comments on the post page";
    } catch (x) { err = String(x.message || x); }
    await sleep(rand(2000, 4000));
  }
  if (todo.length) await go("https://www.linkedin.com/feed/");
  await store.set({ ccount });
  return { posts: todo.length, added, err };
}

async function moreSources(me, h) {
  const send = async (kind, people) => { if (!people.length) return; try { const r = await api("people", { kind, people, me }); if (r.added) await log(r.added + " new ICP leads from " + ({ viewed: "profile views", inbound: "requests sent to you", tagged: "people you tagged", niche: "founder posts you commented on" })[kind] + "."); } catch (e) { await log("Couldn't save " + kind + ": " + e.message, true); } };
  if (h.do_invites) {
    let p = []; try { p = (await op("invitesReceived")).people; } catch (_) { try { await go("https://www.linkedin.com/mynetwork/invitation-manager/received/"); p = (await op("domPeople", { me, messages: true })).people; await go("https://www.linkedin.com/feed/"); } catch (_) {} }
    await send("inbound", p); if (!p.length) try { await api("people", { kind: "inbound", people: [], me }); } catch (_) {}
  }
  if (h.scan_engagers) { try { await send("tagged", (await op("tagged", { me, days: 30 })).people); } catch (e) { await log("Couldn't read who we tagged: " + e.message, true); } }
  if (h.do_views) { try { await go("https://www.linkedin.com/me/profile-views/"); await sleep(2500); await send("viewed", (await op("domPeople", { me })).people); await go("https://www.linkedin.com/feed/"); } catch (e) { await log("Couldn't read profile views: " + e.message, true); } }
  if (h.do_niche && (h.niche_posts || []).length) {
    const all = [];
    for (const p of h.niche_posts.slice(0, 5)) { try { await go(p.url); const r = await op("domComments", { me }); for (const c of r.list) all.push({ urn: c.id, pid: c.pid, name: c.name, headline: c.headline, said: c.text, post_author: p.author }); } catch (_) {} await sleep(rand(2000, 4000)); }
    await go("https://www.linkedin.com/feed/"); await send("niche", all);
  }
  if (h.do_withdraw) {
    try { await go("https://www.linkedin.com/mynetwork/invitation-manager/sent/"); const r = await op("domWithdraw", { maxDays: 21, limit: 25 }); await go("https://www.linkedin.com/feed/");
      await api("withdrawn", { people: r.withdrawn }); if (r.withdrawn.length) await log("Withdrew " + r.withdrawn.length + " requests nobody accepted in 3+ weeks (" + r.eligible + " were that old)."); }
    catch (e) { await log("Couldn't withdraw old requests: " + e.message, true); }
  }
}

async function sync(fromButton) {
  if (!lockFree()) return { busy: true };
  if (await updatePending()) return { updating: true };
  busy = true; busyAt = Date.now(); const ka = keepAlive(); const summary = {}; await store.set({ syncing: true });
  try {
    const me = await op("me");
    const h = await api("hello", { me, version: VERSION, signed_in: me.signed_in });
    api("x_job", { name: "linkedin", ok: !!me.signed_in, note: me.signed_in ? "LinkedIn check started" : "signed out of LinkedIn", version: VERSION }).catch(() => {});
    await store.set({ me, last: { at: new Date().toISOString(), mode: h.mode, paused: h.paused, in_hours: h.in_hours, signed_in: me.signed_in } });
    if (!me.signed_in) { await log("You're signed out of LinkedIn in this Chrome. Sign in and it carries on.", true); return { signed_out: true }; }
    if (h.paused) { await log("Paused on LinkedIn > Outreach in the CRM."); return { paused: true }; }

    const step = (n) => api("x_job", { name: "linkedin", ok: true, note: n + " (" + new Date().toLocaleTimeString() + ")", version: VERSION }).catch(() => {});
    step("reading new connections and chats");
    // 2. Accepts and replies.
    let conns = [], threads = [];
    try { conns = await op("connections"); } catch (e) { await log("Couldn't read your connections: " + e.message, true); }
    try {
      let { qid } = await store.get("qid");
      let t = await op("threads", { me, qid });
      if (t.need_qid) {
        await go("https://www.linkedin.com/messaging/");
        qid = (await op("findQid")).qid; await store.set({ qid });
        t = qid ? await op("threads", { me, qid }) : { threads: [] };
        await go("https://www.linkedin.com/feed/");
        if (!qid) await log("Couldn't find LinkedIn's messaging feed, so replies aren't being checked this run.", true);
      }
      threads = t.threads || [];
    } catch (e) { await log("Couldn't read your messages: " + e.message, true); }
    const st = await api("state", { connections: conns, threads });
    summary.state = st;
    if (st.accepted || st.replied) await log((st.accepted ? st.accepted + " accepted. " : "") + (st.replied ? st.replied + " replied (follow-ups stopped)." : ""));

    step("planning what to send");
    // 3. What to send next.
    const p = await api("plan", { version: VERSION });
    step("done: " + ((p.tasks || []).length) + " messages to send");
    for (const L of p.lookups || []) {
      try { const r = await op("lookup", L); await api("contact", { lead_id: L.lead_id, ...r }); } catch (e) { await log("Lookup failed: " + e.message, true); }
      await sleep(rand(1500, 4000));
    }
    await store.set({ queue: (p.tasks || []).map((t) => ({ ...t, handed: Date.now() })) });
    summary.plan = { queued: p.queued, to_send: (p.tasks || []).length };
    if (p.queued) await log(p.queued + " new messages waiting" + (h.mode === "review" ? " for your approval on LinkedIn > Outreach." : "."));
    if (!p.in_hours && fromButton) await log("Outside your sending hours, so nothing goes out right now.");
    chrome.action.setBadgeText({ text: (p.tasks || []).length ? String(p.tasks.length) : "" });
    chrome.action.setBadgeBackgroundColor({ color: "#0a66c2" });
    return summary;
  } catch (e) {
    await log(String(e.message || e), true);
    try { await api("status", { error: String(e.message || e) }); } catch (_) {}
    return { error: String(e.message || e) };
  } finally { clearInterval(ka); busy = false; await store.set({ syncing: false }); }
}

// (16 Nov) Who engaged with our posts (every 3 hours) and the other sources. Slow, so it runs after the check that catches
// replies and plans sends, as its own job: replies and sending never wait on it.
async function engagersRun() {
  if (!lockFree()) return;
  const { me } = await store.get("me"); if (!me || !me.signed_in) return;
  busy = true; busyAt = Date.now(); const ka = keepAlive(); const summary = {};
  const step = (n) => api("x_job", { name: "linkedin", ok: true, note: n + " (" + new Date().toLocaleTimeString() + ")", version: VERSION }).catch(() => {});
  try {
      const h = await api("hello", { me, version: VERSION, signed_in: true });
      // 1. Everyone who liked or commented on our posts (every 3 hours).
      step("reading who engaged with our posts");
      if (h.scan_engagers) {
        let cqid = await commentsQid(me, h.extra_posts);
        let e = await op("engagers", { me, days: h.scan_days || 30, extra_posts: h.extra_posts || [], cqid });
        if (/graphql: GET graphql answered 4/.test(e.err || "")) {                     // query id went stale: learn it again
          cqid = await commentsQid(me, h.extra_posts, true);
          e = await op("engagers", { me, days: h.scan_days || 30, extra_posts: h.extra_posts || [], cqid });
        }
        const pc = await pageComments(me, e);
        if (pc.err) e.err = (e.err ? e.err + "; " : "") + "comments: " + pc.err;
        const r = await api("engagers", { items: e.items });
        summary.engagers = r;
        await log("Checked " + e.posts + " posts: " + e.items.filter((i) => i.type !== "post").length + " likes and comments. New ICP leads: " + (r.leads_added ?? 0) + (e.err ? ". Problem: " + e.err : ""), !!e.err);
      }
      // 1b. New sources: requests sent to us, people we tagged, profile viewers, commenters on founder posts we commented on.
      await moreSources(me, h);
    step("done: posts and sources checked");
  } catch (e) { await log("Post scan: " + (e.message || e), true); }
  finally { clearInterval(ka); busy = false; }
}

// One approved request or message at a time. Skips some ticks at random so the gaps aren't regular.
async function tick() {
  if (!lockFree()) return;
  let { queue = [], me } = await store.get(["queue", "me"]);
  queue = queue.filter((t) => Date.now() - t.handed < 50 * 60e3);
  if (!queue.length || !me || !me.signed_in) { await store.set({ queue }); return; }
  if (Math.random() < 0.3) return;
  busy = true; busyAt = Date.now(); const ka = keepAlive();
  const t = queue.shift(); await store.set({ queue });
  try {
    const c = await api("claim", { id: t.id });
    if (!c.ok) return;                                                   // approved task was skipped or already sent meanwhile
    let urn = t.urn, pid = t.pid;
    if (!urn) { const L = await op("lookup", { urn, pid, profile: t.profile, want_email: false }); urn = L.urn; pid = L.pid; }
    if (!urn) { await api("done", { id: t.id, ok: false, error: "Couldn't find their LinkedIn id" }); return; }
    // (16 Nov) Never message someone who just replied or whom you messaged yourself: read their chat first.
    if (["dm", "followup", "reply", "close"].includes(t.kind)) {
      try {
        const { qid } = await store.get("qid");
        const th = qid ? await op("threads", { me, qid }) : null;
        const mine = th && (th.threads || []).find((x) => x.urn === urn);
        if (mine) { const g = await api("guard", { id: t.id, thread: { ...mine, urn } }); if (g && g.stop) { await log("Didn't message " + t.name + ": " + g.why + "."); return; } }
      } catch (e) { await log("Couldn't check " + t.name + "'s chat before sending, so it waits: " + (e.message || e), true); await api("done", { id: t.id, ok: false, error: "Couldn't check their chat first" }); return; }
    }
    await sleep(rand(2000, 6000));
    if (t.warm) {                                                       // warm touch now, the request a few hours later
      await go("https://www.linkedin.com/in/" + (pid || urn) + "/"); await sleep(rand(4000, 9000));
      const lk = await op("likeLatest", { urn }); await go("https://www.linkedin.com/feed/");
      await api("warmed", { id: t.id, liked: !!lk.liked }); await log("Visited " + t.name + "'s profile" + (lk.liked ? " and liked their latest post" : "") + ". Their request goes out in a few hours."); return;
    }
    let r;
    if (t.kind === "accept") {
      let a = await op("acceptInvite", { inv: t.inv, urn, pid });
      if (!a.ok) { await go("https://www.linkedin.com/mynetwork/invitation-manager/received/"); a = await op("acceptInvite", { urn, pid }); await go("https://www.linkedin.com/feed/"); }
      r = a.ok ? (await sleep(rand(3000, 7000)), await op("message", { urn, text: t.text, me })) : a;
    } else if (t.kind === "inmail") {                                // (14 Nov) through their profile page, like a person
      await go("https://www.linkedin.com/in/" + (pid || urn) + "/"); await sleep(rand(4000, 8000));
      r = await imSend(urn, { subject: t.subject || "", text: t.text }); await go("https://www.linkedin.com/feed/");
    } else r = t.kind === "invite" ? await op("invite", { urn, text: t.text }) : await op("message", { urn, text: t.text, me });
    await api("done", { id: t.id, urn, pid, ...r });
    if (r.limit) { await store.set({ queue: queue.filter((q) => q.kind !== "invite") }); await log("LinkedIn says the weekly request limit is reached. Requests wait until it resets.", true); }
    await log((r.ok ? "Sent " : r.already ? "Skipped (" + r.already + ") " : "Failed ") + ({ invite: "request", dm: "first message", followup: "follow-up " + t.step, accept: "accept + first message" }[t.kind] || t.kind) + " to " + t.name + (r.error ? ": " + r.error : ""), !r.ok && !r.already);
    chrome.action.setBadgeText({ text: queue.length ? String(queue.length) : "" });
  } catch (e) {
    await log("Sending to " + t.name + " failed: " + e.message, true);
    try { await api("done", { id: t.id, ok: false, error: String(e.message || e) }); } catch (_) {}
  } finally { clearInterval(ka); busy = false; }
}

// Checks each LinkedIn call without saving or sending anything, and saves the details to the CRM so they can be fixed.
// Waits for a run in progress, keeps Chrome from stopping the worker midway, and keeps the result for the popup.
async function selfTest() {
  if (busy) await store.set({ test: { at: new Date().toISOString(), running: true, lines: ["Waiting for the bot's current check to finish, then testing. You can close this window."] } });
  for (let i = 0; busy && i < 90; i++) await sleep(2000);
  busy = true; busyAt = Date.now(); const ka = keepAlive();
  await store.set({ test: { at: new Date().toISOString(), running: true, lines: ["Testing… about 40 seconds. You can close this window."] } });
  try { const r = await selfTestRun(); await store.set({ test: { at: new Date().toISOString(), running: false, lines: r.lines } }); return r; }
  catch (e) { const r = { lines: ["Test stopped: " + (e.message || e)] }; await store.set({ test: { at: new Date().toISOString(), running: false, lines: r.lines } }); try { await api("status", { error: "self-test: " + (e.message || e) }); } catch (_) {} return r; }
  finally { clearInterval(ka); busy = false; }
}
async function selfTestRun() {
  // Quick check (about 30 to 40 seconds): only what isn't proven yet. Reads only; nothing is clicked or sent.
  const t0 = Date.now(), v2 = {}, out = [];
  const me = await op("me");
  out.push(me.signed_in ? "Signed in as " + me.name : "Not signed in to LinkedIn");
  if (!me.signed_in) return { lines: out };
  try { await api("hello", { me, version: VERSION, signed_in: true }); } catch (_) {}
  try { v2.connections = (await op("connections")).length; } catch (e) { v2.connections = "error: " + e.message; }
  try { v2.invites = (await op("invitesReceived")).people.length; } catch (e) { v2.invites = "error: " + e.message; }
  try { v2.tagged = (await op("tagged", { me, days: 30 })).people.length; } catch (e) { v2.tagged = "error: " + e.message; }
  try { await go("https://www.linkedin.com/me/profile-views/"); const pv = await op("domPeople", { me }); v2.views = pv.people.length;
    v2.views_sample = pv.people.slice(0, 2).map((p) => ({ name: !!p.name, headline: !!p.headline, id: !!(p.urn || p.pid) })); } catch (e) { v2.views = "error: " + e.message; }
  try { await go("https://www.linkedin.com/mynetwork/invitation-manager/sent/"); const w = await op("domWithdraw", { maxDays: 21, dry: true }); v2.sent_pending = w.total; v2.older_than_3_weeks = w.eligible; v2.oldest = w.oldest;
    if (!w.total) v2.sent_page = await op("pageProbe"); } catch (e) { v2.sent_pending = "error: " + e.message; }
  await go("https://www.linkedin.com/feed/");
  out.push("Connections read: " + v2.connections + " · Requests sent to you: " + v2.invites + " · People you tagged (30 days): " + v2.tagged);
  out.push("Profile viewers read: " + v2.views);
  out.push("Your pending requests: " + v2.sent_pending + " (" + v2.older_than_3_weeks + " older than 3 weeks, to withdraw" + (v2.oldest ? "; oldest sent " + v2.oldest : "") + ")");
  try { const xm = await xop("me"); v2.x = xm.signed_in ? "signed in" : "signed out";
    if (xm.signed_in) { const pm = await xop("canDm", { user_id: "783214" }); v2.x_dm_check = pm.known ? "works" : "error: " + (pm.error || "no answer"); }
    out.push("X: " + (xm.signed_in ? "signed in · DM check " + v2.x_dm_check : "signed out of X in this Chrome (sign in at x.com)")); }
  catch (e) { v2.x = "error: " + e.message; out.push("X: " + e.message); }
  out.push("Took " + Math.round((Date.now() - t0) / 1000) + " seconds.");
  try { await api("status", { note: "self-test " + new Date().toISOString(), diag: { at: new Date().toISOString(), lines: out, steps: { v2 } } }); out.push("Saved to the CRM."); } catch (e) { out.push("CRM: " + e.message); }
  return { lines: out };
}

// ═════════ X DMs (12 Nov) ═════════
// Its own pinned X tab, so it never touches the tabs you're using.
async function xTab() {
  const { xTabId } = await store.get("xTabId");
  if (xTabId) {
    try {
      const t = await chrome.tabs.get(xTabId);
      if (/(^|\/\/)(x|twitter)\.com/.test(t.url || t.pendingUrl || "")) {
        await wake(t);
        if (await xAlive(t.id)) return t.id;
        await chrome.tabs.reload(t.id); await loaded(t.id); await sleep(3000);
        if (await xAlive(t.id)) return t.id;
        await chrome.tabs.remove(t.id).catch(() => {});
      }
    } catch (_) {}
  }
  const t = await openTab("https://x.com/messages");
  await store.set({ xTabId: t.id }); await loaded(t.id); await sleep(3000);
  if (!(await xAlive(t.id))) throw new Error("X won't load in Chrome right now. Open x.com in a normal tab to check you're signed in.");
  return t.id;
}
async function xAlive(id) {
  try { const r = await chrome.scripting.executeScript({ target: { tabId: id }, world: "MAIN", func: () => location.hostname }); return /(^|\.)x\.com$/.test((r && r[0] && r[0].result) || ""); }
  catch (_) { return false; }
}
async function xop(name, args = {}) {
  const id = await xTab();
  let res; try { res = await within(chrome.scripting.executeScript({ target: { tabId: id }, world: "MAIN", func: xOp, args: [name, args] }), 90e3, "X tab didn't answer (" + name + ")"); }
  catch (e) { if (/didn't answer/.test(String(e.message))) { await chrome.tabs.reload(id).catch(() => {}); } throw e; }
  const r = res && res[0];
  if (!r) throw new Error("X tab didn't answer");
  if (r.error) throw new Error(r.error.message || String(r.error));
  return r.result;
}
// One approved X DM at a time: ask the CRM for a few, then send them one per tick, skipping some ticks at random.
// InMail (14 Nov): the profile's Message button first; if no message window appears there (LinkedIn may keep it closed to
// extensions), LinkedIn's full-page new-message screen for them.
async function imSend(urn, a) {
  const r = await op("inmail", a);
  if (r.ok || r.step !== "box") return r;
  await go(r.href ? new URL(r.href, "https://www.linkedin.com").href : "https://www.linkedin.com/messaging/thread/new/?recipient=" + encodeURIComponent(urn)); await sleep(rand(4000, 7000));
  const r2 = await op("inmail", { ...a, onPage: true });
  return r2.ok ? { ...r2, via: "page" } : { ...r2, first: { step: r.step, btn: r.btn, href: r.href } };
}

// InMail test (14 Nov), asked from the CRM: open an InMail to that person, fill it in, close it without sending (no credit used).
async function inmailTest(t) {
  if (!lockFree()) return; busy = true; busyAt = Date.now(); const ka = keepAlive();
  try {
    await go("https://www.linkedin.com/in/" + (t.pid || t.urn) + "/"); await sleep(rand(4000, 7000));
    const r = await imSend(t.urn, { test: true, subject: "Quick question", text: "Hi, this is a test and will not be sent." });
    await go("https://www.linkedin.com/feed/");
    await api("inmail_tested", { result: r }); await log("InMail test on " + (t.name || "a profile") + ": " + (r.ok ? "works, nothing sent" : "problem: " + (r.error || "see the CRM")) + ".", !r.ok);
  } catch (e) { try { await api("inmail_tested", { result: { ok: false, error: String(e.message || e) } }); } catch (_) {} }
  finally { busy = false; clearInterval(ka); }
}

async function xTick() {
  const ka = keepAlive();
  try {
    const { key } = await store.get("key"); if (!key) return;
    let { xqueue = [], xplanAt = 0 } = await store.get(["xqueue", "xplanAt"]);
    xqueue = xqueue.filter((t) => Date.now() - t.handed < 50 * 60e3);
    if (!xqueue.length && Date.now() - xplanAt > 6 * 60e3) {
      const me = await xop("me");
      const p = await api("x_plan", { me, version: VERSION });
      await store.set({ xplanAt: Date.now(), xlast: { at: new Date().toISOString(), signed_in: me.signed_in, paused: p.paused, in_hours: p.in_hours, left: p.left, sent_today: p.sent_today } });
      if (!me.signed_in) { await log("X: you're signed out of X in this Chrome. Sign in and approved DMs carry on.", true); return; }
      xqueue = (p.tasks || []).map((t) => ({ ...t, handed: Date.now() }));
      await store.set({ xqueue });
      if (xqueue.length) await log("X: " + xqueue.length + " approved DMs to send over the next few minutes.");
      return;                                                            // first send waits for the next tick
    }
    if (!xqueue.length) return;
    if (Math.random() < 0.2) return;
    const t = xqueue.shift(); await store.set({ xqueue });
    try {
      const c = await api("x_claim", { id: t.id });
      if (!c.ok) { if (c.why) await log("X: skipped " + t.name + " (" + c.why + ")."); return; }
      if (!/^\d+$/.test(String(t.user_id || ""))) {                    // only the handle is known (or a placeholder "h:handle")
        const f = await xFindId(t.handle || String(t.user_id || "").replace(/^h:/, ""));
        if (!f.id) { await api("x_done", { id: t.id, no_account: true }); await log("X: couldn't find @" + t.handle + "'s account" + (f.gone ? " (it doesn't exist)" : "") + "."); return; }
        t.user_id = f.id; await sleep(rand(2000, 5000));
      }
      const perm = await xop("canDm", { user_id: t.user_id });
      if (perm && perm.known && !perm.can) { await api("x_done", { id: t.id, cant: true }); await log("X: " + t.name + "'s DMs are closed or need a passcode, so they're off today's list."); return; }
      await sleep(rand(3000, 9000));
      const r = await xop("send", { user_id: t.user_id, text: t.text });
      await api("x_done", { id: t.id, user_id: t.user_id, ...r });
      const what = { dm: "first DM", fu1: "follow-up 1", fu2: "follow-up 2" }[t.kind] || "DM";
      if (r.ok) { await log("X: sent " + what + " to " + t.name + "."); await xReport("dms", true, "sent " + what + " to " + t.name); }
      else if (r.cant) await log("X: " + t.name + "'s DMs are closed (" + r.error + "), so they're off today's list.");
      else { await log("X: couldn't send to " + t.name + ": " + r.error, true); if (r.limit) await store.set({ xqueue: [], xplanAt: Date.now() + 30 * 60e3 }); }
    } catch (e) {
      await log("X: sending to " + t.name + " failed: " + e.message, true);
      try { await api("x_done", { id: t.id, ok: false, error: String(e.message || e) }); } catch (_) {}
    }
  } catch (e) { await log("X: " + (e.message || e), true); }
  finally { clearInterval(ka); }
}

// ═════════ X replies (16 Nov) ═════════
// Every 5 minutes (xrtick): asks the CRM for the next reply Reyansh approved on X > Outbound > Replies (the CRM keeps it to 30 a day,
// 15+ minutes apart, in his hours, and holds off while X's cooldown is on). In the bot's own X tab it opens the post, likes it,
// opens X's reply box with the reply filled in and presses Post: the same clicks he would make, done by X's own page.
async function xReplyTick() {
  const { key } = await store.get("key"); if (!key) return;
  const ka = keepAlive();
  let task = null;
  try {
    const me = await xop("me");
    if (!me.signed_in) return;
    const p = await api("xr_plan", { me, version: VERSION });
    await store.set({ xrlast: { at: new Date().toISOString(), posted_today: p.posted_today, cap: p.cap, waiting: p.waiting, paused: p.paused, wait_min: p.wait_min } });
    task = (p.tasks || [])[0]; if (!task) return;
    const id = await xTab();
    await chrome.tabs.update(id, { url: task.url }); await loaded(id); await sleep(rand(5000, 9000));
    const ART = (tid) => { const arts = [...document.querySelectorAll('article[data-testid="tweet"]')]; return arts.find((a) => a.querySelector('a[href$="/status/' + tid + '"] time')) || arts[0] || null; };
    let like = {};
    for (let i = 0; i < 20; i++) {
      const v = await pageRun(id, (tid) => {
        if (/this post (is unavailable|was deleted)|hmm\.\.\.this page doesn.t exist/i.test(document.body.innerText)) return { gone: true };
        const arts = [...document.querySelectorAll('article[data-testid="tweet"]')]; const art = arts.find((a) => a.querySelector('a[href$="/status/' + tid + '"] time')) || arts[0];
        if (!art) return null; if (art.querySelector('[data-testid="unlike"]')) return { liked: true };
        const b = art.querySelector('[data-testid="like"]'); if (b) { b.click(); return { liked: true, clicked: true }; } return null;
      }, [task.id]).catch(() => null);
      if (v) { like = v; break; } await sleep(600);
    }
    if (like.gone) { await api("xr_done", { url: task.url, ok: false, error: "The post is gone (deleted or hidden)" }); await log("X: " + task.name + "'s post is gone, reply skipped."); return; }
    await sleep(rand(2500, 6000));
    // (16 Nov) Reply on the post itself: press its Reply button, type into X's box (dialog or inline), press Reply.
    const TYPE = (text) => { const box = document.querySelector('[role="dialog"] [data-testid="tweetTextarea_0"]') || document.querySelector('[data-testid="tweetTextarea_0"]'); if (!box) return null;
      if (box.innerText.trim().length > 2) return { ok: true }; box.focus(); document.execCommand("insertText", false, text); return { ok: box.innerText.trim().length > 2 }; };
    const typeIn = async () => { for (let i = 0; i < 20; i++) { const v = await pageRun(id, TYPE, [task.text]).catch(() => null); if (v && v.ok) return true; await sleep(500); } return false; };
    await pageRun(id, (tid) => { const arts = [...document.querySelectorAll('article[data-testid="tweet"]')]; const art = arts.find((a) => a.querySelector('a[href$="/status/' + tid + '"] time')) || arts[0];
      const rb = art && art.querySelector('[data-testid="reply"]'); if (rb) rb.click(); return !!rb; }, [task.id]).catch(() => false);
    await sleep(800);
    let typed = await typeIn();
    if (!typed) { await chrome.tabs.update(id, { url: "https://x.com/intent/post?in_reply_to=" + task.id + "&text=" + encodeURIComponent(task.text) }); await loaded(id); await sleep(rand(4000, 6000)); typed = await typeIn(); }
    await sleep(rand(1200, 2500));
    let r = null, clicked = false;
    for (let i = 0; i < 24 && !clicked; i++) {
      const v = await pageRun(id, () => { const btn = document.querySelector('[role="dialog"] [data-testid="tweetButton"]') || document.querySelector('[data-testid="tweetButtonInline"]') || document.querySelector('[data-testid="tweetButton"]');
        const box = document.querySelector('[role="dialog"] [data-testid="tweetTextarea_0"]') || document.querySelector('[data-testid="tweetTextarea_0"]');
        if (btn && btn.getAttribute("aria-disabled") !== "true" && box && box.innerText.trim().length > 2) { btn.click(); return true; } return false; }).catch(() => false);
      if (v) clicked = true; else await sleep(500);
    }
    if (!clicked) r = { ok: false, error: "X's reply box didn't open with the text (signed out, or X changed the page)" };
    for (let i = 0; i < 24 && !r; i++) {
      await sleep(500);
      r = await pageRun(id, () => { const a = [...document.querySelectorAll('[role="alert"], [data-testid="toast"]')].map((e) => e.innerText).join(" ");
        if (/automated|try again later|rate limit|over capacity|temporarily/i.test(a)) return { ok: false, limit: true, error: "X: " + a.slice(0, 200) };
        if (/already said that|something went wrong|can.t reply|isn.t available|restricted who can reply/i.test(a)) return { ok: false, error: "X: " + a.slice(0, 200) };
        const bx = document.querySelector('[role="dialog"] [data-testid="tweetTextarea_0"]') || document.querySelector('[data-testid="tweetTextarea_0"]');
        const v = document.querySelector('[data-testid="toast"] a[href*="/status/"]'); if (v) return { ok: true, link: v.getAttribute("href") };
        if (!bx || bx.innerText.trim().length < 2 || /your post was sent|reply was sent/i.test(a)) return { ok: true }; return null; }).catch(() => null);
    }
    if (!r) r = { ok: false, error: "Pressed Reply but X didn't confirm within 12 seconds" };
    // (16 Nov) Proof before it counts: unless X showed the new reply's link, reopen their post and look for our reply under it.
    if (r.ok && !r.link) {
      const snip = String(task.text).replace(/\s+/g, " ").trim().slice(0, 24).toLowerCase(); let seen = false;
      for (let k = 0; k < 2 && !seen; k++) {
        await sleep(k ? 8000 : 3000);
        await chrome.tabs.update(id, { url: task.url }); await loaded(id); await sleep(4000);
        for (let i = 0; i < 12 && !seen; i++) {
          seen = await pageRun(id, (me, sn) => [...document.querySelectorAll('article[data-testid="tweet"]')].some((a) => {
            const un = a.querySelector('[data-testid="User-Name"]'); const tx = a.querySelector('[data-testid="tweetText"]');
            return un && un.innerText.toLowerCase().includes("@" + me) && tx && tx.innerText.replace(/\s+/g, " ").trim().toLowerCase().startsWith(sn.slice(0, 16)); }) || (window.scrollBy(0, 700), false),
            [X_ME, snip]).catch(() => false);
          if (!seen) await sleep(800);
        }
      }
      if (!seen) r = { ok: false, error: "Pressed Reply, but our reply isn't under their post (X didn't post it)" };
    }
    await api("xr_done", { url: task.url, ok: r.ok, error: r.error, limit: r.limit, liked: like.liked });
    if (r.ok) await log("X: replied to " + task.name + (like.liked ? " (and liked the post)." : "."));
    else await log("X: couldn't reply to " + task.name + ": " + r.error, true);
    await chrome.tabs.update(id, { url: "https://x.com/settings/account" }).catch(() => {});
  } catch (e) {
    await log("X replies: " + (e.message || e), true);
    if (task) { try { await api("xr_done", { url: task.url, ok: false, error: String(e.message || e) }); } catch (_) {} }
  } finally { clearInterval(ka); }
}

// ═════════ Reading X from your tab (16 Nov) ═════════
// twitterapi.io ran out of credits and Exa no longer indexes X, so the bot reads X itself, in its own X tab, like you scrolling:
// every 6 minutes (xreadtick) it asks the CRM's x-grow job for one page to read (fresh posts by ICP founders to reply to, raise and
// launch posts for new leads, our newest followers, or the followers of our client's founders), scrolls it and sends back what X shows.
const X_ME = "r3yanshjuneja";                    // our X handle, lower case (to find our own replies)
const XG_FN = FN.replace(/\/li-bot$/, "/x-grow");
async function xg(action, body = {}) {
  const { key } = await store.get("key");
  const r = await fetch(XG_FN, { method: "POST", headers: { "Content-Type": "application/json", "x-bot-token": key }, body: JSON.stringify({ [action]: true, ...body }) });
  const j = await r.json().catch(() => ({ error: "x-grow answered " + r.status }));
  if (j.error) throw new Error(j.error);
  return j;
}
// Every 10 minutes (16 Nov): reads the X DM inbox and hands the CRM any new messages. The CRM matches them to people we DMed,
// marks them Replied, sorts the reply (interested, question, not now, not interested), drafts the answer and stops the follow-ups.
// (16 Nov) Catch-up scan: the last week of LinkedIn chats (paging back) and recent connections, compared with the CRM by li-bot.
// Anyone we messaged, who replied, or who connected without a message, and the CRM doesn't reflect it, lands in Needs you.
// (16 Nov) Self-update: the extension runs from the project folder, and new versions land there. Every 3 minutes it reads its
// own manifest from disk; when the version there is newer than the one running, it reloads itself (between jobs), so nobody has
// to press reload in chrome://extensions again.
// (16 Nov) One X scheduler: one X tab, so one job at a time, picked in a fixed order instead of four timers fighting over it.
// Replies to our DMs every 10 minutes, approved post replies every 5, reading posts and our profile numbers every 6, DMs otherwise.
async function xLoop() {
  if (xbusy && Date.now() - xbusyAt < 8 * 60e3) return;
  if (await updatePending()) return;
  const { key } = await store.get("key"); if (!key) return;
  xbusy = true; xbusyAt = Date.now();
  try {
    const { xl = {} } = await store.get("xl"); const now = Date.now();
    const due = (k, min) => now - (xl[k] || 0) > min * 60e3;
    const job = due("inbox", 10) ? ["inbox", xInboxTick] : due("replies", 5) ? ["replies", xReplyTick] : due("read", 10) ? ["read", xReadTick] : ["dms", xTick];
    xl[job[0]] = now; await store.set({ xl });
    const t0 = Date.now(); let ok = true;
    try { await job[1](); } catch (e) { ok = false; await log("X " + job[0] + ": " + (e.message || e), true); }
    await xReport("x_" + job[0], ok, "ran " + new Date().toLocaleTimeString() + " (" + Math.round((Date.now() - t0) / 1000) + "s)");   // heartbeat for the Bots page
  } finally { xbusy = false; }
}
// LinkedIn loop: the chat check every 20 minutes (or when Refresh is pressed in the CRM), else the next approved send; the slow
// extras only when nothing is waiting to go out.
async function liLoop() {
  if (!lockFree()) return;
  if (await updatePending()) return;
  const { key } = await store.get("key"); if (!key) return;
  const { ll = {}, queue = [] } = await store.get(["ll", "queue"]); const now = Date.now();
  const due = (k, min) => now - (ll[k] || 0) > min * 60e3;
  let force = false, recon = false;
  if (due("poll", 3)) { ll.poll = now; try { const r = await api("poll", {}); force = !!r.sync; recon = !!r.reconcile; if (r.inmail_test) { await store.set({ ll }); return inmailTest(r.inmail_test); } } catch (_) {} }
  const waiting = queue.some((t) => now - t.handed < 50 * 60e3);
  let job = null;
  if (force || due("check", 20)) job = ["check", () => sync(false)];
  else if (waiting) job = ["send", tick];
  else if (recon || due("recon", 20 * 60)) job = ["recon", () => reconcileRun(true)];
  else if (due("posts", 180)) job = ["posts", engagersRun];
  if (job) ll[job[0]] = now;
  await store.set({ ll });
  if (!job) return;
  const t0 = Date.now(); await job[1]();
  await xReport("li_" + job[0], true, "ran " + new Date().toLocaleTimeString() + " (" + Math.round((Date.now() - t0) / 1000) + "s)");
}
// The X account id behind a handle, read off their profile page (the follow button carries it).
async function xFindId(handle) {
  const id = await xTab(); const h = String(handle || "").replace(/^@/, "").trim(); if (!h) return {};
  await chrome.tabs.update(id, { url: "https://x.com/" + encodeURIComponent(h) }); await loaded(id); await sleep(rand(3000, 5000));
  for (let i = 0; i < 20; i++) {
    const v = await pageRun(id, () => {
      const b = document.querySelector('[data-testid$="-follow"], [data-testid$="-unfollow"], [data-testid$="-block"], [data-testid$="-unblock"]');
      const m = b && b.getAttribute("data-testid").match(/^(\d+)-/); if (m) return { id: m[1] };
      // (11 Dec) X's redesign dropped the data-testid on the Follow button: read the id from the page instead
      // (the DM button's recipient_id, or the profile's banner image path when it's the only one on the page)
      const html = document.documentElement.innerHTML;
      const r = html.match(/recipient_id=(\d{3,})/);   // not "rest_id": the page also carries our own account's id
      if (r) return { id: r[1] };
      const bn = [...new Set([...html.matchAll(/profile_banners\/(\d{3,})\//g)].map((x) => x[1]))];
      if (bn.length === 1) return { id: bn[0] };
      if (/this account doesn.t exist|account suspended|hmm\.\.\.this page doesn.t exist/i.test(document.body.innerText)) return { gone: true };
      return null; }).catch(() => null);
    if (v) return v; await sleep(700);
  }
  return {};
}
// A newer version on disk is applied at the next moment no job is running (or after 20 minutes regardless).
async function updatePending() {
  const { updWant } = await store.get("updWant"); if (!updWant) return false;
  if (!(busy && Date.now() - busyAt < 10 * 60e3) && !(xbusy && Date.now() - xbusyAt < 8 * 60e3) || Date.now() - updWant.at > 20 * 60e3) {
    await store.set({ updWant: null }); await log("Updating the bot to " + updWant.v + " (was " + VERSION + ")."); chrome.runtime.reload(); return true; }
  return false;
}
async function selfUpdate() {
  try {
    const m = await (await fetch(chrome.runtime.getURL("manifest.json") + "?t=" + Date.now(), { cache: "no-store" })).json();
    if (!m.version || m.version === VERSION) return;
    const { updWant } = await store.get("updWant");
    if (!updWant || updWant.v !== m.version) await store.set({ updWant: { v: m.version, at: Date.now() } });
    await updatePending();
  } catch (_) {}
}
async function reconcileRun(force) {
  if (!lockFree()) return;
  const { key } = await store.get("key"); if (!key) return;
  const { recAt = 0 } = await store.get("recAt"); if (!force && Date.now() - recAt < 20 * 3600e3) return;
  busy = true; busyAt = Date.now(); const ka = keepAlive();
  try {
    const { me, qid } = await store.get(["me", "qid"]); if (!me || !me.urn || !qid) return;
    const all = []; let before = null;
    for (let i = 0; i < 10; i++) {
      const t = await op("threads", { me, qid, before }); if (!t || t.need_qid) break;
      all.push(...(t.threads || []));
      if (!t.oldest || t.end || Date.now() - t.oldest > 7 * 864e5 || t.oldest === before) break;
      before = t.oldest; await sleep(rand(1500, 3000));
    }
    const seen = new Set(); const threads = all.filter((t) => !seen.has(t.urn) && seen.add(t.urn));
    const conns = await op("connections").catch(() => []);
    const out = await api("reconcile_li", { threads, conns });
    await store.set({ recAt: Date.now() });
    await log("Catch-up: " + threads.length + " LinkedIn chats and " + conns.length + " recent connections checked; " + ((out && out.items) || 0) + " to review in the CRM (Needs you > Catch up).");
  } catch (e) { await log("Catch-up scan: " + (e.message || e), true); }
  finally { clearInterval(ka); busy = false; }
}
async function xInboxTick() {
  const { key } = await store.get("key"); if (!key) return;
  const ka = keepAlive();
  try {
    const me = await xop("me"); if (!me.signed_in) return;
    const { xdeepAt = 0 } = await store.get("xdeepAt"); const deep = Date.now() - xdeepAt > 6 * 3600e3;
    const r = await xop("inbox", { deep }); if (deep) await store.set({ xdeepAt: Date.now() });
    if (!r || !r.ok) { await log("X inbox: " + ((r && r.error) || "couldn't read it"), true); return; }
    // (16 Nov) The inbox only holds the last few hours, so also open the chats of people we DMed lately (15 a run, oldest checked first).
    const items = [...(r.items || [])];
    const tg = await api("x_inbox_targets", {}).catch(() => ({ user_ids: [] }));
    const convs = [];
    for (const uid of (tg.user_ids || []).slice(0, 6)) {
      const c = await xop("conv", { user_id: uid }).catch((e) => ({ ok: false, error: String(e.message || e) }));
      if (c && c.ok) items.push(...c.items);
      convs.push({ uid, ok: !!(c && c.ok), n: c && c.items ? c.items.length : 0, error: c && c.error ? String(c.error).slice(0, 120) : "" });
      await sleep(rand(1500, 3500));
    }
    let dom = [];
    try {
      const id = await xTab();
      await chrome.tabs.update(id, { url: "https://x.com/i/chat" }); await loaded(id); await sleep(rand(3000, 5000));
      // X's new chat (x.com/i/chat) loads its list a few seconds after the page; wait for it, then read each chat's link and last line.
      // (16 Nov) X's new chat runs inside an embedded frame, so read every frame (and the chat app's shadow roots).
      // quick looks into every frame of the chat page; if the list doesn't draw, reload once
      let fr = [];
      for (let i = 0; i < 25; i++) {
        fr = ((await pageRun(id, X_CHAT, [], true).catch(() => [])) || []).filter(Boolean);
        if (fr.some((f) => (f.cells || []).length >= 2)) break;
        if (i === 12) { await chrome.tabs.reload(id).catch(() => {}); await loaded(id); }
        await sleep(1500);
      }
      const seenC = new Set(fr.flatMap((f) => (f.cells || []).map((c) => c.href + "|" + c.text.slice(0, 60))));
      for (let k = 0; k < 4 && fr.some((f) => (f.cells || []).length); k++) {
        await pageRun(id, X_CHAT_SCROLL, [], true).catch(() => []); await sleep(1500);
        for (const f of ((await pageRun(id, X_CHAT, [], true).catch(() => [])) || []).filter(Boolean)) for (const c of f.cells || []) {
          const key = c.href + "|" + c.text.slice(0, 60); if (seenC.has(key)) continue; seenC.add(key); const host = fr.find((x) => x.url === f.url); if (host) host.cells.push(c); else fr.push(f); }
      }
      await chrome.tabs.update(id, { url: "https://x.com/settings/account" }).catch(() => {});
      dom = fr.flatMap((f) => f.cells || []);
      convs.push({ page: "chat", frames: fr.map((f) => ({ url: String(f.url).slice(0, 120), cells: (f.cells || []).length, sample: String(f.sample || "").slice(0, 500) })) });
      if (fr.some((f) => f.locked)) await xReport("chat", false, "X chat is locked: open x.com/i/chat in Chrome once and enter your chat passcode, so the bot can read replies");
    } catch (e) { convs.push({ page: "error", error: String(e.message || e).slice(0, 160) }); }
    const out = await api("x_inbox", { me, items, dom, version: VERSION, debug: { pages: r.pages || [], convs } });
    await xReport("inbox", true, (r.items || []).length + " inbox messages, " + (convs.length - 1) + " chats opened, " + dom.length + " chats read on x.com/i/chat, " + ((out && out.replied) || 0) + " new replies");
    if (out && out.replied) await log("X: " + out.replied + " new " + (out.replied === 1 ? "reply" : "replies") + " to our DMs, sorted with an answer ready in the CRM.");
  } catch (e) { await log("X inbox: " + (e.message || e), true); }
  finally { clearInterval(ka); }
}
async function xReadTick() {
  const { key } = await store.get("key"); if (!key) return;
  const ka = keepAlive();
  try {
    const me = await xop("me"); if (!me.signed_in) return;
    const { job } = await xg("read_plan", { version: VERSION });
    if (!job) return;
    const id = await xTab();
    await chrome.tabs.update(id, { url: job.url }); await loaded(id); await sleep(rand(5000, 8000));
    const users = job.kind === "my_followers" || job.kind === "follow_src";
    let ready = false;
    for (let i = 0; i < 40 && !ready; i++) {
      const v = await pageRun(id, (u) => document.querySelector(u ? '[data-testid="UserCell"]' : 'article[data-testid="tweet"]') ? "ok" : /no results for|nothing to see here|hmm\.\.\.this page/i.test(document.body.innerText) ? "empty" : "", [users]).catch(() => "");
      if (v === "ok") ready = true; else if (v === "empty") break; else await sleep(600);
    }
    const out = new Map(); let still = 0, end = !ready;
    const take = (got) => { let n = 0; for (const it of got || []) { const k = it.url || String(it.handle || "").toLowerCase() || (it._followers ? "_followers" : ""); if (k && !out.has(k)) { out.set(k, it); n++; } } return n; };
    for (let i = 0; ready && i < (job.scrolls || 3); i++) {
      const n = take(await pageRun(id, X_GRAB, [job.kind]).catch(() => [])); still = n ? 0 : still + 1;
      if (still >= 4) { end = true; break; }
      await pageRun(id, () => { const a = [...document.querySelectorAll('article[data-testid="tweet"]')].pop(); if (a) a.scrollIntoView({ block: "start" }); window.scrollBy(0, window.innerHeight * (1.2 + Math.random() * 0.6)); return 1; }).catch(() => 0);
      await sleep(1200 + Math.random() * 1300);
    }
    if (ready) take(await pageRun(id, X_GRAB, [job.kind]).catch(() => []));
    const r = { items: [...out.values()], end };
    const done = await xg("read_done", { job, items: r.items, end: !!r.end });
    const what = { replies: "fresh posts by ICP founders", leads: "raise / launch posts", my_followers: "your newest followers", follow_src: "followers of @" + job.via }[job.kind] || job.kind;
    await log("X: read " + r.items.length + " " + what + (done.new != null ? ", " + done.new + " new to reply to" : done.added != null ? ", " + done.added + " added to the pipeline" : "") + ".");
    await chrome.tabs.update(id, { url: "https://x.com/settings/account" }).catch(() => {});
  } catch (e) { await log("X reading: " + (e.message || e), true); }
  finally { clearInterval(ka); }
}
