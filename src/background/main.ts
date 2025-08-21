// 工具：讀/寫 session 狀態（每個 tab 是否啟動）
const STATE_KEY = "activeTabs";

async function getState(): Promise<Record<number, boolean>> {
  const obj = await chrome.storage.session.get([STATE_KEY]);
  return (obj[STATE_KEY] as Record<number, boolean>) || {};
}

async function setState(map: Record<number, boolean>) {
  await chrome.storage.session.set({ [STATE_KEY]: map });
}

async function setBadge(tabId: number, on: boolean) {
  await chrome.action.setBadgeText({ tabId, text: on ? "ON" : "" });
  if (on) {
    await chrome.action.setBadgeBackgroundColor({ tabId, color: "#0B84FF" });
  }
}

function getContentScriptFilesFromManifest(): string[] {
  const m = chrome.runtime.getManifest();
  const files = new Set<string>();
  for (const rule of m.content_scripts ?? []) {
    for (const f of rule.js ?? []) files.add(f);
  }
  return Array.from(files);
}

async function injectContentIfNeeded(tabId: number) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: "PING" }, { frameId: 0 });
    return; // 已存在 content，略過
  } catch {
    const files = getContentScriptFilesFromManifest();
    if (files.length === 0) {
      console.warn("No content scripts declared in manifest.");
      return;
    }
    await chrome.scripting.executeScript({
      target: { tabId },
      files, // 重點：用 manifest 取得的檔名（dev/build 皆正確）
    });
  }
}

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id) return;
  const tabId = tab.id;

  const map = await getState();
  const currentlyOn = !!map[tabId];

  if (!currentlyOn) {
    // 啟動：確保 content 已注入並送 START
    await injectContentIfNeeded(tabId);
    try {
      await chrome.tabs.sendMessage(tabId, { type: "START" });
      map[tabId] = true;
      await setState(map);
      await setBadge(tabId, true);
    } catch (e) {
      console.warn("無法啟動 content：", e);
    }
  } else {
    // 停止：通知 content 清理
    try {
      await chrome.tabs.sendMessage(tabId, { type: "STOP" });
    } finally {
      map[tabId] = false;
      await setState(map);
      await setBadge(tabId, false);
    }
  }
});

// 分頁重載/導頁時，清除該分頁的狀態與徽章，避免殘留
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (info.status === "loading") {
    const map = await getState();
    if (map[tabId]) {
      map[tabId] = false;
      await setState(map);
    }
    await setBadge(tabId, false);
  }
});

// 分頁關閉時清理狀態
chrome.tabs.onRemoved.addListener(async (tabId) => {
  const map = await getState();
  if (tabId in map) {
    delete map[tabId];
    await setState(map);
  }
});
