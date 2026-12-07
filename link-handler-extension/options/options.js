// 设置页面逻辑（ES module）
// getConfig/saveConfig/DEFAULT_CONFIG 来自 config.js：它同时是 manifest 注入的
// content script（MV3 不支持模块），须保持 classic，模块直接引用其全局绑定。
import { i18n } from './i18n.js';
import * as RuleModal from './rule-modal.js';

let currentConfig = null;

const searchKeywords = { redirect: '', tracking: '' };
let toastTimer = null;
let saveDebounceTimer = null;

const TIMING = {
  INPUT_ERROR_DURATION: 2000,
  SAVE_DEBOUNCE: 500,
  TOAST_DURATION: 3000,
  TOAST_ERROR_DURATION: 5000
};

const ICONS = {
  edit: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>',
  trash: '<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>'
};

async function saveNow(config, successMessage) {
  const success = await saveConfig(config);
  if (success) {
    showToast(successMessage || i18n.getMessage('savedSuccess'), 'success');
  } else {
    showToast(i18n.getMessage('savedError'), 'error');
  }
  return success;
}

// 防抖保存；定时器触发时读取最新的 currentConfig，不捕获调用时的引用，
// 否则恢复默认/导入整体替换配置对象后，挂起的旧引用保存会把新配置覆盖回去
function debouncedSave() {
  clearTimeout(saveDebounceTimer);
  saveDebounceTimer = setTimeout(() => saveNow(currentConfig), TIMING.SAVE_DEBOUNCE);
}

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

// 同时用于元素内容和属性值，引号也必须转义
function escapeHtml(text) {
  return String(text || '').replace(/[&<>"']/g, char => HTML_ESCAPES[char]);
}

// 标签内部 HTML（不含 .tag 外壳）：拼字符串与写入已创建节点共用同一份结构，
// 避免出现 <span class="tag"><span class="tag">…</span></span> 的双层嵌套
function tagInnerHtml(value) {
  return `<span class="tag-text">${escapeHtml(value)}</span><button type="button" class="tag-remove" aria-label="${i18n.getMessage('removeTag', [escapeHtml(value)])}">×</button>`;
}

function tagHtml(value) {
  return `<span class="tag">${tagInnerHtml(value)}</span>`;
}

function renderAll() {
  renderGlobalSettings();
  Object.keys(searchKeywords).forEach(renderRules);
  renderWhitelist();
}

async function init() {
  currentConfig = await getConfig();

  // 注入弹窗依赖（见 rule-modal.js）
  RuleModal.init({
    getConfig: () => currentConfig,
    renderAll,
    saveNow,
    showToast,
    showInputError,
    tagHtml,
    bindTagInputEvents,
    collectTagValues
  });

  renderAll();
  bindEvents();
}

function renderWhitelist() {
  const whitelist = currentConfig.whitelist || [];
  // 倒序展示，最新添加的域名在前；空态同样使用 <li>
  document.getElementById('whitelistContainer').innerHTML = whitelist.length === 0
    ? `<li class="empty-state">${i18n.getMessage('noWhitelistDomains')}</li>`
    : whitelist.map((domain, index) => `
      <li class="whitelist-item" data-index="${index}">
        <span class="whitelist-domain">${escapeHtml(domain)}${DEFAULT_CONFIG.whitelist.includes(domain) ? builtinBadgeHtml() : ''}</span>
        <button class="btn-icon delete-whitelist" title="${i18n.getMessage('deleteRule')}" aria-label="${i18n.getMessage('deleteRule')}: ${escapeHtml(domain)}">
          ${ICONS.trash}
        </button>
      </li>
    `).reverse().join('');
}

function addWhitelistDomain() {
  const input = document.getElementById('whitelistDomainInput');
  let domain = input.value.trim().toLowerCase();

  if (!domain) {
    showInputError(input);
    showToast(i18n.getMessage('domainRequired'), 'error');
    return;
  }

  if (domain.includes('://')) {
    try {
      domain = new URL(domain).hostname;
    } catch {
      // 解析失败，保持原值交给后续验证
    }
  }

  // 与规则弹窗共用同一份主机名校验（见 config.js）
  if (!isValidHostname(domain)) {
    showInputError(input);
    showToast(i18n.getMessage('domainInvalid'), 'error');
    return;
  }

  if (domain.startsWith('www.')) {
    domain = domain.slice(4);
  }

  if (!currentConfig.whitelist) {
    currentConfig.whitelist = [];
  }

  if (currentConfig.whitelist.includes(domain)) {
    showToast(i18n.getMessage('domainExists'), 'error');
    return;
  }

  currentConfig.whitelist.push(domain);
  input.value = '';
  renderWhitelist();

  debouncedSave();
}

function deleteWhitelistDomain(index) {
  if (!currentConfig.whitelist) return;
  currentConfig.whitelist.splice(index, 1);
  renderWhitelist();

  debouncedSave();
}

function renderGlobalSettings() {
  const global = currentConfig.global;
  for (const key of ['removeTargetSameOrigin', 'enableRedirect', 'enableTracking']) {
    document.getElementById(key).checked = global[key] !== false;
  }

  const params = Array.isArray(global.globalTrackingParams) ? global.globalTrackingParams : [];
  const container = document.getElementById('globalTrackingParamsInput');
  if (container) {
    container.innerHTML = params.map(p => tagHtml(p)).join('') +
      `<input type="text" id="globalTrackingParamsField" placeholder="${i18n.getMessage('globalTrackingParamsPlaceholder')}">`;
    bindTagInputEvents(container);
  }
}

// ---------- 规则列表渲染（重定向/跟踪规则共用一套渲染器） ----------

// 渲染规则列表；buildDetails(rule) 返回详情行片段，type 供委托事件区分类别
function renderRuleList(type, containerId, rules, keyword, buildDetails) {
  const container = document.getElementById(containerId);
  container.innerHTML = '';

  const filteredRules = filterRules(rules, keyword);

  if (filteredRules.length === 0) {
    container.innerHTML = `<div class="empty-state">${keyword ? i18n.getMessage('noSearchResults') : i18n.getMessage('noRules')}</div>`;
    return;
  }

  if (keyword) {
    const statsEl = document.createElement('div');
    statsEl.className = 'search-stats';
    statsEl.textContent = i18n.getMessage('searchResults', [filteredRules.length.toString(), rules.length.toString()]);
    container.appendChild(statsEl);
  }

  // 倒序展示，新添加的规则在上方；index 仍为真实索引
  filteredRules.reverse().forEach(({ rule, index }) => {
    container.appendChild(createRuleCard(type, rule, index, buildDetails));
  });
}

function builtinBadgeHtml() {
  return `<span class="badge-builtin">${i18n.getMessage('builtin')}</span>`;
}

function isBuiltinRule(type, rule) {
  return DEFAULT_CONFIG[`${type}Rules`].some(defaultRule => defaultRule.id === rule.id);
}

function createRuleCard(type, rule, index, buildDetails) {
  const card = document.createElement('article');
  card.className = 'rule-card' + (rule.enabled === false ? ' disabled' : '');
  card.dataset.index = index;
  card.dataset.type = type;

  const ruleTitle = rule.description
    ? `${i18n.getMessage('ruleNumber', (index + 1).toString())} - ${rule.description}`
    : i18n.getMessage('ruleNumber', (index + 1).toString());

  const details = buildDetails(rule);

  card.innerHTML = `
    <div class="rule-card-header">
      <div class="rule-card-title">
        <span class="rule-status ${rule.enabled !== false ? 'enabled' : 'disabled'}"></span>
        <h3>${escapeHtml(ruleTitle)}</h3>
        ${isBuiltinRule(type, rule) ? builtinBadgeHtml() : ''}
      </div>
      <div class="rule-card-actions">
        <label class="rule-toggle-label">
          <input type="checkbox" class="rule-toggle" ${rule.enabled !== false ? 'checked' : ''} aria-label="${escapeHtml(ruleTitle)}">
          <span class="toggle-slider"></span>
        </label>
        <button class="btn-icon edit-rule" title="${i18n.getMessage('editRule')}" aria-label="${i18n.getMessage('editRule')}">
          ${ICONS.edit}
        </button>
        <button class="btn-icon delete-rule" title="${i18n.getMessage('deleteRule')}" aria-label="${i18n.getMessage('deleteRule')}">
          ${ICONS.trash}
        </button>
      </div>
    </div>
    <div class="rule-card-body">
      ${details.length > 0 ? details.join('') : `<span class="rule-detail empty">${i18n.getMessage('noConfig')}</span>`}
    </div>
  `;

  return card;
}

function ruleDetail(labelKey, value) {
  return `<span class="rule-detail"><strong>${i18n.getMessage(labelKey)}:</strong> ${escapeHtml(value)}</span>`;
}

function redirectRuleDetails(rule) {
  return [
    rule.domain && ruleDetail('domain', rule.domain),
    rule.param && ruleDetail('param', rule.param),
    rule.pathPattern && ruleDetail('pathPattern', rule.pathPattern)
  ].filter(Boolean);
}

function trackingRuleDetails(rule) {
  return [
    rule.domain && ruleDetail('domain', rule.domain),
    rule.removeAttributes?.length > 0 && ruleDetail('removeAttributes', rule.removeAttributes.join(', ')),
    rule.cleanUrlParams?.length > 0 && ruleDetail(
      'cleanUrlParamsShort', rule.cleanUrlParams.includes('*') ? '*' : rule.cleanUrlParams.join(', ')
    )
  ].filter(Boolean);
}

function renderRules(type) {
  const buildDetails = type === 'redirect' ? redirectRuleDetails : trackingRuleDetails;
  renderRuleList(type, `${type}Rules`, currentConfig[`${type}Rules`], searchKeywords[type], buildDetails);
}

function filterRules(rules, keyword) {
  const lowerKeyword = keyword.trim().toLowerCase();
  return rules
    .map((rule, index) => ({ rule, index }))
    .filter(({ rule }) => !lowerKeyword ||
      (rule.domain || '').toLowerCase().includes(lowerKeyword) ||
      (rule.description || '').toLowerCase().includes(lowerKeyword));
}

function initTabs() {
  const tabButtons = Array.from(document.querySelectorAll('.tab-btn'));
  const tabPanels = document.querySelectorAll('.tab-panel');

  // 激活指定标签页；setFocus 为 true 时把焦点移到按钮上（键盘导航场景）
  function activateTab(button, setFocus = false) {
    const tabId = button.dataset.tab;
    tabButtons.forEach(btn => {
      btn.classList.remove('active');
      btn.setAttribute('aria-selected', 'false');
      btn.tabIndex = -1;
    });
    tabPanels.forEach(panel => panel.classList.remove('active'));
    button.classList.add('active');
    button.setAttribute('aria-selected', 'true');
    button.tabIndex = 0;
    document.getElementById(`tab-${tabId}`).classList.add('active');
    if (setFocus) button.focus();
    localStorage.setItem('linkHandlerActiveTab', tabId);
  }

  tabButtons.forEach(button => {
    button.addEventListener('click', () => activateTab(button));
  });

  // 键盘导航（WAI-ARIA Tabs 模式：方向键/Home/End，自动激活）
  document.querySelector('.tab-nav').addEventListener('keydown', (e) => {
    const currentIndex = tabButtons.indexOf(document.activeElement);
    if (currentIndex === -1) return;

    let nextIndex = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      nextIndex = (currentIndex + 1) % tabButtons.length;
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      nextIndex = (currentIndex - 1 + tabButtons.length) % tabButtons.length;
    } else if (e.key === 'Home') {
      nextIndex = 0;
    } else if (e.key === 'End') {
      nextIndex = tabButtons.length - 1;
    }
    if (nextIndex === null) return;

    e.preventDefault();
    activateTab(tabButtons[nextIndex], true);
  });

  const savedTab = localStorage.getItem('linkHandlerActiveTab');
  if (savedTab) document.querySelector(`[data-tab="${savedTab}"]`)?.click();
}

function bindEvents() {
  initTabs();

  for (const type of Object.keys(searchKeywords)) {
    document.getElementById(`${type}Search`)?.addEventListener('input', (e) => {
      searchKeywords[type] = e.target.value;
      renderRules(type);
    });
    const addButtonId = `add${type[0].toUpperCase()}${type.slice(1)}Rule`;
    document.getElementById(addButtonId).addEventListener('click', () => RuleModal.open(type));
  }

  document.getElementById('whitelistForm')?.addEventListener('submit', (e) => {
    e.preventDefault();
    addWhitelistDomain();
  });

  for (const id of ['removeTargetSameOrigin', 'enableRedirect', 'enableTracking']) {
    document.getElementById(id).addEventListener('change', autoSaveGlobalSettings);
  }

  document.getElementById('resetSettings').addEventListener('click', resetSettings);

  document.getElementById('exportSettings').addEventListener('click', exportSettings);

  document.getElementById('importSettings').addEventListener('click', () => {
    document.getElementById('importFile').click();
  });
  document.getElementById('importFile').addEventListener('change', importSettings);

  document.addEventListener('click', handleDelegatedClick);
  document.addEventListener('change', handleDelegatedChange);
  document.addEventListener('click', handleTagRemove);
}

// ---------- 标签输入部件（tags-input，全局参数与弹窗共用） ----------

// 标签输入框查找：容器自身可能就是 .tags-input（全局参数），也可能包含多个（弹窗 body）
function findTagInputs(container) {
  return container.matches('.tags-input')
    ? container.querySelectorAll('input')
    : container.querySelectorAll('.tags-input input');
}

function bindTagInputEvents(container) {
  findTagInputs(container).forEach(input => {
    input.addEventListener('keydown', handleTagInput);
  });
}

function handleTagInput(e) {
  if (e.key !== 'Enter' && e.key !== ',') return;

  e.preventDefault();
  const input = e.target;
  const value = input.value.trim();
  if (!value) return;

  const tagsInput = input.closest('.tags-input');
  const tag = document.createElement('span');
  tag.className = 'tag';
  tag.innerHTML = tagInnerHtml(value);
  tagsInput.insertBefore(tag, input);
  input.value = '';
  if (tagsInput.id === 'globalTrackingParamsInput') saveGlobalTrackingParams();
}

function handleTagRemove(e) {
  if (!e.target.closest('.tag-remove')) return;
  const tag = e.target.closest('.tag');
  const tagsInput = tag.closest('.tags-input');
  tag.remove();
  if (tagsInput && tagsInput.id === 'globalTrackingParamsInput') {
    saveGlobalTrackingParams();
  }
}

// 收集标签容器中的所有值，包括输入框里尚未按回车提交的残留文本
function collectTagValues(body, field) {
  const values = [];
  body.querySelectorAll('[data-field="' + field + '"] .tag').forEach(tag => {
    const textSpan = tag.querySelector('.tag-text');
    const value = textSpan ? textSpan.textContent.trim() : tag.childNodes[0].textContent.trim();
    if (value) values.push(value);
  });
  const container = body.querySelector('[data-field="' + field + '"]');
  const pendingInput = container ? container.querySelector('input') : null;
  if (pendingInput && pendingInput.value.trim()) {
    values.push(pendingInput.value.trim());
  }
  return values;
}

// ---------- 委托事件 ----------

// 委托点击（closest 从自身开始向上查找，天然覆盖按钮与其内部）
function handleDelegatedClick(e) {
  const ruleCard = e.target.closest('.rule-card');

  if (e.target.closest('.delete-rule')) {
    if (!ruleCard) return;
    const index = parseInt(ruleCard.dataset.index, 10);
    const type = ruleCard.dataset.type;

    currentConfig[`${type}Rules`].splice(index, 1);
    renderRules(type);
    debouncedSave();
  }

  if (e.target.closest('.edit-rule')) {
    if (!ruleCard) return;
    const index = parseInt(ruleCard.dataset.index, 10);
    RuleModal.open(ruleCard.dataset.type, index);
  }

  if (e.target.closest('.delete-whitelist')) {
    const whitelistItem = e.target.closest('.whitelist-item');
    if (whitelistItem) {
      const index = parseInt(whitelistItem.dataset.index, 10);
      deleteWhitelistDomain(index);
    }
  }
}

function handleDelegatedChange(e) {
  const ruleCard = e.target.closest('.rule-card');
  if (!ruleCard) return;

  const index = parseInt(ruleCard.dataset.index, 10);
  const type = ruleCard.dataset.type;

  if (e.target.classList.contains('rule-toggle')) {
    currentConfig[`${type}Rules`][index].enabled = e.target.checked;
    ruleCard.classList.toggle('disabled', !e.target.checked);
    debouncedSave();
  }
}

// ---------- 全局设置 ----------

function autoSaveGlobalSettings() {
  // 用 spread 保留 globalTrackingParams 等 UI 未覆盖的字段，
  // 否则重建对象会把这些字段擦掉
  currentConfig.global = {
    ...currentConfig.global,
    removeTargetSameOrigin: document.getElementById('removeTargetSameOrigin').checked,
    enableRedirect: document.getElementById('enableRedirect').checked,
    enableTracking: document.getElementById('enableTracking').checked
  };

  debouncedSave();
}

function saveGlobalTrackingParams() {
  const values = collectTagValues(document.getElementById('tab-tracking'), 'globalTrackingParams');
  currentConfig.global = { ...currentConfig.global, globalTrackingParams: values };
  debouncedSave();
}

// ---------- 恢复默认 / 导入 / 导出 ----------

async function resetSettings() {
  if (!confirm(i18n.getMessage('resetConfirm'))) return;

  // 丢弃挂起的防抖保存，否则旧配置会在重置完成后被写回
  clearTimeout(saveDebounceTimer);
  const nextConfig = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  const success = await saveNow(nextConfig, i18n.getMessage('resetSettings'));
  if (success) {
    currentConfig = nextConfig;
    renderAll();
  }
}

function exportSettings() {
  const dataStr = JSON.stringify(currentConfig, null, 2);
  const blob = new Blob([dataStr], { type: 'application/json' });
  const url = URL.createObjectURL(blob);

  const a = document.createElement('a');
  a.href = url;
  a.download = `link-handler-config-${new Date().toISOString().split('T')[0]}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);

  showToast(i18n.getMessage('exportSettings'), 'success');
}

function importSettings(e) {
  const file = e.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = async (event) => {
    try {
      const imported = JSON.parse(event.target.result);

      if (!validateConfigStructure(imported)) {
        throw new Error(i18n.getMessage('importError'));
      }

      // 丢弃挂起的防抖保存，否则旧配置会在导入完成后被写回
      clearTimeout(saveDebounceTimer);
      const success = await saveNow(imported, i18n.getMessage('importSettings'));
      if (success) {
        currentConfig = imported;
        renderAll();
      }
    } catch (err) {
      showToast(i18n.getMessage('importError') + ': ' + err.message, 'error');
    }
  };
  reader.readAsText(file);

  e.target.value = '';
}

// ---------- 通用 UI 反馈 ----------

function showInputError(input) {
  input.style.borderColor = 'var(--accent-coral)';
  input.style.boxShadow = '0 0 0 3px rgba(255, 107, 107, 0.2)';
  input.focus();
  setTimeout(() => {
    input.style.borderColor = '';
    input.style.boxShadow = '';
  }, TIMING.INPUT_ERROR_DURATION);
}

function showToast(message, type = 'success') {
  const toast = document.getElementById('toast');
  // 错误提示需要屏幕阅读器立即打断播报，普通提示排队播报
  toast.setAttribute('aria-live', type === 'error' ? 'assertive' : 'polite');
  toast.textContent = message;
  toast.className = 'toast show ' + type;

  clearTimeout(toastTimer);
  const duration = type === 'error' ? TIMING.TOAST_ERROR_DURATION : TIMING.TOAST_DURATION;
  toastTimer = setTimeout(() => {
    toast.classList.remove('show');
  }, duration);
}

// 模块 defer 语义，DOM 已就绪，直接启动
init();
