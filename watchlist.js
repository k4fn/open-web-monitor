import { siteHost } from "./lib.js";

export function monitorHosts(monitors) {
  const counts = new Map();
  for (const monitor of monitors) {
    if (monitor.trashedAt) continue;
    const host = siteHost(monitor.url);
    if (!host) continue;
    counts.set(host, (counts.get(host) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([host, count]) => ({ host, count }));
}

export function visibleMonitorsForView(monitors, {
  view, selectedTag, query = "", recentlyRead = new Set(), sort = "activity", hostFilter = "", statusFilter = "all"
}) {
  const needle = query.trim().toLowerCase();
  const normalizedHost = hostFilter.trim().toLowerCase();
  return monitors.filter(monitor => {
    if (!(monitor.title + " " + monitor.url + " " + (monitor.text || "") + " " + (monitor.error || "")).toLowerCase().includes(needle)) return false;
    if (view === "trash") return Boolean(monitor.trashedAt);
    if (monitor.trashedAt) return false;
    if (normalizedHost && siteHost(monitor.url) !== normalizedHost) return false;
    const isVerification = monitor.pausedReason === "verification" || monitor.status === "verification";
    if (statusFilter === "active" && (!monitor.enabled || isVerification)) return false;
    if (statusFilter === "paused" && (monitor.enabled || isVerification)) return false;
    if (statusFilter === "verification" && !isVerification) return false;
    if (statusFilter === "error" && monitor.status !== "error") return false;
    if (view === "unread") return monitor.history?.some(entry => !entry.read) || recentlyRead.has(monitor.id);
    if (view === "error") return monitor.status === "error";
    if (view === "verification") return isVerification;
    if (view === "tag") return monitor.tagIds?.includes(selectedTag);
    return true;
  }).sort((a, b) => {
    if (sort === "name") return a.title.localeCompare(b.title, "ja");
    if (sort === "checked") return (b.lastCheckAt || 0) - (a.lastCheckAt || 0);
    if (sort === "host") {
      const hostDiff = siteHost(a.url).localeCompare(siteHost(b.url));
      return hostDiff !== 0 ? hostDiff : a.title.localeCompare(b.title, "ja");
    }
    if (sort === "unread") {
      const unreadA = (a.history || []).filter(entry => !entry.read).length;
      const unreadB = (b.history || []).filter(entry => !entry.read).length;
      if (unreadA !== unreadB) return unreadB - unreadA;
    }
    return (b.history?.[0]?.at || b.createdAt) - (a.history?.[0]?.at || a.createdAt);
  });
}

export async function openMonitorLinks(monitors, { createTab, markRead, onOpened = () => {} }) {
  let opened = 0, failed = 0, readFailed = 0;
  for (const monitor of monitors) {
    try {
      await createTab(monitor.url);
      opened++;
    } catch {
      failed++;
      continue;
    }
    onOpened(monitor);
    if (markRead && monitor.history?.some(entry => !entry.read)) {
      try { await markRead(monitor.id); }
      catch { readFailed++; }
    }
  }
  return { opened, failed, readFailed };
}

// Splits monitors into pages to bookmark and pages whose URL is already bookmarked in any folder.
export function planBookmarks(monitors, tree) {
  const folders = [];
  const known = new Set();
  const normalize = url => { try { return new URL(url).href; } catch { return url; } };
  const visit = (node, path) => {
    if (node.url) { known.add(normalize(node.url)); return; }
    const isRoot = !node.parentId;
    const nextPath = isRoot ? [] : [...path, node.title || "（名称なし）"];
    if (!isRoot && !node.unmodifiable) folders.push({ id: node.id, path: nextPath.join(" / "), type: node.folderType });
    for (const child of node.children || []) visit(child, nextPath);
  };
  for (const node of tree) visit(node, []);
  const add = [];
  for (const monitor of monitors) {
    const url = normalize(monitor.url);
    if (known.has(url)) continue;
    known.add(url);
    add.push({ title: monitor.title, url: monitor.url });
  }
  return { folders, add, skipped: monitors.length - add.length };
}

// The folder used last time (shared by the popup and the dashboard), or "Other bookmarks" at first.
export const BOOKMARK_FOLDER_KEY = "bookmarkFolderId";
export function pickBookmarkFolder(folders, storedId) {
  const folder = folders.find(item => item.id === storedId) || folders.find(item => item.type === "other") || folders[0];
  if (!folder) throw new Error("保存できるブックマークフォルダーがありません");
  return folder;
}

export function selectableMonitorIds(visibleMonitors) {
  return visibleMonitors.map(monitor => monitor.id);
}
