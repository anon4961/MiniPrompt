/**
 * Mini Prompt - UI 컨트롤러
 */

import { getContext } from './context.js';
import {
    EXTENSION_DISPLAY_NAME,
    LOG_PREFIX,
    LOG_PREFIX_DEV,
    POSITION_LABELS,
    MAX_INJECTION_VALUE,
    FONT_RANGE, MAX_BUDGET, clampSetting,
    DEFAULT_SLOT,
    injectionNumber,
    TAG_FILTER_ALL,
    TAG_FILTER_UNTAGGED,
    UNTAGGED_LABEL,
    createEmptySlot,
} from './constants.js';
import { backupStats, exportBackup, restoreBackup, saveRestoredSettings } from './backup.js';
import { openRoomControls } from './chat-controls.js';
import { DRAWER_HTML, POPUP_HTML } from './templates.js';
import {
    getSettings,
    save,
    getScopeTargets,
    getAllSets,
    getSet,
    addSet,
    updateSet,
    deleteSet,
    addSlot,
    updateSlot,
    deleteSlot,
    reorderSlots,
    bindSet,
    unbindSet,
    getSetUsage,
    findOrphanedBindings,
    removeOrphanedBindings,
    purgeAllData,
    getAllTags,
    addTag,
    renameTag,
    deleteTag,
    getTagUsageCount,
    toggleSetTag,
} from './storage.js';
import { previewText, countSlots } from './macros.js';
import { getActivePlan, getPreviewMessages } from './injection.js';
import { clearHistory, getHistory, onHistoryChange } from './history.js';
import {
    exportSet,
    downloadAsFile,
    makeExportFilename,
    parseImportJson,
    importSet,
    checkImportConflict,
} from './import-export.js';
import { escapeHtml, historyHtml, renderBindings, renderSummary, scheduleBudget, updateWand, previewHtml } from './views.js';
import { filterSets, searchAll, FIELD_LABELS } from './search.js';

// UI 상태
const uiState = {
    currentMainTab: 'apply',   // 'apply' | 'manage'
    currentSetId: null,        // 관리 탭에서 선택된 세트 ID
    popupInstance: null,
    // 필터/검색 (팝업 세션 동안 유지)
    applyTagFilter: TAG_FILTER_ALL,
    applyNameQuery: '',
    manageTagFilter: TAG_FILTER_ALL,
    searchQuery: '',
    searchOpts: { names: true, content: true, notes: true },
};

let _sortableInstance = null;
let _searchDebounceTimer = null;
let _applySearchDebounceTimer = null;

// ===== 유틸 =====

function toast(message, severity = 'info') {
    try {
        if (typeof toastr !== 'undefined' && toastr[severity]) {
            toastr[severity](message, EXTENSION_DISPLAY_NAME, { escapeHtml: true });
            return;
        }
    } catch (e) { /* fall through */ }
    console.log(`${LOG_PREFIX} ${message}`);
}

async function confirmDialog(message, title = EXTENSION_DISPLAY_NAME) {
    try {
        const ctx = getContext();
        if (ctx?.Popup?.show?.confirm) {
            const result = await ctx.Popup.show.confirm(title, message);
            return result === (ctx.POPUP_RESULT?.AFFIRMATIVE ?? 1) || result === true;
        }
    } catch (e) { /* fall through */ }
    return window.confirm(typeof message === 'string' ? message.replace(/<[^>]+>/g, '') : String(message));
}

async function inputDialog(message, defaultValue = '', title = EXTENSION_DISPLAY_NAME) {
    try {
        const ctx = getContext();
        if (ctx?.Popup?.show?.input) {
            return await ctx.Popup.show.input(title, message, defaultValue);
        }
    } catch (e) { /* fall through */ }
    return window.prompt(message, defaultValue);
}

async function textDialog(html, title = EXTENSION_DISPLAY_NAME) {
    try {
        const ctx = getContext();
        if (ctx?.Popup?.show?.text) {
            return await ctx.Popup.show.text(title, html);
        }
    } catch (e) { /* fall through */ }
    window.alert(typeof html === 'string' ? html.replace(/<[^>]+>/g, '') : String(html));
    return null;
}

// ===== 태그 필터 / 칩 =====

/**
 * 태그 필터 드롭다운 채우기
 * @param {string} selectId
 * @param {string} currentValue
 */
function populateTagFilter(selectId, currentValue) {
    const select = document.getElementById(selectId);
    if (!select) return;

    const tags = getAllTags();
    const sets = getAllSets();
    let untaggedCount = 0;
    const counts = new Map();
    for (const set of sets) {
        if (!set.tags.length) untaggedCount++;
        for (const tag of set.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }

    const opts = [
        `<option value="">태그 분류별 세트 보기 • 전체(${sets.length})</option>`,
    ];
    for (const t of tags) {
        const cnt = counts.get(t) ?? 0;
        opts.push(`<option value="${escapeHtml(t)}">${escapeHtml(t)} (${cnt})</option>`);
    }
    if (untaggedCount > 0) {
        opts.push(`<option data-untagged value="">${UNTAGGED_LABEL} (${untaggedCount})</option>`);
    }
    select.innerHTML = opts.join('');

    // 현재 값이 유효하지 않으면 전체로 되돌림
    const valid = [TAG_FILTER_ALL, ...tags];
    if (untaggedCount) valid.push(TAG_FILTER_UNTAGGED);
    select.selectedIndex = Math.max(0, valid.indexOf(currentValue));
    return valid[select.selectedIndex];
}

function selectedTagFilter(select) {
    if (select.selectedIndex <= 0) return TAG_FILTER_ALL;
    return select.selectedOptions[0].hasAttribute('data-untagged') ? TAG_FILTER_UNTAGGED : select.value;
}

/**
 * 태그 칩 HTML
 */
function renderTagChips(tags) {
    if (!Array.isArray(tags) || tags.length === 0) {
        return `<span class="mcp-tag-empty">${UNTAGGED_LABEL}</span>`;
    }
    return tags.map(t => `<span class="mcp-tag-chip">${escapeHtml(t)}</span>`).join('');
}

// ===== 활성 세트 요약 =====

function renderActiveSummary() {
    renderSummary(getActivePlan());
}

function renderApplyTable(plan = getActivePlan()) {
    const all = getAllSets();
    const visible = filterSets(all, uiState.applyTagFilter, uiState.applyNameQuery);
    renderBindings(plan, visible, all.length > 0);
}

// ===== 탭 2: 세트 관리 =====

function refreshSetSelect() {
    const select = document.getElementById('mcp-set-select');
    if (!select) return;

    const all = getAllSets();
    const sets = filterSets(all, uiState.manageTagFilter, '')
        .sort((a, b) => a.name.localeCompare(b.name));

    select.innerHTML = '';
    if (sets.length === 0) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = all.length === 0 ? '(세트 없음)' : '(이 태그에 세트 없음)';
        select.appendChild(opt);
        select.disabled = true;
        uiState.currentSetId = null;
    } else {
        select.disabled = false;
        for (const s of sets) {
            const opt = document.createElement('option');
            opt.value = s.id;
            const noteMark = s.note ? ' 📝' : '';
            opt.textContent = `${s.name}${noteMark}`;
            select.appendChild(opt);
        }
        if (!uiState.currentSetId || !sets.some(s => s.id === uiState.currentSetId)) {
            uiState.currentSetId = sets[0].id;
        }
        select.value = uiState.currentSetId;
    }
}

/**
 * 현재 세트의 태그 칩 + 메모 입력란 갱신
 */
function refreshSetTagsAndNote() {
    const tagsEl = document.getElementById('mcp-set-tags');
    const noteEl = document.getElementById('mcp-set-note');
    const editBtn = document.getElementById('mcp-set-tags-edit');

    const set = uiState.currentSetId ? getSet(uiState.currentSetId) : null;

    if (!set) {
        if (tagsEl) tagsEl.innerHTML = '<span class="mcp-tag-empty">—</span>';
        if (noteEl) {
            noteEl.value = '';
            noteEl.disabled = true;
        }
        if (editBtn) editBtn.disabled = true;
        return;
    }

    if (tagsEl) tagsEl.innerHTML = renderTagChips(set.tags);
    if (noteEl) {
        noteEl.disabled = false;
        // 사용자가 입력 중이면 덮어쓰지 않음
        if (document.activeElement !== noteEl) {
            noteEl.value = set.note || '';
        }
    }
    if (editBtn) editBtn.disabled = false;
}

function usageLabels(usage) {
    const parts = [];
    if (usage.globalCount) parts.push('전역');
    if (usage.presetCount) parts.push(`프리셋 ${usage.presetCount}개`);
    if (usage.charCount) parts.push(`캐릭터·그룹 ${usage.charCount}개`);
    if (usage.chatCount) parts.push(`채팅방 ${usage.chatCount}개`);
    return parts.join(' · ');
}

function refreshSetMeta() {
    const usage = document.getElementById('mcp-set-usage-info');
    if (usage) {
        usage.textContent = uiState.currentSetId
            ? usageLabels(getSetUsage(uiState.currentSetId)) || '적용된 곳 없음'
            : '';
    }
    scheduleTokenCounts();
}

// 빠르게 입력하거나 세트를 전환하면 예전 토큰 조회 결과는 버린다.
let tokenTimer;
let tokenRevision = 0;

function scheduleTokenCounts(delay = 0) {
    clearTimeout(tokenTimer);
    const revision = ++tokenRevision;
    const info = document.getElementById('mcp-set-token-info');
    if (!info) return;
    info.textContent = '';
    if (!uiState.currentSetId || !getSettings().ui.showTokenCount) return;
    tokenTimer = setTimeout(async () => {
        const ctx = getContext();
        const cards = Array.from(document.querySelectorAll('#mcp-slot-list .mcp-slot-card'));
        const current = () => revision === tokenRevision && info.isConnected;
        const texts = cards.map(card => previewText(card.querySelector('.mcp-slot-content').value, ctx));
        const results = await countSlots(texts, ctx, current);
        if (!current()) return;
        let total = 0;
        cards.forEach((card, i) => {
            card.querySelector('.mcp-slot-token-info').textContent = `약 ${results[i]} 토큰`;
            if (card.querySelector('.mcp-slot-enabled').checked) total += results[i];
        });
        info.textContent = `활성 슬롯 합계 · 약 ${total} 토큰`;
    }, delay);
}

/** Gemini와 Claude는 배열 맨 앞에 이어진 System만 시스템 지시로 받는다. */
function breaksSystemBlock({ position, role }) {
    return position !== 'in_chat' && role !== 'system';
}

function positionHint(position) {
    if (position === 'in_chat') return 'Depth 0은 맨 끝입니다. 같은 깊이의 Mini Prompt 조각은 Order가 작을수록 앞에 옵니다. 기본값은 100입니다.';
    const side = position === 'before_main' ? '앞' : '뒤';
    return `프리셋의 Main Prompt ${side}에 넣습니다. Main Prompt를 옮기면 이 조각도 따라갑니다.`;
}

const roleHint = 'Gemini와 Claude에서 시스템 지시를 사용할 때는 System을 권장합니다. User나 Assistant를 넣으면 그 뒤의 캐릭터 설명과 월드 인포가 일반 대화로 처리될 수 있습니다.';

function renderSlotCard(slot, showNotes) {
    const isInChat = slot.position === 'in_chat';
    const cardCls = slot.enabled ? 'mcp-slot-card' : 'mcp-slot-card mcp-slot-disabled';

    return `
<div class="${cardCls}" data-slot-id="${escapeHtml(slot.id)}">
    <div class="mcp-slot-header">
        <div class="mcp-slot-handle" title="드래그하여 순서 변경">
            <i class="fa-solid fa-grip-vertical"></i>
        </div>
        <label class="checkbox_label mcp-slot-toggle" title="이 슬롯 활성/비활성">
            <input type="checkbox" class="mcp-slot-enabled" ${slot.enabled ? 'checked' : ''}>
        </label>
        <input type="text" class="text_pole mcp-slot-label" value="${escapeHtml(slot.label || '')}" placeholder="슬롯 이름">
        <button type="button" class="menu_button mcp-icon-btn mcp-slot-delete" title="슬롯 삭제">
            <i class="fa-solid fa-trash"></i>
        </button>
    </div>
    <div class="mcp-slot-body">
        <div class="mcp-slot-options">
            <div class="mcp-slot-radio-group">
                <label class="mcp-slot-radio">
                    <input type="radio" name="mcp-pos-${escapeHtml(slot.id)}" class="mcp-slot-position" value="before_main" ${slot.position === 'before_main' ? 'checked' : ''}>
                    <span>${escapeHtml(POSITION_LABELS.before_main)}</span>
                </label>
                <label class="mcp-slot-radio">
                    <input type="radio" name="mcp-pos-${escapeHtml(slot.id)}" class="mcp-slot-position" value="after_main" ${slot.position === 'after_main' ? 'checked' : ''}>
                    <span>${escapeHtml(POSITION_LABELS.after_main)}</span>
                </label>
                <label class="mcp-slot-radio">
                    <input type="radio" name="mcp-pos-${escapeHtml(slot.id)}" class="mcp-slot-position" value="in_chat" ${slot.position === 'in_chat' ? 'checked' : ''}>
                    <span>${escapeHtml(POSITION_LABELS.in_chat)}</span>
                </label>
                <div class="mcp-injection-fields">
                    <label>Depth
                        <input type="number" class="text_pole mcp-slot-depth" min="0" max="${MAX_INJECTION_VALUE}" step="1" value="${slot.depth}" ${isInChat ? '' : 'disabled'}>
                    </label>
                    <label>Order
                        <input type="number" class="text_pole mcp-slot-order" min="0" max="${MAX_INJECTION_VALUE}" step="1" value="${slot.order}" ${isInChat ? '' : 'disabled'}>
                    </label>
                    <label>역할
                        <select class="text_pole mcp-slot-role">
                            <option value="system" ${slot.role === 'system' ? 'selected' : ''}>System</option>
                            <option value="user" ${slot.role === 'user' ? 'selected' : ''}>User</option>
                            <option value="assistant" ${slot.role === 'assistant' ? 'selected' : ''}>Assistant</option>
                        </select>
                    </label>
                </div>
                <small class="mcp-order-hint">${positionHint(slot.position)}</small>
                <small class="mcp-role-hint" ${breaksSystemBlock(slot) ? '' : 'hidden'}><i class="fa-solid fa-triangle-exclamation"></i> <span>${roleHint}</span></small>
            </div>
        </div>
        <textarea class="text_pole mcp-slot-content" rows="4" placeholder="여기에 주입할 프롬프트를 입력하세요. {{char}}, {{user}} 등 매크로 사용 가능"></textarea>
        ${showNotes ? `
        <div class="mcp-slot-note-row">
            <i class="fa-solid fa-note-sticky mcp-slot-note-icon" title="메모 (주입되지 않음)"></i>
            <input type="text" class="text_pole mcp-slot-note" value="${escapeHtml(slot.note || '')}" placeholder="메모 — 어떤 경우에 쓰는지 (주입 안 됨)">
        </div>` : ''}
        <div class="mcp-slot-footer">
            <span class="mcp-slot-token-info"></span>
        </div>
    </div>
</div>`;
}

function refreshSlotList() {
    const listEl = document.getElementById('mcp-slot-list');
    if (!listEl) return;

    if (!uiState.currentSetId) {
        listEl.innerHTML = '<div class="mcp-empty-msg">세트를 선택하거나 추가하세요.</div>';
        destroySortable();
        return;
    }

    const set = getSet(uiState.currentSetId);
    if (!set || !Array.isArray(set.slots) || set.slots.length === 0) {
        listEl.innerHTML = '<div class="mcp-empty-msg">슬롯이 없습니다. "슬롯 추가" 버튼을 눌러 시작하세요.</div>';
        destroySortable();
        return;
    }

    const showNotes = getSettings().ui.showSlotNotes;
    listEl.innerHTML = set.slots.map(slot => renderSlotCard(slot, showNotes)).join('');
    bindSlotCardEvents(set.slots);
    setupSortable(listEl);
}

function bindSlotCardEvents(slots) {
    const listEl = document.getElementById('mcp-slot-list');
    if (!listEl) return;

    listEl.querySelectorAll('.mcp-slot-card').forEach((card, index) => {
        const slotId = card.getAttribute('data-slot-id');
        if (!slotId) return;

        const enabledInput = card.querySelector('.mcp-slot-enabled');
        if (enabledInput) {
            enabledInput.addEventListener('change', () => {
                handleSlotUpdate(slotId, { enabled: enabledInput.checked });
                card.classList.toggle('mcp-slot-disabled', !enabledInput.checked);
                refreshSetMeta();
                renderActiveSummary();
            });
        }

        const labelInput = card.querySelector('.mcp-slot-label');
        if (labelInput) {
            labelInput.addEventListener('input', () => {
                handleSlotUpdate(slotId, { label: labelInput.value });
                renderActiveSummary();
            });
        }

        const roleSelect = card.querySelector('.mcp-slot-role');
        const updateRoleHint = () => {
            const position = card.querySelector('.mcp-slot-position:checked')?.value;
            const hint = card.querySelector('.mcp-role-hint');
            hint.hidden = !breaksSystemBlock({ position, role: roleSelect.value });
        };
        if (roleSelect) {
            roleSelect.addEventListener('change', () => {
                handleSlotUpdate(slotId, { role: roleSelect.value });
                updateRoleHint();
            });
        }

        const posRadios = card.querySelectorAll('.mcp-slot-position');
        const depthInput = card.querySelector('.mcp-slot-depth');
        const orderInput = card.querySelector('.mcp-slot-order');
        posRadios.forEach(radio => {
            radio.addEventListener('change', () => {
                if (!radio.checked) return;
                handleSlotUpdate(slotId, { position: radio.value });
                const disabled = radio.value !== 'in_chat';
                depthInput.disabled = orderInput.disabled = disabled;
                card.querySelector('.mcp-order-hint').textContent = positionHint(radio.value);
                updateRoleHint();
            });
        });

        for (const [field, input] of [['depth', depthInput], ['order', orderInput]]) {
            const persist = () => {
                const value = injectionNumber(input.value, DEFAULT_SLOT[field]);
                handleSlotUpdate(slotId, { [field]: value });
                return value;
            };
            input.addEventListener('input', persist);
            input.addEventListener('change', () => { input.value = persist(); });
        }

        const contentArea = card.querySelector('.mcp-slot-content');
        // HTML 파서는 textarea 여는 태그 뒤의 첫 줄바꿈을 생략한다.
        contentArea.value = slots[index].content;
        let hasContent = !!contentArea.value.trim();
        contentArea.addEventListener('input', () => {
            handleSlotUpdate(slotId, { content: contentArea.value });
            const next = !!contentArea.value.trim();
            if (hasContent !== next) renderActiveSummary();
            else if (enabledInput?.checked) scheduleBudget(null, 350);
            hasContent = next;
            scheduleTokenCounts(300);
        });

        const noteInput = card.querySelector('.mcp-slot-note');
        if (noteInput) {
            noteInput.addEventListener('input', () => {
                handleSlotUpdate(slotId, { note: noteInput.value });
            });
        }

        const deleteBtn = card.querySelector('.mcp-slot-delete');
        if (deleteBtn) {
            deleteBtn.addEventListener('click', () => handleSlotDelete(slotId));
        }
    });
}

function handleSlotUpdate(slotId, updates) {
    if (!uiState.currentSetId) return;
    updateSlot(uiState.currentSetId, slotId, updates);
    if ('label' in updates || 'content' in updates || 'note' in updates) scheduleSearch();
}

async function handleSlotDelete(slotId) {
    if (!uiState.currentSetId) return;

    const settings = getSettings();
    if (settings.ui?.confirmBeforeDelete) {
        const ok = await confirmDialog('이 슬롯을 삭제하시겠습니까?');
        if (!ok) return;
    }
    deleteSlot(uiState.currentSetId, slotId);
    renderSearchResults();
    refreshSlotList();
    refreshSetMeta();
    renderActiveSummary();
    toast('슬롯이 삭제되었습니다', 'success');
}

// ===== Sortable (jQuery UI) =====

function setupSortable(listEl) {
    destroySortable();
    if (typeof $ === 'undefined' || typeof $.fn?.sortable !== 'function') {
        return;
    }
    try {
        const $list = $(listEl);
        $list.sortable({
            handle: '.mcp-slot-handle',
            axis: 'y',
            tolerance: 'pointer',
            placeholder: 'mcp-sortable-placeholder',
            // 복제본의 라디오가 같은 이름이면 원본의 선택이 풀린다.
            helper: (_event, card) => {
                const clone = card.clone();
                clone.find('[name]').removeAttr('name');
                return clone;
            },
            forcePlaceholderSize: true,
            cursor: 'grabbing',
            opacity: 0.7,
            update: function () {
                try {
                    const cards = listEl.querySelectorAll('.mcp-slot-card');
                    const newOrder = Array.from(cards).map(c => c.getAttribute('data-slot-id')).filter(Boolean);
                    if (uiState.currentSetId) {
                        reorderSlots(uiState.currentSetId, newOrder);
                        renderActiveSummary();
                    }
                } catch (e) {
                    console.error(`${LOG_PREFIX_DEV} sortable update 오류:`, e);
                }
            },
        });
        _sortableInstance = $list;
    } catch (e) {
        console.warn(`${LOG_PREFIX_DEV} jQuery UI sortable 초기화 실패:`, e);
    }
}

function destroySortable() {
    if (_sortableInstance) {
        try {
            if (_sortableInstance.sortable && typeof _sortableInstance.sortable === 'function') {
                _sortableInstance.sortable('destroy');
            }
        } catch (e) { /* ignore */ }
        _sortableInstance = null;
    }
}

// ===== 팝업 갱신 =====

function refreshApplyTab(plan = getActivePlan()) {
    uiState.applyTagFilter = populateTagFilter('mcp-apply-tag-filter', uiState.applyTagFilter) || TAG_FILTER_ALL;
    renderApplyTable(plan);
}

function refreshManageTab() {
    uiState.manageTagFilter = populateTagFilter('mcp-manage-tag-filter', uiState.manageTagFilter) || TAG_FILTER_ALL;
    refreshSetSelect();
    refreshSetTagsAndNote();
    refreshSetMeta();
    refreshSlotList();
    renderSearchResults();
}

function refreshPopup() {
    const plan = getActivePlan();
    renderSummary(plan);
    if (uiState.currentMainTab === 'apply') {
        refreshApplyTab(plan);
    } else {
        refreshManageTab();
    }
}

// ===== 검색 결과 =====

/**
 * 스니펫을 하이라이트 포함 HTML로
 */
function renderSnippet(sn) {
    if (!sn) return '';
    return `${escapeHtml(sn.before)}<mark class="mcp-search-hit">${escapeHtml(sn.match)}</mark>${escapeHtml(sn.after)}`;
}

function scheduleSearch() {
    clearTimeout(_searchDebounceTimer);
    if (uiState.searchQuery.trim()) _searchDebounceTimer = setTimeout(renderSearchResults, 200);
}

function renderSearchResults() {
    clearTimeout(_searchDebounceTimer);
    const box = document.getElementById('mcp-search-results');
    if (!box) return;

    const q = uiState.searchQuery.trim();
    if (!q) {
        box.style.display = 'none';
        box.innerHTML = '';
        return;
    }

    const { results, truncated } = searchAll(getAllSets(), q, {
        searchNames: uiState.searchOpts.names,
        searchContent: uiState.searchOpts.content,
        searchNotes: uiState.searchOpts.notes,
        tagFilter: uiState.manageTagFilter,
    });

    box.style.display = '';

    if (results.length === 0) {
        box.innerHTML = '<div class="mcp-search-empty">검색 결과가 없습니다.</div>';
        return;
    }

    const header = `<div class="mcp-search-count">${results.length}건${truncated ? ' 이상 (상한 도달)' : ''}</div>`;
    const items = results.map((r, i) => `
        <div class="mcp-search-item" data-idx="${i}" data-set-id="${escapeHtml(r.setId)}" ${r.slotId ? `data-slot-id="${escapeHtml(r.slotId)}"` : ''}>
            <div class="mcp-search-item-head">
                <span class="mcp-search-set">${escapeHtml(r.setName)}</span>
                ${r.slotLabel ? `<span class="mcp-search-sep">›</span><span class="mcp-search-slot">${escapeHtml(r.slotLabel)}</span>` : ''}
                <span class="mcp-search-field">${escapeHtml(FIELD_LABELS[r.field] || r.field)}</span>
            </div>
            <div class="mcp-search-snippet">${renderSnippet(r.snippet)}</div>
        </div>
    `).join('');

    box.innerHTML = header + items;

    box.querySelectorAll('.mcp-search-item').forEach(el => {
        el.addEventListener('click', () => {
            const setId = el.getAttribute('data-set-id');
            const slotId = el.getAttribute('data-slot-id');
            jumpToSet(setId, slotId);
        });
    });
}

/**
 * 검색 결과 클릭 시 해당 세트/슬롯으로 이동
 */
function jumpToSet(setId, slotId) {
    if (!setId) return;
    const set = getSet(setId);
    if (!set) {
        toast('세트를 찾을 수 없습니다', 'warning');
        return;
    }

    // 현재 태그 필터에서 안 보이는 세트라면 필터를 전체로 되돌림
    const visible = filterSets(getAllSets(), uiState.manageTagFilter, '').some(s => s.id === setId);
    if (!visible) {
        uiState.manageTagFilter = TAG_FILTER_ALL;
        populateTagFilter('mcp-manage-tag-filter', uiState.manageTagFilter);
    }

    uiState.currentSetId = setId;
    refreshSetSelect();
    refreshSetTagsAndNote();
    refreshSetMeta();
    refreshSlotList();

    if (!slotId) return;

    // 슬롯 카드로 스크롤 + 일시 하이라이트
    setTimeout(() => {
        // CSS.escape 의존 없이 속성 비교로 찾음 (예외 가능성 차단)
        const cards = document.querySelectorAll('.mcp-slot-card');
        let card = null;
        for (const c of cards) {
            if (c.getAttribute('data-slot-id') === slotId) { card = c; break; }
        }
        if (!card) return;
        try {
            card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } catch (e) {
            card.scrollIntoView();
        }
        card.classList.add('mcp-slot-highlight');
        setTimeout(() => card.classList.remove('mcp-slot-highlight'), 2000);
    }, 60);
}

// ===== 태그 다이얼로그 =====

/**
 * 이 세트의 태그 지정 다이얼로그 (체크박스 + 새 태그 추가)
 */
async function showSetTagsDialog() {
    if (!uiState.currentSetId) return;
    const set = getSet(uiState.currentSetId);
    if (!set) return;

    const rows = () => {
        const tags = getAllTags();
        if (!tags.length) return '<div class="mcp-search-empty">태그가 없습니다. 아래에서 새로 만들어보세요.</div>';
        return tags.map(t => {
            const checked = set.tags.includes(t);
            return `
                <label class="mcp-bind-item ${checked ? 'mcp-bind-item-on' : ''}">
                    <input type="checkbox" class="mcp-tagdlg-cb" data-tag="${escapeHtml(t)}" ${checked ? 'checked' : ''}>
                    <span class="mcp-bind-name">${escapeHtml(t)}</span>
                </label>`;
        }).join('');
    };
    const buildHtml = () => {
        return `
<div class="mcp-dialog-content">
    <p><b>${escapeHtml(set.name)}</b>의 태그를 지정합니다.</p>
    <div class="mcp-bind-list mcp-tagdlg-list">${rows()}</div>
    <div class="mcp-filter-bar" style="margin-top:10px;">
        <input type="text" id="mcp-tagdlg-new" class="text_pole flex1" placeholder="새 태그 이름">
        <button type="button" class="menu_button mcp-small-btn" id="mcp-tagdlg-add">
            <i class="fa-solid fa-plus"></i><span>추가</span>
        </button>
    </div>
</div>`;
    };

    const bind = () => {
        const list = document.querySelector('.mcp-tagdlg-list');
        list?.addEventListener('change', event => {
            const cb = event.target.closest('.mcp-tagdlg-cb');
            if (!cb?.dataset.tag) return;
            toggleSetTag(set.id, cb.dataset.tag);
            cb.closest('.mcp-bind-item')?.classList.toggle('mcp-bind-item-on', cb.checked);
            refreshSetTagsAndNote();
        });
        const addBtn = document.getElementById('mcp-tagdlg-add');
        const newInput = document.getElementById('mcp-tagdlg-new');
        const doAdd = () => {
            const name = (newInput?.value || '').trim();
            if (!name) return;
            if (set.tags.includes(name)) {
                toast('이미 이 세트에 지정한 태그입니다.', 'info');
                return;
            }
            toggleSetTag(set.id, name);
            if (newInput) newInput.value = '';
            if (list) list.innerHTML = rows();
            refreshSetTagsAndNote();
        };
        if (addBtn) addBtn.addEventListener('click', doAdd);
        if (newInput) {
            newInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') { e.preventDefault(); doAdd(); }
            });
        }
    };

    try {
        const ctx = getContext();
        if (ctx?.Popup) {
            const popup = new ctx.Popup(buildHtml(), ctx.POPUP_TYPE.TEXT, '', { okButton: '완료' });
            const p = popup.show();
            bind();
            await p;
        } else {
            await textDialog('이 환경에서는 태그 편집 창을 열 수 없습니다.');
        }
    } catch (e) {
        console.error(`${LOG_PREFIX_DEV} 태그 다이얼로그 오류:`, e);
    }

    // 닫힌 후 전체 갱신
    refreshManageTab();
    renderActiveSummary();
}

/**
 * 전역 태그 관리 다이얼로그 (추가 / 이름 변경 / 삭제)
 */
async function showTagManageDialog() {
    const buildList = () => {
        const tags = getAllTags();
        if (tags.length === 0) {
            return '<div class="mcp-search-empty">태그가 없습니다.</div>';
        }
        const names = new Map(tags.map(tag => [tag, []]));
        for (const set of getAllSets()) {
            for (const tag of set.tags) names.get(tag)?.push(set.name);
        }
        return tags.map(t => `
            <div class="mcp-bind-item mcp-tagmgr-item">
                <details>
                    <summary>
                        <span class="mcp-bind-name">${escapeHtml(t)}</span>
                        <span class="mcp-bind-meta">${names.get(t).length}개 세트 <i class="fa-solid fa-chevron-down"></i></span>
                    </summary>
                    <small>${names.get(t).map(escapeHtml).join(' · ') || '연결된 세트가 없습니다.'}</small>
                </details>
                <button type="button" class="menu_button mcp-icon-btn mcp-tagmgr-rename" data-tag="${escapeHtml(t)}" title="이름 변경">
                    <i class="fa-solid fa-pencil"></i>
                </button>
                <button type="button" class="menu_button mcp-icon-btn mcp-tagmgr-delete" data-tag="${escapeHtml(t)}" title="태그 삭제 (세트는 유지)">
                    <i class="fa-solid fa-trash"></i>
                </button>
            </div>`).join('');
    };

    const html = `
<div class="mcp-dialog-content">
    <p>태그를 누르면 세트 이름이 펼쳐집니다. 태그를 삭제해도 세트는 유지됩니다.</p>
    <div class="mcp-bind-list mcp-tagmgr-list">${buildList()}</div>
    <div class="mcp-filter-bar" style="margin-top:10px;">
        <input type="text" id="mcp-tagmgr-new" class="text_pole flex1" placeholder="새 태그 이름">
        <button type="button" class="menu_button mcp-small-btn" id="mcp-tagmgr-add">
            <i class="fa-solid fa-plus"></i><span>추가</span>
        </button>
    </div>
</div>`;

    const rerender = () => {
        const listEl = document.querySelector('.mcp-tagmgr-list');
        if (!listEl) return;
        listEl.innerHTML = buildList();
        bind(true);
    };

    const bind = (rowsOnly = false) => {
        document.querySelectorAll('.mcp-tagmgr-rename').forEach(btn => {
            btn.addEventListener('click', async () => {
                const tag = btn.getAttribute('data-tag');
                if (!tag) return;
                const next = await inputDialog(`"${escapeHtml(tag)}" 의 새 이름:`, tag);
                if (!next || !next.trim() || next.trim() === tag) return;
                const ok = renameTag(tag, next.trim());
                if (!ok) {
                    toast('이름을 변경하지 못했습니다 (중복된 이름일 수 있음)', 'warning');
                    return;
                }
                rerender();
                toast('태그 이름을 변경했습니다', 'success');
            });
        });
        document.querySelectorAll('.mcp-tagmgr-delete').forEach(btn => {
            btn.addEventListener('click', async () => {
                const tag = btn.getAttribute('data-tag');
                if (!tag) return;
                const used = getTagUsageCount(tag);
                const settings = getSettings();
                if (settings.ui?.confirmBeforeDelete) {
                    const msg = used > 0
                        ? `태그 "${escapeHtml(tag)}" 를 삭제합니다.<br>${used}개 세트에서 이 태그만 제거되며, 세트 자체는 삭제되지 않습니다.`
                        : `태그 "${escapeHtml(tag)}" 를 삭제합니다.`;
                    const ok = await confirmDialog(msg);
                    if (!ok) return;
                }
                const affected = deleteTag(tag);
                rerender();
                toast(`태그 삭제됨 (세트 ${affected}개에서 제거)`, 'success');
            });
        });
        if (rowsOnly) return;
        const addBtn = document.getElementById('mcp-tagmgr-add');
        const newInput = document.getElementById('mcp-tagmgr-new');
        const doAdd = () => {
            const name = (newInput?.value || '').trim();
            if (!name) return;
            if (!addTag(name)) {
                toast('이미 있는 태그입니다', 'warning');
                return;
            }
            if (newInput) newInput.value = '';
            rerender();
        };
        if (addBtn) addBtn.addEventListener('click', doAdd);
        if (newInput) {
            newInput.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') { e.preventDefault(); doAdd(); }
            });
        }
    };

    try {
        const ctx = getContext();
        if (ctx?.Popup) {
            const popup = new ctx.Popup(html, ctx.POPUP_TYPE.TEXT, '', { okButton: '완료' });
            const p = popup.show();
            bind();
            await p;
        } else {
            await textDialog('이 환경에서는 태그 관리 창을 열 수 없습니다.');
        }
    } catch (e) {
        console.error(`${LOG_PREFIX_DEV} 태그 관리 다이얼로그 오류:`, e);
    }

    refreshManageTab();
    renderActiveSummary();
}

// ===== 메인 탭 전환 =====

function switchMainTab(tabName) {
    if (!['apply', 'manage'].includes(tabName)) return;
    uiState.currentMainTab = tabName;

    document.querySelectorAll('.mcp-main-tab-btn').forEach(b => {
        const isActive = b.getAttribute('data-main-tab') === tabName;
        b.classList.toggle('mcp-main-tab-active', isActive);
    });
    const applyPane = document.getElementById('mcp-tab-apply');
    const managePane = document.getElementById('mcp-tab-manage');
    if (applyPane) applyPane.style.display = (tabName === 'apply') ? '' : 'none';
    if (managePane) managePane.style.display = (tabName === 'manage') ? '' : 'none';

    if (tabName === 'apply') {
        refreshApplyTab();
    } else {
        refreshManageTab();
    }
}

// ===== 팝업 컨트롤 바인딩 =====

function bindPopupControls() {
    // 메인 탭 전환
    document.querySelectorAll('.mcp-main-tab-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            const tab = btn.getAttribute('data-main-tab');
            if (tab) switchMainTab(tab);
        });
    });

    document.querySelector('.mcp-popup-root').addEventListener('click', event => {
        if (event.target.closest('#mcp-room-btn, [data-room-note]')) {
            openRoomControls(onContextChanged);
            return;
        }
        const button = event.target.closest('[data-edit-set]');
        if (!button) return;
        uiState.currentSetId = button.dataset.editSet;
        uiState.manageTagFilter = TAG_FILTER_ALL;
        switchMainTab('manage');
        document.getElementById('mcp-set-select')?.focus();
    });

    // 행을 다시 정렬하지 않아 여러 칸을 연속 체크해도 같은 세트가 유지된다.
    document.getElementById('mcp-apply-rows').addEventListener('change', event => {
        const checkbox = event.target.closest('.mcp-bind-checkbox');
        if (!checkbox) return;
        const { scope, target } = checkbox.dataset;
        const current = getScopeTargets().find(t => t.id === scope);
        if (!current?.key || current.key !== target) {
            refreshPopup();
            return;
        }
        const setId = checkbox.closest('[data-set-id]').dataset.setId;
        const change = checkbox.checked ? bindSet : unbindSet;
        if (change(scope, target, setId)) renderActiveSummary();
        else refreshPopup();
    });

    // --- 적용 탭: 태그 필터 + 이름 검색 ---
    const applyTagFilter = document.getElementById('mcp-apply-tag-filter');
    if (applyTagFilter) {
        applyTagFilter.addEventListener('change', () => {
            uiState.applyTagFilter = selectedTagFilter(applyTagFilter);
            renderApplyTable();
        });
    }
    const applyNameSearch = document.getElementById('mcp-apply-name-search');
    if (applyNameSearch) {
        applyNameSearch.value = uiState.applyNameQuery;
        applyNameSearch.addEventListener('input', () => {
            clearTimeout(_applySearchDebounceTimer);
            _applySearchDebounceTimer = setTimeout(() => {
                uiState.applyNameQuery = applyNameSearch.value;
                renderApplyTable();
            }, 200);
        });
    }
    const applySearchClear = document.getElementById('mcp-apply-search-clear');
    if (applySearchClear) {
        applySearchClear.addEventListener('click', () => {
            uiState.applyNameQuery = '';
            if (applyNameSearch) applyNameSearch.value = '';
            renderApplyTable();
        });
    }

    // --- 관리 탭: 전체 검색 ---
    const globalSearch = document.getElementById('mcp-global-search');
    if (globalSearch) {
        globalSearch.value = uiState.searchQuery;
        globalSearch.addEventListener('input', () => {
            uiState.searchQuery = globalSearch.value;
            if (uiState.searchQuery.trim()) scheduleSearch();
            else renderSearchResults();
        });
    }
    const globalSearchClear = document.getElementById('mcp-global-search-clear');
    if (globalSearchClear) {
        globalSearchClear.addEventListener('click', () => {
            uiState.searchQuery = '';
            if (globalSearch) globalSearch.value = '';
            renderSearchResults();
        });
    }
    [['mcp-search-names', 'names'], ['mcp-search-content', 'content'], ['mcp-search-notes', 'notes']]
        .forEach(([id, key]) => {
            const cb = document.getElementById(id);
            if (!cb) return;
            cb.checked = !!uiState.searchOpts[key];
            cb.addEventListener('change', () => {
                uiState.searchOpts[key] = cb.checked;
                renderSearchResults();
            });
        });

    // --- 관리 탭: 태그 필터 / 태그 관리 ---
    const manageTagFilter = document.getElementById('mcp-manage-tag-filter');
    if (manageTagFilter) {
        manageTagFilter.addEventListener('change', () => {
            uiState.manageTagFilter = selectedTagFilter(manageTagFilter);
            refreshSetSelect();
            refreshSetTagsAndNote();
            refreshSetMeta();
            refreshSlotList();
            renderSearchResults();
        });
    }
    const tagManageBtn = document.getElementById('mcp-tag-manage-btn');
    if (tagManageBtn) {
        tagManageBtn.addEventListener('click', () => showTagManageDialog());
    }
    const setTagsEdit = document.getElementById('mcp-set-tags-edit');
    if (setTagsEdit) {
        setTagsEdit.addEventListener('click', () => showSetTagsDialog());
    }

    // --- 세트 메모 ---
    const setNote = document.getElementById('mcp-set-note');
    if (setNote) {
        setNote.addEventListener('input', () => {
            if (!uiState.currentSetId) return;
            updateSet(uiState.currentSetId, { note: setNote.value });
            scheduleSearch();
        });
        setNote.addEventListener('change', () => {
            if (!uiState.currentSetId) return;
            refreshSetSelect();
            const sel = document.getElementById('mcp-set-select');
            if (sel) sel.value = uiState.currentSetId;
        });
    }

    // 세트 선택
    const setSelect = document.getElementById('mcp-set-select');
    if (setSelect) {
        setSelect.addEventListener('change', () => {
            uiState.currentSetId = setSelect.value || null;
            refreshSetTagsAndNote();
            refreshSetMeta();
            refreshSlotList();
        });
    }

    // 세트 추가
    const setAdd = document.getElementById('mcp-set-add');
    if (setAdd) {
        setAdd.addEventListener('click', async () => {
            const name = await inputDialog('새 세트 이름:', '새 세트');
            if (!name || !name.trim()) return;
            const newSet = addSet(name.trim());
            if (newSet) {
                uiState.currentSetId = newSet.id;
                // 새 세트는 태그가 없으므로, 특정 태그 필터 중이면 전체로 되돌려 보이게 함
                if (uiState.manageTagFilter !== TAG_FILTER_ALL) {
                    uiState.manageTagFilter = TAG_FILTER_ALL;
                }
                refreshManageTab();
                renderActiveSummary();
                toast('세트가 추가되었습니다', 'success');
            }
        });
    }

    // 세트 이름 변경
    const setRename = document.getElementById('mcp-set-rename');
    if (setRename) {
        setRename.addEventListener('click', async () => {
            if (!uiState.currentSetId) return;
            const set = getSet(uiState.currentSetId);
            if (!set) return;
            const newName = await inputDialog('새 이름:', set.name);
            if (!newName || !newName.trim()) return;
            updateSet(uiState.currentSetId, { name: newName.trim() });
            refreshSetSelect();
            const select = document.getElementById('mcp-set-select');
            if (select) select.value = uiState.currentSetId;
            refreshSetTagsAndNote();
            renderSearchResults();
            renderActiveSummary();
        });
    }

    // 세트 삭제
    const setDelete = document.getElementById('mcp-set-delete');
    if (setDelete) {
        setDelete.addEventListener('click', async () => {
            if (!uiState.currentSetId) return;
            const set = getSet(uiState.currentSetId);
            if (!set) return;
            const usage = getSetUsage(uiState.currentSetId);
            const settings = getSettings();
            if (settings.ui?.confirmBeforeDelete) {
                let msg = `세트 "${escapeHtml(set.name)}"을(를) 삭제하시겠습니까?<br>슬롯도 모두 삭제됩니다.`;
                if (usage.total > 0) {
                    msg += `<br><br>적용 중인 범위 · ${usageLabels(usage)}<br>모든 적용 매핑도 함께 제거됩니다.`;
                }
                const ok = await confirmDialog(msg);
                if (!ok) return;
            }
            deleteSet(uiState.currentSetId);
            uiState.currentSetId = null;
            refreshManageTab();
            renderActiveSummary();
            toast('세트가 삭제되었습니다', 'success');
        });
    }

    // 슬롯 추가
    const slotAdd = document.getElementById('mcp-slot-add');
    if (slotAdd) {
        slotAdd.addEventListener('click', () => {
            if (!uiState.currentSetId) {
                toast('먼저 세트를 추가/선택해주세요', 'warning');
                return;
            }
            const newSlot = createEmptySlot('새 슬롯');
            addSlot(uiState.currentSetId, newSlot);
            renderSearchResults();
            refreshSlotList();
            refreshSetMeta();
            renderActiveSummary();
        });
    }

    // 전체 토글
    const slotsToggleAll = document.getElementById('mcp-slots-toggle-all');
    if (slotsToggleAll) {
        slotsToggleAll.addEventListener('click', () => {
            if (!uiState.currentSetId) return;
            const set = getSet(uiState.currentSetId);
            if (!set || !Array.isArray(set.slots) || set.slots.length === 0) return;
            const allOn = set.slots.every(s => s.enabled);
            updateSet(set.id, { slots: set.slots.map(slot => ({ ...slot, enabled: !allOn })) });
            refreshSlotList();
            refreshSetMeta();
            renderActiveSummary();
        });
    }

    document.getElementById('mcp-export-all').addEventListener('click', saveBackup);

    // Export
    const exportBtn = document.getElementById('mcp-export-btn');
    if (exportBtn) {
        exportBtn.addEventListener('click', () => {
            if (!uiState.currentSetId) {
                toast('내보낼 세트가 없습니다', 'warning');
                return;
            }
            const set = getSet(uiState.currentSetId);
            if (!set) return;
            const json = exportSet(uiState.currentSetId);
            if (!json) {
                toast('내보내기 실패', 'error');
                return;
            }
            const filename = makeExportFilename(set.name);
            const ok = downloadAsFile(filename, json);
            if (ok) toast(`내보내기 완료: ${filename}`, 'success');
            else toast('파일 다운로드 실패', 'error');
        });
    }

    // Import
    const importBtn = document.getElementById('mcp-import-btn');
    const fileInput = document.getElementById('mcp-import-file-input');
    if (importBtn && fileInput) {
        importBtn.addEventListener('click', () => {
            fileInput.value = '';
            fileInput.click();
        });
        fileInput.addEventListener('change', async (e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            await handleImportFile(file);
        });
    }

    // 프리뷰
    const previewBtn = document.getElementById('mcp-preview-btn');
    if (previewBtn) {
        previewBtn.addEventListener('click', () => showPreviewDialog());
    }
}

// ===== Import 처리 =====

function saveBackup() {
    const stamp = new Date().toISOString().slice(0, 19).replace(/:/g, '-');
    let ok = false;
    try {
        ok = downloadAsFile(`MiniPrompt-backup-${stamp}.json`, exportBackup());
    } catch (e) {
        console.error(`${LOG_PREFIX_DEV} 전체 백업 실패:`, e);
    }
    if (!ok) toast('전체 백업 파일을 만들 수 없습니다.', 'error');
    return ok;
}

async function showRestoreDialog(data) {
    const ctx = getContext();
    const current = backupStats(getSettings());
    const backup = backupStats(data.settings);
    const html = `<div class="mcp-dialog-content mcp-backup-review">
        <h3>전체 백업 복원</h3>
        <table><thead><tr><th>항목</th><th>현재</th><th>백업</th></tr></thead>
            <tbody>${Object.keys(backup).map(k => `<tr><td>${k}</td><td>${current[k]}</td><td>${backup[k]}</td></tr>`).join('')}</tbody>
        </table>
        <p><b>현재 Mini Prompt 데이터와 설정을 모두 교체합니다.</b> 백업에 없는 항목은 사라집니다. 직접 만든 백업만 복원하세요.</p>
        <p>캐릭터 파일·프리셋·채팅 이름이 기존과 같아야 연결이 적용됩니다.</p>
        <div class="mcp-dialog-buttons">
            <button type="button" class="menu_button mcp-dialog-btn" data-result="2">현재 데이터 백업 후 복원</button>
            <button type="button" class="menu_button mcp-dialog-btn" data-result="3">바로 교체하여 복원</button>
        </div>
    </div>`;
    const popup = new ctx.Popup(html, ctx.POPUP_TYPE.TEXT, '', { okButton: '취소', allowVerticalScrolling: true });
    const choice = await popup.show();
    if (choice !== 2 && choice !== 3) return;
    if (choice === 2) {
        if (!saveBackup()) return;
        // 브라우저는 다운로드가 막혔는지 알려 주지 않는다. 파일을 확인한 뒤에만 현재 데이터를 교체한다.
        const saved = await confirmDialog('현재 데이터의 백업 파일이 다운로드 폴더에 저장되었나요?<br>'
            + '확인했다면 예(Yes)를 눌러 현재 데이터를 교체하세요. 파일이 없거나 확실하지 않으면 아니오(No)를 누르세요.', '전체 백업 복원');
        if (!saved) {
            toast('복원을 취소했습니다. 현재 데이터는 그대로입니다.', 'info');
            return;
        }
    }
    const saving = restoreBackup(data, saveRestoredSettings);
    clearHistory();
    uiState.currentSetId = null;
    uiState.applyTagFilter = uiState.manageTagFilter = TAG_FILTER_ALL;
    uiState.applyNameQuery = uiState.searchQuery = '';
    for (const el of document.querySelectorAll('#mcp-apply-name-search, #mcp-global-search')) el.value = '';
    syncDrawer();
    refreshPopup();
    const warn = event => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    try {
        if (await saving) {
            toast(`전체 복원 완료 · 세트 ${backup['세트']}개, 슬롯 ${backup['슬롯']}개`, 'success');
        } else {
            toast('백업을 적용했지만 서버 저장은 확인하지 못했습니다. 탭을 닫지 말고 연결 상태를 확인하세요.', 'warning');
        }
    } finally {
        window.removeEventListener('beforeunload', warn);
    }
}

async function handleImportFile(file, backupOnly = false) {
    try {
        const text = await file.text();
        const result = parseImportJson(text);
        if (!result.valid) {
            toast(`불러오기 실패: ${result.error}`, 'error');
            return;
        }

        if (result.kind === 'backup') {
            await showRestoreDialog(result.data);
            return;
        }
        if (backupOnly) {
            toast('세트 파일입니다. 세트 관리 탭의 파일 불러오기를 이용하세요.', 'warning');
            return;
        }

        // 충돌 검사
        const conflict = checkImportConflict(result.data);
        let conflictMode = 'rename';
        if (conflict.hasConflict) {
            const choice = await showConflictDialog(conflict);
            if (choice === null) return;
            conflictMode = choice;
        }

        // 자동 적용 옵션
        const autoApply = await showAutoApplyDialog(conflictMode === 'overwrite');
        if (autoApply === false) return;  // 취소

        const importResult = importSet(result.data, conflictMode, autoApply || null);
        if (importResult.success) {
            uiState.currentSetId = importResult.set.id;
            uiState.manageTagFilter = TAG_FILTER_ALL;
            refreshPopup();
            toast(`불러오기 완료: ${importResult.set.name}`, 'success');
        } else {
            toast(`불러오기 실패: ${importResult.error}`, 'error');
        }
    } catch (e) {
        console.error(`${LOG_PREFIX_DEV} Import 오류:`, e);
        toast(`불러오기 실패: ${e.message}`, 'error');
    }
}

/** Popup의 반환값을 기다려 닫기·Esc·취소 시 가져오기를 확실히 중단한다. */
async function chooseImportOption(question, options) {
    const ctx = getContext();
    const html = `<div class="mcp-dialog-content">
        <p>${escapeHtml(question)}</p>
        <div class="mcp-dialog-buttons">
            ${options.map(({ label }, i) => `<button type="button" class="menu_button mcp-dialog-btn"
                data-result="${i + 2}">${escapeHtml(label)}</button>`).join('')}
        </div>
    </div>`;
    const popup = new ctx.Popup(html, ctx.POPUP_TYPE.TEXT, '', { okButton: '취소' });
    const result = await popup.show();
    return options[result - 2]?.value ?? null;
}

function showConflictDialog(conflict) {
    const question = conflict.count > 1
        ? `“${conflict.importSetName}” 이름의 세트가 ${conflict.count}개라 덮어쓸 대상을 구별할 수 없습니다. 어떻게 추가할까요?`
        : `“${conflict.importSetName}” 이름의 세트가 이미 있습니다. 어떻게 처리할까요?`;
    return chooseImportOption(question, [
        { label: '이름 변경 후 추가', value: 'rename' },
        ...(conflict.count === 1 ? [{ label: '기존 세트 덮어쓰기 · 적용 범위 유지', value: 'overwrite' }] : []),
        { label: '같은 이름으로 추가', value: 'append' },
    ]);
}

async function showAutoApplyDialog(overwrite) {
    const targets = getScopeTargets().filter(target => target.key);
    const choice = await chooseImportOption('불러온 세트를 어디에 적용할까요?', [
        { label: overwrite ? '기존 적용 범위만 유지' : '세트 목록에만 추가', value: 'none' },
        ...targets.map(t => ({ value: t.id, label: t.label + ' · ' + (t.name || t.key) })),
    ]);
    if (!choice) return false;
    if (choice === 'none') return null;
    const target = targets.find(t => t.id === choice);
    return { scope: target.id, targetKey: target.key };
}

async function showPreviewDialog() {
    const ctx = getContext();
    const messages = getPreviewMessages(ctx);
    if (!messages.length) {
        await textDialog(getActivePlan(ctx).paused || '현재 주입할 슬롯이 없습니다.', '주입 미리보기');
        return;
    }
    const { tokenBudget, showTokenCount } = getSettings(ctx).ui;
    const popup = uiState.popupInstance;
    const current = () => popup && popup === uiState.popupInstance;
    const tokens = showTokenCount || tokenBudget
        ? await countSlots(messages.map(m => m.content), ctx, current)
        : null;
    if (current()) await textDialog(previewHtml(messages, tokens, tokenBudget, showTokenCount), '주입 미리보기');
}

// ===== 고아 binding 정리 =====

async function showOrphanDialog() {
    const result = findOrphanedBindings();
    const totalOrphan = result.orphanedCharacters.length + result.orphanedChats.length;
    if (totalOrphan === 0) {
        await textDialog('삭제된 캐릭터·그룹에 연결된 매핑이 없습니다. 개별 채팅 파일의 삭제 여부는 확인하지 않습니다.');
        return;
    }

    const html = `
<div>
    <p>다음 적용 매핑은 더 이상 존재하지 않는 캐릭터/채팅방을 가리킵니다:</p>
    ${result.orphanedCharacters.length > 0 ? `
        <div style="margin-top: 10px;">
            <b>고아 캐릭터 매핑 (${result.orphanedCharacters.length}개):</b>
            <ul style="max-height: 150px; overflow-y: auto; margin: 4px 0;">
                ${result.orphanedCharacters.map(k => `<li>${escapeHtml(k)}</li>`).join('')}
            </ul>
        </div>
    ` : ''}
    ${result.orphanedChats.length > 0 ? `
        <div style="margin-top: 10px;">
            <b>고아 채팅 매핑 (${result.orphanedChats.length}개):</b>
            <ul style="max-height: 150px; overflow-y: auto; margin: 4px 0;">
                ${result.orphanedChats.map(k => `<li>${escapeHtml(k)}</li>`).join('')}
            </ul>
        </div>
    ` : ''}
    <p style="margin-top: 10px; color: #d97706;">⚠️ 매핑만 정리되며, 세트 자체는 안전합니다.</p>
</div>`;

    const ok = await confirmDialog(html, '고아 매핑 정리');
    if (!ok) return;

    const removed = removeOrphanedBindings(result.orphanedCharacters, result.orphanedChats);
    toast(`정리 완료: 캐릭터 ${removed.removedChars}개 / 채팅 ${removed.removedChats}개 매핑 삭제`, 'success');
}

async function showPurgeAllDialog() {
    const settings = getSettings();
    const setCount = Object.keys(settings.sets || {}).length;
    const charBindCount = Object.keys(settings.bindings.characters || {}).length;
    const chatBindCount = Object.keys(settings.bindings.chats || {}).length;

    const presetCount = Object.keys(settings.bindings.presets).length;
    const globalCount = settings.bindings.global.length;
    const tagCount = settings.tags.length;
    const rooms = Object.keys(settings.chatRules).length;

    if (!(setCount || charBindCount || chatBindCount || globalCount || presetCount || tagCount || rooms || settings.characters || settings.chats)) {
        await textDialog('삭제할 데이터가 없습니다.');
        return;
    }

    const firstHtml = `
<div>
    <p style="color:#dc2626; font-weight:bold; font-size:1.1em;">
        ⚠️ 모든 Mini Prompt 데이터를 삭제합니다
    </p>
    <ul style="margin: 8px 0; line-height: 1.6;">
        <li>세트 <b>${setCount}개</b> (모든 슬롯 포함)</li>
        <li>태그 <b>${tagCount}개</b></li>
        <li>전역 적용 세트 <b>${globalCount}개</b></li>
        <li>프리셋 적용 매핑 <b>${presetCount}개</b></li>
        <li>캐릭터·그룹 적용 매핑 <b>${charBindCount}개</b></li>
        <li>채팅방 적용 매핑 <b>${chatBindCount}개</b></li>
        <li>채팅별 예외 및 1회 예약 <b>${rooms}개 방</b></li>
    </ul>
    <p>이 작업은 <b>되돌릴 수 없습니다.</b></p>
    <p style="margin-top: 10px;">삭제 전에 필요한 세트는 반드시 <b>전체 백업으로 저장</b>해주세요.</p>
    <p style="margin-top: 10px;">계속 진행하시겠습니까?</p>
</div>`;

    const firstOk = await confirmDialog(firstHtml, '전체 데이터 삭제 - 1단계 확인');
    if (!firstOk) return;

    const keyword = await inputDialog(
        '확인을 위해 정확히 "DELETE" 라고 입력해주세요 (대소문자 구분):',
        '',
        '전체 데이터 삭제 - 2단계 확인',
    );

    if (keyword === null) return;
    if (keyword !== 'DELETE') {
        toast('"DELETE"가 정확히 입력되지 않아 취소되었습니다', 'warning');
        return;
    }

    try {
        const removed = purgeAllData();
        uiState.currentSetId = null;
        clearHistory();
        toast(`세트 ${removed.removedSets}개와 모든 태그·적용 정보를 삭제했습니다.`, 'success');
        onContextChanged();
    } catch (e) {
        console.error(`${LOG_PREFIX_DEV} 전체 삭제 실패:`, e);
        toast(`삭제 실패: ${e.message}`, 'error');
    }
}

// ===== 팝업 열기 =====

export async function openSlotEditorPopup() {
    if (uiState.popupInstance) return;
    try {
        const ctx = getContext();
        uiState.currentMainTab = 'apply';
        const popup = new ctx.Popup(POPUP_HTML, ctx.POPUP_TYPE.TEXT, '', {
            okButton: '닫기',
            wider: true,
            large: true,
            allowVerticalScrolling: true,
        });
        uiState.popupInstance = popup;
        // show()는 동기적으로 DOM을 붙이고 닫힐 때 이행되는 Promise를 반환한다.
        const closed = popup.show();
        bindPopupControls();
        refreshPopup();
        await closed;
    } catch (error) {
        console.error(LOG_PREFIX_DEV, '팝업 오픈 실패', error);
        toast('팝업을 열 수 없습니다 (콘솔 확인)', 'error');
    } finally {
        clearTimeout(_searchDebounceTimer);
        clearTimeout(_applySearchDebounceTimer);
        clearTimeout(tokenTimer);
        tokenRevision++;
        destroySortable();
        uiState.popupInstance = null;
    }
}

// ===== 드로어 컨트롤 =====

function syncDrawer() {
    const { enabled, ui } = getSettings();
    document.documentElement.style.setProperty('--mcp-font-scale', ui.fontScale / 100);
    if (!document.getElementById('mcp-master-enabled')) return;
    document.getElementById('mcp-master-enabled').checked = enabled;
    document.getElementById('mcp-show-tokens').checked = ui.showTokenCount;
    document.getElementById('mcp-confirm-delete').checked = ui.confirmBeforeDelete;
    document.getElementById('mcp-show-slot-notes').checked = ui.showSlotNotes;
    document.getElementById('mcp-font-scale').value = ui.fontScale;
    document.getElementById('mcp-font-value').textContent = ui.fontScale + '%';
    document.getElementById('mcp-token-budget').value = ui.tokenBudget;
    document.getElementById('mcp-inject-impersonate').checked = ui.injectImpersonate === true;
    document.getElementById('mcp-inject-background').checked = ui.injectBackground === true;
}

/** 펼쳐 둔 동안에만 그린다. */
function renderHistory() {
    if (!document.getElementById('mcp-history')?.open) return;
    document.getElementById('mcp-history-list').innerHTML = historyHtml(getHistory());
}

function bindDrawerControls() {
    const scale = document.getElementById('mcp-font-scale');
    const setScale = value => {
        getSettings().ui.fontScale = clampSetting(value, FONT_RANGE.min, FONT_RANGE.max, 100);
        syncDrawer();
        save();
    };
    scale.addEventListener('input', () => setScale(scale.value));
    document.getElementById('mcp-font-reset').addEventListener('click', () => setScale(100));
    const budget = document.getElementById('mcp-token-budget');
    budget.addEventListener('change', () => {
        const ui = getSettings().ui;
        ui.tokenBudget = clampSetting(budget.value, 0, MAX_BUDGET, 0);
        budget.value = ui.tokenBudget;
        save();
        scheduleBudget(getActivePlan(), 0);
    });
    document.getElementById('mcp-backup-save').addEventListener('click', saveBackup);
    const backupFile = document.getElementById('mcp-backup-file');
    document.getElementById('mcp-backup-open').addEventListener('click', () => {
        backupFile.value = '';
        backupFile.click();
    });
    backupFile.addEventListener('change', () => {
        if (backupFile.files?.[0]) handleImportFile(backupFile.files[0], true);
    });

    for (const [id, key] of [['mcp-inject-impersonate', 'injectImpersonate'], ['mcp-inject-background', 'injectBackground']]) {
        const input = document.getElementById(id);
        input.addEventListener('change', () => {
            getSettings().ui[key] = input.checked;
            save();
        });
    }
    document.getElementById('mcp-history').addEventListener('toggle', renderHistory);
    onHistoryChange(renderHistory);

    const master = document.getElementById('mcp-master-enabled');
    if (master) {
        master.addEventListener('change', () => {
            const s = getSettings();
            s.enabled = master.checked;
            save();
            onContextChanged();
            toast(master.checked ? '확장 활성화' : '확장 비활성화', 'info');
        });
    }

    const openEditorBtn = document.getElementById('mcp-open-editor');
    if (openEditorBtn) {
        openEditorBtn.addEventListener('click', () => openSlotEditorPopup());
    }

    const showTokens = document.getElementById('mcp-show-tokens');
    if (showTokens) {
        showTokens.addEventListener('change', () => {
            const s = getSettings();
            s.ui.showTokenCount = showTokens.checked;
            save();
            if (uiState.popupInstance) {
                refreshSlotList();
                refreshSetMeta();
            }
        });
    }

    const confirmDelete = document.getElementById('mcp-confirm-delete');
    if (confirmDelete) {
        confirmDelete.addEventListener('change', () => {
            const s = getSettings();
            s.ui.confirmBeforeDelete = confirmDelete.checked;
            save();
        });
    }

    const showSlotNotes = document.getElementById('mcp-show-slot-notes');
    if (showSlotNotes) {
        showSlotNotes.addEventListener('change', () => {
            const s = getSettings();
            s.ui.showSlotNotes = showSlotNotes.checked;
            save();
            if (uiState.popupInstance) refreshSlotList();
        });
    }

    const cleanupBtn = document.getElementById('mcp-cleanup-orphan');
    if (cleanupBtn) {
        cleanupBtn.addEventListener('click', () => showOrphanDialog());
    }

    const purgeBtn = document.getElementById('mcp-purge-all');
    if (purgeBtn) {
        purgeBtn.addEventListener('click', () => showPurgeAllDialog());
    }
}

// ===== 마법봉 메뉴 =====

const MAX_WAND_RETRIES = 15;
const WAND_RETRY_INTERVAL = 1000;

function addWandMenuButton(retryCount = 0) {
    if (document.getElementById('mcp-wand-menu-item')) return;

    const extensionsMenu = document.getElementById('extensionsMenu');
    if (!extensionsMenu) {
        if (retryCount < MAX_WAND_RETRIES) {
            setTimeout(() => addWandMenuButton(retryCount + 1), WAND_RETRY_INTERVAL);
        } else {
            console.warn(`${LOG_PREFIX_DEV} extensionsMenu를 찾을 수 없어 마법봉 메뉴 등록 실패`);
        }
        return;
    }

    const menuItem = document.createElement('div');
    menuItem.id = 'mcp-wand-menu-item';
    menuItem.className = 'list-group-item flex-container flexGap5 interactable';
    menuItem.tabIndex = 0;
    menuItem.setAttribute('role', 'listitem');
    menuItem.innerHTML = `
        <div class="fa-solid fa-sliders extensionsMenuExtensionButton"></div>
        <span>Mini Prompt</span>
        <span class="mcp-wand-light" aria-hidden="true"></span>
    `;
    menuItem.addEventListener('click', async () => {
        try { $('#extensionsMenu').hide(); } catch (e) { /* ignore */ }
        await openSlotEditorPopup();
    });
    extensionsMenu.appendChild(menuItem);
    updateWand(getActivePlan());
}

// ===== 메인 갱신 (외부 호출용) =====

export function onContextChanged() {
    const plan = getActivePlan();
    document.querySelector('.mcp-room-panel')?.dispatchEvent(new CustomEvent('mcp-room-refresh', { detail: plan }));
    renderSummary(plan);
    if (!uiState.popupInstance) return;
    if (uiState.currentMainTab === 'apply') renderApplyTable(plan);
    else refreshSetMeta();
}

export function initUI() {
    const container = document.getElementById('extensions_settings');
    if (container && !document.getElementById('mcp-master-enabled')) {
        container.insertAdjacentHTML('beforeend', DRAWER_HTML);
        bindDrawerControls();
    }
    syncDrawer();
    addWandMenuButton();
    updateWand(getActivePlan());
}
