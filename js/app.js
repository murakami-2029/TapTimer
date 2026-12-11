const EXPIRE_MS = 60 * 60 * 1000;
const MAX_AHEAD_MS = 999 * 60 * 1000;
const STORAGE_KEY = {
  timers: "taptimer.timers",
  theme: "taptimer.theme",
  wake: "taptimer.wake",
};
const SLOT_NAME = ["シアン", "ピンク", "イエロー"];
const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"];
const SVG_NS = "http://www.w3.org/2000/svg";

const state = {
  timers: [],
  theme: "system",
  wake: "off",
};

const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
const themeQuery = window.matchMedia("(prefers-color-scheme: dark)");
let reduceMotion = motionQuery.matches;
let gesture = null;
let ignoreDialUntil = 0;
let wakeLock = null;
let wakeNoteReason = "";
let toastTimer = 0;
let paintedSecond = -1;

const mainScreen = document.getElementById("main-screen");
const settingsScreen = document.getElementById("settings-screen");
const openSettingsButton = document.getElementById("open-settings");
const closeSettingsButton = document.getElementById("close-settings");
const dateLine = document.getElementById("date-line");
const digitalTime = document.getElementById("digital-time");
const timerList = document.getElementById("timer-list");
const markLayer = document.getElementById("mark-layer");
const stage = document.getElementById("clock-stage");
const themeMeta = document.getElementById("theme-color-meta");
const wakeNote = document.getElementById("wake-note");
const toast = document.getElementById("toast");
const hourHand = document.getElementById("hand-hour");
const minuteHand = document.getElementById("hand-minute");
const secondHand = document.getElementById("hand-second");

let returnFocus = openSettingsButton;

function readStorage(key) {
  try {
    return localStorage.getItem(key);
  } catch (error) {
    return null;
  }
}

function writeStorage(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch (error) {
    /* プライベートモードなど、保存できない環境でも画面はそのまま動かす。 */
  }
}

function loadTimers() {
  const now = Date.now();
  let raw = [];
  try {
    raw = JSON.parse(readStorage(STORAGE_KEY.timers) || "[]");
  } catch (error) {
    raw = [];
  }
  if (!Array.isArray(raw)) return [];

  const usedSlots = new Set();
  const timers = [];
  raw.forEach((item) => {
    if (!item || typeof item.id !== "string") return;
    if (!Number.isInteger(item.slot) || item.slot < 0 || item.slot > 2) return;
    if (typeof item.target !== "number" || !Number.isFinite(item.target)) return;
    if (usedSlots.has(item.slot)) return;
    if (now >= item.target + EXPIRE_MS) return;
    usedSlots.add(item.slot);
    timers.push({ id: item.id, slot: item.slot, target: item.target });
  });
  return timers;
}

function saveTimers() {
  writeStorage(STORAGE_KEY.timers, JSON.stringify(state.timers));
}

function loadPreferences() {
  const theme = readStorage(STORAGE_KEY.theme);
  state.theme = theme === "light" || theme === "dark" || theme === "system" ? theme : "system";
  const wake = readStorage(STORAGE_KEY.wake);
  state.wake = wake === "on" ? "on" : "off";
  state.timers = loadTimers();
}

function eraCode(date) {
  const year = date.getFullYear();
  const stamp = year * 10000 + (date.getMonth() + 1) * 100 + date.getDate();
  if (stamp >= 20190501) return `R${year - 2018}`;
  if (stamp >= 19890108) return `H${year - 1988}`;
  if (stamp >= 19261225) return `S${year - 1925}`;
  if (stamp >= 19120730) return `T${year - 1911}`;
  if (stamp >= 18680125) return `M${year - 1867}`;
  return "";
}

function formatDate(date) {
  const era = eraCode(date);
  const eraText = era ? `（${era}）` : "";
  return `${date.getFullYear()}年${eraText}${date.getMonth() + 1}月${date.getDate()}日（${WEEKDAYS[date.getDay()]}）`;
}

function formatTime(date) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function circleMinutes(diffMs) {
  if (diffMs >= 0) return Math.floor(diffMs / 60000);
  const overdue = Math.floor(-diffMs / 60000);
  return overdue === 0 ? 0 : -overdue;
}

function formatRemain(diffMs) {
  const sign = diffMs < 0 ? "-" : "";
  const totalSeconds = Math.floor(Math.abs(diffMs) / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${sign}${minutes}:${String(seconds).padStart(2, "0")}`;
}

function nextTarget(minute, now) {
  const target = new Date(now.getTime());
  target.setMilliseconds(0);
  target.setSeconds(0);
  target.setMinutes(minute);
  if (target.getTime() <= now.getTime()) target.setHours(target.getHours() + 1);
  return target.getTime();
}

function minFutureTarget(nowMs) {
  const target = new Date(nowMs);
  target.setMilliseconds(0);
  target.setSeconds(0);
  if (target.getTime() <= nowMs) target.setMinutes(target.getMinutes() + 1);
  return target.getTime();
}

function clampTarget(target, nowMs) {
  const min = minFutureTarget(nowMs);
  const max = nowMs + MAX_AHEAD_MS;
  if (target < min) return min;
  if (target <= max) return target;
  const snapped = new Date(max);
  snapped.setMilliseconds(0);
  snapped.setSeconds(0);
  if (snapped.getTime() > max) snapped.setMinutes(snapped.getMinutes() - 1);
  return Math.max(min, snapped.getTime());
}

function minuteOf(timer) {
  return new Date(timer.target).getMinutes();
}

function createId() {
  if (window.crypto && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function svgEl(name, attrs) {
  const node = document.createElementNS(SVG_NS, name);
  Object.entries(attrs).forEach(([key, value]) => node.setAttribute(key, value));
  return node;
}

function polar(degrees, radius) {
  const angle = ((degrees - 90) * Math.PI) / 180;
  return [100 + Math.cos(angle) * radius, 100 + Math.sin(angle) * radius];
}

function buildClockFace() {
  const ticks = document.getElementById("clock-ticks");
  const numerals = document.getElementById("clock-nums");
  for (let index = 0; index < 60; index += 1) {
    const major = index % 5 === 0;
    const [x1, y1] = polar(index * 6, major ? 74 : 82);
    const [x2, y2] = polar(index * 6, 90);
    ticks.appendChild(svgEl("line", {
      x1: x1.toFixed(2),
      y1: y1.toFixed(2),
      x2: x2.toFixed(2),
      y2: y2.toFixed(2),
      class: major ? "tick-major" : "tick-minor",
    }));
  }
  for (let hour = 1; hour <= 12; hour += 1) {
    const [x, y] = polar(hour * 30, 62);
    const label = svgEl("text", {
      x: x.toFixed(2),
      y: y.toFixed(2),
      "text-anchor": "middle",
      "dominant-baseline": "central",
    });
    label.textContent = String(hour);
    numerals.appendChild(label);
  }
}

function stagePoint(event) {
  const rect = stage.getBoundingClientRect();
  const x = event.clientX - (rect.left + rect.width / 2);
  const y = event.clientY - (rect.top + rect.height / 2);
  return { x, y, radius: rect.width / 2, dist: Math.hypot(x, y) };
}

function clockAngle(point) {
  let angle = Math.atan2(point.x, -point.y);
  if (angle < 0) angle += Math.PI * 2;
  return angle;
}

function minuteFromPoint(point) {
  return ((Math.round((clockAngle(point) / (Math.PI * 2)) * 60) % 60) + 60) % 60;
}

const CLOCK_VIEW = 200;
const TICK_INNER = 74;
const TICK_OUTER = 90;
const RIM = 96;
const MARK_RADIUS_PX = 26;
const MARK_GAP_PX = 8;

function clockScale() {
  const value = Number.parseFloat(getComputedStyle(stage).getPropertyValue("--clock-scale"));
  return Number.isFinite(value) && value > 0 ? value : 0.64;
}

function inDialRing(point) {
  if (!point.radius) return false;
  const ratio = point.dist / point.radius;
  const scale = clockScale();
  const inner = (TICK_INNER / CLOCK_VIEW) * scale * 2 - 0.04;
  const outer = (RIM / CLOCK_VIEW) * scale * 2 + 0.1;
  return ratio >= inner && ratio <= outer;
}

function markPosition(minute) {
  const angle = (minute / 60) * Math.PI * 2 - Math.PI / 2;
  const stageSize = stage.getBoundingClientRect().width || 1;
  const tickOuter = stageSize * (TICK_OUTER / CLOCK_VIEW) * clockScale();
  const center = tickOuter + MARK_GAP_PX + MARK_RADIUS_PX;
  const orbit = (center / stageSize) * 100;
  return {
    left: 50 + Math.cos(angle) * orbit,
    top: 50 + Math.sin(angle) * orbit,
  };
}

function showToast(message) {
  toast.textContent = message;
  toast.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toast.hidden = true;
  }, 2800);
}

function purge(now) {
  const alive = state.timers.filter((timer) => now < timer.target + EXPIRE_MS);
  if (alive.length === state.timers.length) return false;
  state.timers = alive;
  saveTimers();
  return true;
}

function renderMarks(now) {
  const liveIds = new Set(state.timers.map((timer) => timer.id));
  markLayer.querySelectorAll(".mark").forEach((element) => {
    if (!liveIds.has(element.dataset.id)) element.remove();
  });

  state.timers.forEach((timer) => {
    const selector = `[data-id="${CSS.escape(timer.id)}"]`;
    let element = markLayer.querySelector(selector);
    if (!element) {
      element = document.createElement("button");
      element.type = "button";
      element.className = "mark";
      element.dataset.id = timer.id;
      bindMark(element);
      markLayer.appendChild(element);
    }
    element.dataset.slot = String(timer.slot);
    const position = markPosition(minuteOf(timer));
    element.style.left = `${position.left}%`;
    element.style.top = `${position.top}%`;
    const remain = circleMinutes(timer.target - now);
    const text = String(remain);
    if (element.textContent !== text) element.textContent = text;
    element.classList.toggle("is-wide", text.length >= 3);
    element.classList.toggle("is-dragging", Boolean(gesture && gesture.id === timer.id));
    element.style.zIndex = gesture && gesture.id === timer.id ? "5" : String(timer.slot + 1);
    const label = `${SLOT_NAME[timer.slot]}のタイマー、${text}分。ドラッグで変更、タップで削除`;
    if (element.getAttribute("aria-label") !== label) element.setAttribute("aria-label", label);
  });
}

function renderList(now) {
  const sorted = [...state.timers].sort((a, b) => a.slot - b.slot);
  timerList.replaceChildren();
  sorted.forEach((timer) => {
    const diff = timer.target - now;
    const item = document.createElement("li");
    item.className = "timer-row";
    const mark = document.createElement("span");
    mark.className = "mini-mark";
    mark.dataset.slot = String(timer.slot);
    const label = String(circleMinutes(diff));
    mark.textContent = label;
    mark.classList.toggle("is-wide", label.length >= 3);
    const remain = document.createElement("span");
    remain.className = "remain";
    remain.textContent = formatRemain(diff);
    item.append(mark, remain);
    timerList.appendChild(item);
  });
}

function renderTimers(now) {
  renderMarks(now);
  renderList(now);
}

function addTimer(minute) {
  const now = Date.now();
  purge(now);
  const target = nextTarget(minute, new Date(now));
  if (state.timers.some((timer) => timer.target === target)) return;
  if (state.timers.length >= 3) {
    showToast("設定できるタイマーは3つまでです");
    renderTimers(now);
    return;
  }
  const slot = [0, 1, 2].find((index) => state.timers.every((timer) => timer.slot !== index));
  state.timers.push({
    id: createId(),
    slot,
    target,
  });
  saveTimers();
  renderTimers(now);
}

function moveTimerTo(id, target) {
  const timer = state.timers.find((item) => item.id === id);
  if (!timer || timer.target === target) return;
  timer.target = target;
  renderTimers(Date.now());
}

function dragTarget(gesture) {
  const shift = Math.round((gesture.turned / (Math.PI * 2)) * 60);
  return clampTarget(gesture.originTarget + shift * 60 * 1000, Date.now());
}

function removeTimer(id) {
  const next = state.timers.filter((timer) => timer.id !== id);
  if (next.length === state.timers.length) return;
  state.timers = next;
  saveTimers();
  renderTimers(Date.now());
}

function finishMarkGesture(element) {
  if (!gesture || gesture.type !== "mark") return;
  const moved = gesture.moved;
  const id = gesture.id;
  gesture = null;
  ignoreDialUntil = Date.now() + 500;
  if (element) element.dataset.suppressClick = "1";
  if (moved) {
    saveTimers();
    renderTimers(Date.now());
  } else {
    removeTimer(id);
  }
}

function bindMark(element) {
  element.addEventListener("pointerdown", (event) => {
    if (gesture || event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    const timer = state.timers.find((item) => item.id === element.dataset.id);
    if (!timer) return;
    gesture = {
      type: "mark",
      id: element.dataset.id,
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      moved: false,
      originTarget: timer.target,
      lastAngle: clockAngle(stagePoint(event)),
      turned: 0,
    };
    try {
      element.setPointerCapture(event.pointerId);
    } catch (error) {
      /* キャプチャできない環境でも、document 側の移動監視でドラッグを続ける。 */
    }
  });

  element.addEventListener("click", (event) => {
    if (element.dataset.suppressClick === "1") {
      element.dataset.suppressClick = "0";
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    removeTimer(element.dataset.id);
  });

  element.addEventListener("contextmenu", (event) => event.preventDefault());
}

function bindDial() {
  stage.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || gesture || event.target.closest(".mark")) return;
    const point = stagePoint(event);
    if (!inDialRing(point)) return;
    gesture = {
      type: "dial",
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      moved: false,
      minute: minuteFromPoint(point),
    };
    try {
      stage.setPointerCapture(event.pointerId);
    } catch (error) {
      /* キャプチャできなくても document 側で離した位置を見る。 */
    }
  });

  document.addEventListener("pointermove", (event) => {
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 10) gesture.moved = true;
    if (gesture.type !== "mark" || !gesture.moved) return;
    const point = stagePoint(event);
    if (point.dist >= point.radius * 0.18) {
      const angle = clockAngle(point);
      let delta = angle - gesture.lastAngle;
      if (delta > Math.PI) delta -= Math.PI * 2;
      if (delta < -Math.PI) delta += Math.PI * 2;
      gesture.lastAngle = angle;
      gesture.turned += delta;
    }
    moveTimerTo(gesture.id, dragTarget(gesture));
  });

  document.addEventListener("pointerup", (event) => {
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    if (gesture.type === "dial") {
      const tappedMinute = gesture.minute;
      const moved = gesture.moved;
      gesture = null;
      if (!moved && Date.now() >= ignoreDialUntil) addTimer(tappedMinute);
      return;
    }
    const element = markLayer.querySelector(`[data-id="${CSS.escape(gesture.id)}"]`);
    finishMarkGesture(element);
  });

  document.addEventListener("pointercancel", (event) => {
    if (!gesture || gesture.pointerId !== event.pointerId) return;
    if (gesture.type === "dial") {
      gesture = null;
      return;
    }
    const element = markLayer.querySelector(`[data-id="${CSS.escape(gesture.id)}"]`);
    finishMarkGesture(element);
  });

  stage.addEventListener("contextmenu", (event) => event.preventDefault());
  stage.addEventListener("touchmove", (event) => {
    if (gesture) event.preventDefault();
  }, { passive: false });
}

function paintHands(date) {
  const preciseSeconds = date.getSeconds() + (reduceMotion ? 0 : date.getMilliseconds() / 1000);
  const minutes = date.getMinutes() + preciseSeconds / 60;
  const hours = (date.getHours() % 12) + minutes / 60;
  hourHand.setAttribute("transform", `rotate(${hours * 30} 100 100)`);
  minuteHand.setAttribute("transform", `rotate(${minutes * 6} 100 100)`);
  secondHand.setAttribute("transform", `rotate(${date.getSeconds() * 6} 100 100)`);
}

function paintReadout(date) {
  const timeText = formatTime(date);
  if (digitalTime.textContent !== timeText) {
    digitalTime.textContent = timeText;
    digitalTime.setAttribute("aria-label", `${date.getHours()}時${date.getMinutes()}分${date.getSeconds()}秒`);
  }
  const dateText = formatDate(date);
  if (dateLine.textContent !== dateText) dateLine.textContent = dateText;
}

function frame() {
  const nowDate = new Date();
  paintHands(nowDate);
  if (nowDate.getSeconds() !== paintedSecond) {
    paintedSecond = nowDate.getSeconds();
    paintReadout(nowDate);
    purge(nowDate.getTime());
    renderTimers(nowDate.getTime());
  }
  window.requestAnimationFrame(frame);
}

function resolvedTheme(mode) {
  if (mode === "light" || mode === "dark") return mode;
  return themeQuery.matches ? "dark" : "light";
}

function applyTheme(mode, persist) {
  state.theme = mode;
  const resolved = resolvedTheme(mode);
  document.documentElement.dataset.theme = resolved;
  document.documentElement.dataset.themeMode = mode;
  themeMeta.setAttribute("content", resolved === "dark" ? "#000000" : "#ffffff");
  const appleStatus = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
  if (appleStatus) appleStatus.setAttribute("content", resolved === "dark" ? "black" : "default");
  document.querySelectorAll("[data-theme-option]").forEach((button) => {
    const selected = button.dataset.themeOption === mode;
    button.setAttribute("aria-checked", selected ? "true" : "false");
    button.tabIndex = selected ? 0 : -1;
  });
  if (persist) writeStorage(STORAGE_KEY.theme, mode);
}

function syncWakeButtons() {
  document.querySelectorAll("[data-wake-option]").forEach((button) => {
    const selected = button.dataset.wakeOption === state.wake;
    button.setAttribute("aria-checked", selected ? "true" : "false");
    button.tabIndex = selected ? 0 : -1;
  });
}

function updateWakeNote() {
  if (!("wakeLock" in navigator)) {
    wakeNote.hidden = false;
    wakeNote.textContent = "お使いのブラウザは、画面のスリープ防止に対応していません。";
    return;
  }
  if (wakeNoteReason) {
    wakeNote.hidden = false;
    wakeNote.textContent = wakeNoteReason;
    return;
  }
  wakeNote.hidden = true;
  wakeNote.textContent = "";
}

async function acquireWakeLock(reportError) {
  if (state.wake !== "on") return;
  if (!("wakeLock" in navigator)) {
    updateWakeNote();
    return;
  }
  if (document.visibilityState !== "visible") return;
  try {
    const sentinel = await navigator.wakeLock.request("screen");
    wakeLock = sentinel;
    wakeNoteReason = "";
    sentinel.addEventListener("release", () => {
      if (wakeLock === sentinel) wakeLock = null;
    });
    updateWakeNote();
  } catch (error) {
    wakeLock = null;
    if (reportError) wakeNoteReason = "この環境では、画面のスリープ防止を開始できませんでした。";
    updateWakeNote();
  }
}

async function releaseWakeLock() {
  wakeNoteReason = "";
  const current = wakeLock;
  wakeLock = null;
  if (current) {
    try {
      await current.release();
    } catch (error) {
      /* すでに解放されている場合はそのままにする。 */
    }
  }
  updateWakeNote();
}

function setWake(next) {
  state.wake = next;
  writeStorage(STORAGE_KEY.wake, next);
  syncWakeButtons();
  if (next === "on") acquireWakeLock(true);
  else releaseWakeLock();
}

function focusableSettingsControls() {
  return [...settingsScreen.querySelectorAll("button")].filter((button) => !button.disabled && button.tabIndex >= 0);
}

function openSettings() {
  returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : openSettingsButton;
  settingsScreen.classList.add("is-open");
  settingsScreen.setAttribute("aria-hidden", "false");
  settingsScreen.removeAttribute("inert");
  mainScreen.setAttribute("aria-hidden", "true");
  mainScreen.setAttribute("inert", "");
  closeSettingsButton.focus();
}

function closeSettings() {
  settingsScreen.classList.remove("is-open");
  settingsScreen.setAttribute("aria-hidden", "true");
  settingsScreen.setAttribute("inert", "");
  mainScreen.removeAttribute("aria-hidden");
  mainScreen.removeAttribute("inert");
  if (returnFocus && typeof returnFocus.focus === "function") returnFocus.focus();
}

function bindSettings() {
  openSettingsButton.addEventListener("click", openSettings);
  closeSettingsButton.addEventListener("click", closeSettings);
  document.addEventListener("keydown", (event) => {
    if (!settingsScreen.classList.contains("is-open")) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closeSettings();
      return;
    }
    if (event.key !== "Tab") return;
    const controls = focusableSettingsControls();
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });

  const themeGroup = document.querySelector(".theme-segment");
  themeGroup.addEventListener("click", (event) => {
    const button = event.target.closest("[data-theme-option]");
    if (!button) return;
    applyTheme(button.dataset.themeOption, true);
  });
  themeGroup.addEventListener("keydown", (event) => {
    if (!["ArrowRight", "ArrowLeft", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const order = ["system", "light", "dark"];
    const current = order.indexOf(state.theme);
    const forward = event.key === "ArrowRight" || event.key === "ArrowDown";
    const next = order[(current + (forward ? 1 : -1) + order.length) % order.length];
    applyTheme(next, true);
    themeGroup.querySelector(`[data-theme-option="${next}"]`).focus();
  });

  const wakeGroup = document.querySelector(".wake-segment");
  wakeGroup.addEventListener("click", (event) => {
    const button = event.target.closest("[data-wake-option]");
    if (!button) return;
    setWake(button.dataset.wakeOption);
  });
  wakeGroup.addEventListener("keydown", (event) => {
    if (!["ArrowRight", "ArrowLeft", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const next = state.wake === "on" ? "off" : "on";
    setWake(next);
    wakeGroup.querySelector(`[data-wake-option="${next}"]`).focus();
  });
}

function bindLifecycle() {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      saveTimers();
      return;
    }
    const now = Date.now();
    purge(now);
    paintReadout(new Date(now));
    paintHands(new Date(now));
    renderTimers(now);
    if (state.wake === "on") acquireWakeLock(true);
  });

  window.addEventListener("pageshow", () => {
    if (state.wake === "on") acquireWakeLock(false);
  });

  document.addEventListener("pointerdown", () => {
    if (state.wake === "on" && !wakeLock) acquireWakeLock(false);
  }, { once: true });

  motionQuery.addEventListener("change", () => {
    reduceMotion = motionQuery.matches;
  });
  themeQuery.addEventListener("change", () => {
    if (state.theme === "system") applyTheme("system", false);
  });
}

loadPreferences();
const storedTimerText = readStorage(STORAGE_KEY.timers);
let storedTimerCount = 0;
try {
  const storedTimers = JSON.parse(storedTimerText || "[]");
  storedTimerCount = Array.isArray(storedTimers) ? storedTimers.length : 0;
} catch (error) {
  storedTimerCount = 0;
}
if (storedTimerCount !== state.timers.length) saveTimers();

buildClockFace();
bindDial();
bindSettings();
bindLifecycle();
applyTheme(state.theme, false);
syncWakeButtons();
updateWakeNote();
if (state.wake === "on") acquireWakeLock(false);

const boot = new Date();
paintedSecond = boot.getSeconds();
paintReadout(boot);
paintHands(boot);
renderTimers(boot.getTime());
window.requestAnimationFrame(frame);
