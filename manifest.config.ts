import { defineManifest } from "@crxjs/vite-plugin";
import pkg from "./package.json";

export default defineManifest({
  manifest_version: 3,
  name: pkg.name,
  version: pkg.version,
  icons: {
    48: "public/logo.png",
  },
  action: {
    default_icon: {
      48: "public/logo.png",
    },
    // default_popup: "src/popup/index.html",
    default_title: "點我切換啟動/停止",
  },
  content_scripts: [
    {
      js: ["src/content/main.ts"],
      matches: ["<all_urls>"],
      exclude_matches: ["<all_urls>"], // 不會自動注入任何頁面
    },
  ],
  background: {
    service_worker: "src/background/main.ts",
    type: "module",
  },
  // permissions: ["sidePanel", "contentSettings"],
  // ✅ 這些是「點圖示→注入/傳訊息/監聽分頁」會用到的
  permissions: [
    "scripting", // 執行注入 content script
    "tabs", // 使用 chrome.tabs.onUpdated/onRemoved、sendMessage 等
    "activeTab", // 使用者點擊圖示時，臨時取得目前分頁的主機許可
    "storage", // 用 storage.session 記錄 tab 狀態
  ],

  // ✅ 若想不只靠 activeTab（或需要自動在很多網域啟用），加上明確主機許可
  host_permissions: ["http://*/*", "https://*/*"],
  // side_panel: {
  //   default_path: "src/sidepanel/index.html",
  // },
});
