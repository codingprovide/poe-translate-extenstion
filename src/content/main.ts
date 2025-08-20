import { DICT } from "./dict";
// === Toggle-able content script ===
type Teardown = () => void;

let isRunning = false;
let teardown: Teardown | null = null;

// 把「Rolling Magma / Raise Zombie / Herald of Ice」→ "rollingmagma" / "raisezombie" / "heraldofice"
function normalizePlainName(raw: string): string {
  // 只留英文字母與空白，轉小寫
  const s = raw
    .toLowerCase()
    .replace(/[^a-z ]+/g, " ")
    .trim();
  if (!s) return "";
  // 合併空白成 slug
  return s.replace(/ +/g, "");
}

// 比對「由 2~4 個英文字組成的名稱」（避免單字句子被誤傷）
// 會涵蓋：Rolling Magma / Raise Zombie / Herald of Ice / Blade Vortex ...
const PLAIN_NAME_REGEX = /\b([A-Za-z]+(?: [A-Za-z]+){1,3})\b/g;
// 把「Arcane Surge Support」→ "supportarcanesurge"
function normalizeSupportPhrase(raw: string): string {
  // 只留英文字母、空白
  const s = raw
    .toLowerCase()
    .replace(/[^a-z ]+/g, " ")
    .trim();
  // 結尾必須是 "support"
  if (!s.endsWith("support")) return "";
  // 拿掉結尾 support
  const body = s.slice(0, -7).trim(); // 去掉 'support' 七個字母
  if (!body) return "";
  // 合併單字
  const merged = body.replace(/ +/g, "");
  // 轉成我們字典使用的前綴格式
  return "support" + merged;
}

// 比對「X [X] [X] Support」這種型態（最多 4 個單字 + Support）
const SUPPORT_PHRASE_REGEX = /\b([A-Za-z]+(?: [A-Za-z]+){0,3} Support)\b/g;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const dictKeys = Object.keys(DICT);
const alternation = dictKeys
  .slice()
  .sort((a, b) => b.length - a.length)
  .map(escapeRegExp)
  .join("|");
const WORD_REGEX = new RegExp(`\\b(${alternation})\\b`, "gi");

// 逆向（還原用）
const REVERSE_DICT: Record<string, string> = Object.fromEntries(
  Object.entries(DICT).map(([en, zh]) => [zh, en])
);
const revKeys = Object.keys(REVERSE_DICT);
const REV_ALT = revKeys
  .slice()
  .sort((a, b) => b.length - a.length)
  .map(escapeRegExp)
  .join("|");
const REV_WORD_REGEX = new RegExp(`\\b(${REV_ALT})\\b`, "g");

let processedTextNodes = new Set<Text>();
let originalTextMap = new Map<Text, string>();

function shouldSkipTextNode(textNode: Text | null): boolean {
  if (!textNode || !textNode.parentElement) return true;
  const parent = textNode.parentElement;
  const style = parent.ownerDocument?.defaultView?.getComputedStyle(parent);
  if (style && (style.visibility === "hidden" || style.display === "none"))
    return true;

  const tag = parent.tagName;
  if (
    tag === "SCRIPT" ||
    tag === "STYLE" ||
    tag === "NOSCRIPT" ||
    tag === "CODE" ||
    tag === "PRE" ||
    tag === "TEXTAREA"
  )
    return true;
  if ((parent as HTMLElement).isContentEditable) return true;
  if (tag === "INPUT" || tag === "SELECT") return true;

  const text = textNode.nodeValue;
  if (!text || !/\S/.test(text)) return true;

  return false;
}
const lastSeen = new WeakMap<Text, string>();
let mutating = false;

function scanAndReplace(root: ParentNode | null = document.body): void {
  if (!root || mutating) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (_node: Node): number => NodeFilter.FILTER_ACCEPT,
  } as unknown as NodeFilter);

  const batch: Text[] = [];
  let cur: Node | null;
  while ((cur = walker.nextNode())) {
    if (cur.nodeType === Node.TEXT_NODE) {
      const t = cur as Text;
      if (!shouldSkipTextNode(t)) batch.push(t);
    }
  }
  mutating = true;
  try {
    // 翻譯 loop（同上）
    for (const node of batch) {
      const oldText = node.nodeValue ?? "";
      if (processedTextNodes.has(node) && lastSeen.get(node) === oldText)
        continue;

      // 先處理 Support 顯示名稱（例如：Arcane Surge Support）
      let newText = oldText.replace(SUPPORT_PHRASE_REGEX, (m) => {
        const key = normalizeSupportPhrase(m);
        return key && DICT[key] ? DICT[key] : m;
      });

      // 再處理「一般顯示名稱」：Rolling Magma / Raise Zombie / Herald of Ice ...
      newText = newText.replace(PLAIN_NAME_REGEX, (m) => {
        // Support 顯示名已在上一步處理，這裡略過以免重複
        if (/ support\b/i.test(m)) return m;
        const key = normalizePlainName(m);
        return key && DICT[key] ? DICT[key] : m;
      });

      // 最後跑你的原本 slug 對照（cyclone、rollingmagma、raisezombie...）
      newText = newText.replace(
        WORD_REGEX,
        (mm) => DICT[mm.toLowerCase()] ?? mm
      );

      if (newText !== oldText) {
        // 這裡保存「此次翻譯前」的原文（即最新原文）
        originalTextMap.set(node, oldText);
        node.nodeValue = newText;
      }
      processedTextNodes.add(node);
      lastSeen.set(node, node.nodeValue ?? "");
    }
  } finally {
    mutating = false;
  }
}

let mo: MutationObserver | null = null;
let scheduleId: number | null = null;
const pendingRoots = new Set<Node>();

function scheduleProcess(): void {
  if (scheduleId != null) return;
  scheduleId = window.setTimeout(() => {
    scheduleId = null;
    for (const root of pendingRoots) {
      if ((root as Node).isConnected) {
        const target: ParentNode | null =
          root.nodeType === Node.TEXT_NODE
            ? (root.parentNode as ParentNode | null)
            : (root as ParentNode);
        if (target) scanAndReplace(target);
      }
    }
    pendingRoots.clear();
  }, 50);
}

function startObserver(): void {
  if (!document.body || mo) return;
  mo = new MutationObserver((mutations) => {
    if (mutating) return; // 我們自己在改字，不要回應
    for (const m of mutations) {
      if (m.type === "characterData" && m.target?.nodeType === Node.TEXT_NODE) {
        const t = m.target as Text;
        // 文字已被框架更新 -> 允許我們下一輪重新翻譯
        processedTextNodes.delete(t);

        // 更新“最新原文”，避免之後還原回到很久以前的字串
        originalTextMap.set(t, t.nodeValue ?? "");
        pendingRoots.add(t.parentNode ?? document.body);
        continue;
      }

      m.addedNodes.forEach((node) => {
        if (node.nodeType === Node.TEXT_NODE) {
          const t = node as Text;
          processedTextNodes.delete(t); // 新節點一定要可處理
          originalTextMap.set(t, t.nodeValue ?? "");
          pendingRoots.add(node.parentNode ?? document.body);
        } else if (node.nodeType === Node.ELEMENT_NODE) {
          pendingRoots.add(node);
        }
      });
    }
    if (isRunning) scheduleProcess();
  });
  mo.observe(document.body, {
    childList: true,
    characterData: true,
    subtree: true,
  });
}

function reverseScan(root: ParentNode | null = document.body): void {
  if (!root) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let cur: Node | null;
  while ((cur = walker.nextNode())) {
    if (cur.nodeType !== Node.TEXT_NODE) continue;
    const t = cur as Text;
    if (shouldSkipTextNode(t)) continue;
    const oldText = t.nodeValue ?? "";
    const newText = oldText.replace(
      REV_WORD_REGEX,
      (m) => REVERSE_DICT[m] ?? m
    );
    if (newText !== oldText) t.nodeValue = newText;
  }
}

function resetCaches() {
  processedTextNodes.clear();
  originalTextMap.clear();

  // lastSeen 為 WeakMap，不用手動清
}
["pushState", "replaceState"].forEach((k) => {
  const orig = (history as any)[k];
  (history as any)[k] = function (...args: any[]) {
    const r = orig.apply(this, args);
    resetCaches();
    requestAnimationFrame(() => scanAndReplace(document.body));
    return r;
  };
});
window.addEventListener("popstate", () => {
  resetCaches();
  requestAnimationFrame(() => scanAndReplace(document.body));
});

// ====== PUBLIC: START / STOP ======
function startFeature() {
  if (isRunning) return;
  isRunning = true;

  // 初次掃描 + 啟動觀察
  scanAndReplace(document.body);
  startObserver();

  teardown = () => {
    // 停止監聽
    mo?.disconnect();
    mo = null;

    // 先用 map 單點還原（對仍在的節點精確）
    for (const [node, original] of originalTextMap) {
      if (node.isConnected) node.nodeValue = original;
    }
    // 再做一次全域「逆向掃描」（處理已被框架替換掉的節點）
    reverseScan(document.body);

    // 清理狀態
    originalTextMap.clear();
    processedTextNodes.clear();
    pendingRoots.clear();
    if (scheduleId != null) {
      clearTimeout(scheduleId);
      scheduleId = null;
    }

    isRunning = false;
    teardown = null;
  };

  console.log("[Toggle-TS] START v0.1");
}

function stopFeature() {
  if (teardown) teardown();
  console.log("[Toggle-TS] STOP");
}

// 僅保留訊息通道；不要在載入時就自動翻譯
chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg.type !== "string") return;
  switch (msg.type) {
    case "PING":
      sendResponse({ ok: true });
      break;
    case "START":
      startFeature();
      break;
    case "STOP":
      stopFeature();
      break;
  }
});

console.log("[Toggle-TS] content loaded (idle, awaiting START)");
