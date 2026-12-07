// getConfig / saveConfig 由 classic 脚本 config.js 提供（理由见 options.js 头部）
import { i18n } from './i18n.js';

async function getActiveTab() {
  if (typeof chrome === 'undefined' || !chrome.tabs) return null;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab || null;
}

function flashProcessButton(message, resetText = i18n.getMessage('processNow')) {
  const button = document.getElementById('processNow');
  button.textContent = message;
  setTimeout(() => {
    button.textContent = resetText;
    i18n.localizePage();
  }, 1500);
}

async function init() {
  const config = await getConfig();

  for (const type of ['redirect', 'tracking']) {
    document.getElementById(`${type}Count`).textContent = config[`${type}Rules`].filter(rule => rule.enabled !== false).length;
  }

  await updateProcessedStats();

  await initWhitelistToggle(config);

  document.getElementById('processNow').addEventListener('click', processCurrentPage);
}

async function updateProcessedStats() {
  try {
    const tab = await getActiveTab();
    if (!tab) return;
    const response = await chrome.tabs.sendMessage(tab.id, { action: 'getStats' });
    document.getElementById('totalProcessed').textContent = response && response.totalProcessed > 0
      ? response.totalProcessed.toString()
      : '0';
  } catch {
    // 内容脚本未运行（如 chrome:// 页面）时保留 '-'
  }
}

async function processCurrentPage() {
  try {
    const tab = await getActiveTab();
    if (!tab) return;
    await chrome.tabs.sendMessage(tab.id, { action: 'reprocess' });

    // 批处理走 requestIdleCallback，分两次刷新统计以拿到较新的结果
    setTimeout(() => updateProcessedStats(), 500);
    setTimeout(() => updateProcessedStats(), 1500);

    const originalText = document.getElementById('processNow').textContent;
    flashProcessButton(i18n.getMessage('processingSuccess'), originalText);
  } catch (e) {
    console.error('[Link Handler] Failed to process page:', e);
    flashProcessButton(i18n.getMessage('processingError'));
  }
}

async function initWhitelistToggle(config) {
  try {
    const tab = await getActiveTab();
    if (!tab || !tab.url) return;

    const url = new URL(tab.url);
    const hostname = url.hostname;
    if (!hostname) return;

    const card = document.getElementById('whitelistCard');
    const hostnameEl = document.getElementById('currentSiteHostname');
    const toggle = document.getElementById('whitelistToggle');
    const descEl = document.getElementById('whitelistToggleDesc');

    hostnameEl.textContent = hostname;
    card.hidden = false;

    const matchedDomain = findDomainMatch(hostname, config.whitelist);
    const whitelisted = matchedDomain !== null;
    toggle.checked = whitelisted;
    updateWhitelistIcon(whitelisted);

    if (whitelisted && matchedDomain !== hostname) {
      // 继承自父域名，禁用开关并显示来源
      toggle.disabled = true;
      descEl.textContent = i18n.getMessage('whitelistInheritedDesc', [matchedDomain]);
    } else {
      toggle.disabled = false;
      descEl.textContent = i18n.getMessage('whitelistSiteDesc');
      toggle.addEventListener('change', (e) => handleWhitelistToggle(e, hostname, tab.id));
    }
  } catch (e) {
    console.error('[Link Handler] Failed to init whitelist toggle:', e);
  }
}

function updateWhitelistIcon(whitelisted) {
  const iconWrapper = document.getElementById('whitelistIconWrapper');
  if (iconWrapper) {
    iconWrapper.className = 'toggle-icon-wrapper' + (whitelisted ? ' enabled' : '');
  }
}

async function handleWhitelistToggle(e, hostname, tabId) {
  const addToWhitelist = e.target.checked;
  try {
    const config = await getConfig();
    if (!Array.isArray(config.whitelist)) config.whitelist = [];

    const cleanHostname = hostname.replace(/^www\./, '');

    if (addToWhitelist) {
      if (!config.whitelist.includes(cleanHostname)) {
        config.whitelist.push(cleanHostname);
      }
    } else {
      config.whitelist = config.whitelist.filter(d => d !== cleanHostname);
    }

    const success = await saveConfig(config);
    if (!success) {
      // 保存失败：回滚开关与图标，临时显示错误，不刷新页面（存储中仍是旧状态）
      e.target.checked = !addToWhitelist;
      updateWhitelistIcon(!addToWhitelist);
      const descEl = document.getElementById('whitelistToggleDesc');
      descEl.textContent = i18n.getMessage('savedError');
      setTimeout(() => {
        descEl.textContent = i18n.getMessage('whitelistSiteDesc');
      }, 1500);
      return;
    }
    updateWhitelistIcon(addToWhitelist);

    if (typeof chrome !== 'undefined' && chrome.tabs) {
      try {
        await chrome.tabs.sendMessage(tabId, { action: 'reloadPage' });
      } catch {
        // 内容脚本未运行（如 chrome:// 页面），静默忽略
      }
    }
  } catch (err) {
    console.error('[Link Handler] Failed to toggle whitelist:', err);
    e.target.checked = !addToWhitelist;
    updateWhitelistIcon(!addToWhitelist);
  }
}

init();
