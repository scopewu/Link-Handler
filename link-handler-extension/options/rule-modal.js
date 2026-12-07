// 规则编辑弹窗（设置页，ES module）
// 打开/关闭/键盘交互/表单确认；依赖由 options.js 调用 init(deps) 注入，避免双向耦合。
import { i18n } from './i18n.js';

// 依赖：{ getConfig, renderAll, saveNow, showToast, showInputError, tagHtml,
//       bindTagInputEvents, collectTagValues }
let deps = null;

let currentModalType = null;
let currentEditIndex = null; // 当前编辑的规则索引，null 表示添加新模式
let modalTriggerEl = null; // 打开弹窗的触发元素，关闭弹窗后归还焦点

function init(context) {
  deps = context;

  document.getElementById('closeRuleModal').addEventListener('click', close);
  document.getElementById('cancelRuleModal').addEventListener('click', close);
  document.getElementById('confirmRuleModal').addEventListener('click', confirm);
  // 点击遮罩关闭（事件目标是遮罩自身时）
  document.getElementById('ruleModal').addEventListener('click', (e) => {
    if (e.target.id === 'ruleModal') close();
  });
}

function textField(id, labelKey, placeholderKey, fullWidth = false) {
  return `<div class="form-group${fullWidth ? ' full-width' : ''}">
    <label for="${id}">${i18n.getMessage(labelKey)}</label>
    <input type="text" id="${id}" placeholder="${i18n.getMessage(placeholderKey)}">
  </div>`;
}

function tagField(inputId, field, labelKey, values) {
  return `<div class="form-row">
    <div class="form-group full-width">
      <label for="${inputId}">${i18n.getMessage(labelKey)}</label>
      <div class="tags-input" data-field="${field}">
        ${values.map(value => deps.tagHtml(value)).join('')}
        <input type="text" id="${inputId}" placeholder="${i18n.getMessage('attrsPlaceholder')}">
      </div>
    </div>
  </div>`;
}

// type: 'redirect' | 'tracking'；editIndex 为 null 表示添加新规则
function open(type, editIndex = null) {
  currentModalType = type;
  currentEditIndex = editIndex;
  modalTriggerEl = document.activeElement;
  const modal = document.getElementById('ruleModal');
  const body = document.getElementById('ruleModalBody');
  const isEdit = editIndex !== null;
  const rule = isEdit ? deps.getConfig()[`${type}Rules`][editIndex] : null;

  document.getElementById('ruleModalTitle').textContent = i18n.getMessage(isEdit ? 'editRule' : 'addRule');
  document.getElementById('confirmRuleModal').textContent = i18n.getMessage(isEdit ? 'save' : 'addRule');

  const domain = textField('modalRuleDomain', 'domain', 'domainPlaceholder');
  const secondField = type === 'redirect'
    ? textField('modalRuleParam', 'param', 'paramPlaceholder')
    : textField('modalRuleDesc', 'description', 'descPlaceholder');
  const specificFields = type === 'redirect'
    ? `<div class="form-row">${textField('modalRulePathPattern', 'pathPattern', 'pathPatternPlaceholder', true)}</div>
       <div class="form-row">${textField('modalRuleDesc', 'description', 'descPlaceholder', true)}</div>`
    : tagField('modalRemoveAttrsInput', 'modalRemoveAttributes', 'removeAttributes', rule?.removeAttributes || []) +
      tagField('modalCleanUrlParamsInput', 'modalCleanUrlParams', 'cleanUrlParams', rule?.cleanUrlParams || []);

  body.innerHTML = `<div class="modal-form">
    <div class="form-row">
      <div class="form-group full-width checkbox-group">
        <label class="checkbox-label">
          <input type="checkbox" id="modalRuleEnabled" ${!isEdit || (rule && rule.enabled !== false) ? 'checked' : ''}>
          <span>${i18n.getMessage('enabled')}</span>
        </label>
      </div>
    </div>
    <div class="form-row">${domain}${secondField}</div>
    ${specificFields}
  </div>`;

  // 通过 DOM 属性填充编辑值，避免规则字段中的引号造成属性注入
  for (const [selector, key, fallback] of [
    ['#modalRuleDomain', 'domain', ''],
    ['#modalRuleParam', 'param', 'target'],
    ['#modalRulePathPattern', 'pathPattern', ''],
    ['#modalRuleDesc', 'description', '']
  ]) {
    const input = body.querySelector(selector);
    if (input) input.value = rule ? (rule[key] || '') : fallback;
  }

  modal.classList.add('show');
  document.addEventListener('keydown', handleKeydown, true);
  if (type === 'tracking') deps.bindTagInputEvents(body);
  body.querySelector('input[type="text"]')?.focus();
}

function close() {
  // 弹窗 body 每次 open 都重建，监听器随旧节点一起丢弃，无需逐个解绑
  document.removeEventListener('keydown', handleKeydown, true);

  document.getElementById('ruleModal').classList.remove('show');
  currentModalType = null;
  currentEditIndex = null;

  // 焦点归还触发元素（触发元素可能已因列表重渲染被销毁，需先确认存在）
  if (modalTriggerEl && document.contains(modalTriggerEl)) {
    modalTriggerEl.focus();
  }
  modalTriggerEl = null;
}

// 弹窗键盘交互：Esc 关闭，Tab 键把焦点循环限制在弹窗内（焦点陷阱）
function handleKeydown(e) {
  if (e.key === 'Escape') {
    e.preventDefault();
    close();
    return;
  }
  if (e.key !== 'Tab') return;

  const modal = document.getElementById('ruleModal');
  const focusable = Array.from(modal.querySelectorAll('button, input'))
    .filter(el => !el.disabled);
  if (focusable.length === 0) return;

  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const activeOutside = !modal.contains(document.activeElement);
  if (e.shiftKey && (document.activeElement === first || activeOutside)) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && (document.activeElement === last || activeOutside)) {
    e.preventDefault();
    first.focus();
  }
}

function fail(input, messageKey) {
  deps.showInputError(input);
  deps.showToast(i18n.getMessage(messageKey), 'error');
}

async function confirm() {
  const body = document.getElementById('ruleModalBody');
  const confirmBtn = document.getElementById('confirmRuleModal');
  if (confirmBtn.disabled) return;

  const modalType = currentModalType;
  if (modalType !== 'redirect' && modalType !== 'tracking') return;
  const config = deps.getConfig();
  const rulesKey = `${modalType}Rules`;
  const rules = config[rulesKey];
  const previousRules = rules.slice();
  const enabled = body.querySelector('#modalRuleEnabled').checked;
  const isEdit = currentEditIndex !== null;
  const domainInput = body.querySelector('#modalRuleDomain');
  const domain = domainInput.value.trim().toLowerCase();
  const description = body.querySelector('#modalRuleDesc').value.trim();

  if (!domain) {
    fail(domainInput, 'domainRequired');
    return;
  }
  if (!isValidHostname(domain)) {
    fail(domainInput, 'domainInvalid');
    return;
  }

  let ruleData;
  if (modalType === 'redirect') {
    const paramInput = body.querySelector('#modalRuleParam');
    const pathInput = body.querySelector('#modalRulePathPattern');
    const param = paramInput.value.trim();
    const pathPattern = pathInput.value.trim();
    if (!param) {
      fail(paramInput, 'paramRequired');
      return;
    }
    if (pathPattern && !pathPattern.startsWith('/')) {
      fail(pathInput, 'pathPatternInvalid');
      return;
    }

    // 以旧规则为基础展开，保留 UI 未覆盖的字段
    ruleData = {
      ...(isEdit ? rules[currentEditIndex] : {}),
      id: isEdit ? rules[currentEditIndex].id : createRuleId(modalType),
      domain,
      param,
      enabled,
      description
    };
    if (pathPattern) ruleData.pathPattern = pathPattern;
    else delete ruleData.pathPattern;
  } else {
    const removeAttributes = deps.collectTagValues(body, 'modalRemoveAttributes');
    const cleanUrlParams = deps.collectTagValues(body, 'modalCleanUrlParams');
    if (!removeAttributes.every(isValidAttributeName)) {
      fail(body.querySelector('#modalRemoveAttrsInput'), 'attributeInvalid');
      return;
    }

    ruleData = {
      ...(isEdit ? rules[currentEditIndex] : {}),
      id: isEdit ? rules[currentEditIndex].id : createRuleId(modalType),
      domain,
      enabled,
      description,
      removeAttributes,
      cleanUrlParams
    };
  }

  if (isEdit) rules[currentEditIndex] = ruleData;
  else rules.push(ruleData);

  confirmBtn.disabled = true;
  let success = false;
  try {
    success = await deps.saveNow(config);
  } finally {
    if (!success) config[rulesKey] = previousRules;
    confirmBtn.disabled = false;
  }

  if (!success) return;
  // 先刷新再关闭：刷新会销毁触发元素，close() 已安全处理焦点归还
  deps.renderAll();
  close();
}

export { init, open };
