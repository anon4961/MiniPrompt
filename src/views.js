/** 적용 현황과 미리보기의 공통 표시 규칙 */
import { usesDepth } from './constants.js';
import { isActiveSlot, getActivePlan } from './injection.js';
import { getContext } from './context.js';
import { REQUEST_LABELS } from './requests.js';
import { getSettings } from './storage.js';
import { countSlots, previewText } from './macros.js';

export function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

function scopeBadge(target) {
    return `<span class="mcp-scope" data-scope="${target.id}" title="${escapeHtml(target.name)}">
        <i class="fa-solid fa-${target.icon}" aria-hidden="true"></i>${target.label}</span>`;
}

export function updateWand(plan) {
    const menu = document.getElementById('mcp-wand-menu-item');
    if (!menu) return;
    const count = plan.slots.length;
    const status = plan.paused || (count ? `주입 예정 · 슬롯 ${count}개` : '주입할 슬롯 없음');
    menu.classList.toggle('mcp-wand-active', count > 0);
    menu.title = 'Mini Prompt · ' + status;
    menu.setAttribute('aria-label', menu.title);
}

function setChip({ set, slots, sources }) {
    const names = slots.map(s => s.label || '이름 없는 슬롯').join(' · ');
    const details = names || '활성 슬롯 없음';
    const scopes = sources.map(source => source.label).join(' + ');
    return `<button type="button" class="mcp-summary-chip${slots.length ? '' : ' mcp-muted'}"
        data-edit-set="${escapeHtml(set.id)}" title="${escapeHtml(scopes + ' / ' + set.name + ' / ' + details)}">
        <b>${escapeHtml(set.name)}</b><span>${escapeHtml(details)}</span>
        ${sources.length > 1 ? '<i class="fa-solid fa-link" aria-label="여러 범위에서 한 번만 주입"></i>' : ''}
    </button>`;
}

export function budgetText(total, limit) {
    return total > limit
        ? `약 ${total.toLocaleString()} / ${limit.toLocaleString()} 토큰 · 예산 ${(total - limit).toLocaleString()} 초과`
        : `약 ${total.toLocaleString()} / ${limit.toLocaleString()} 토큰`;
}

let budgetTimer;
let revision = 0;

export function scheduleBudget(plan, delay = 180) {
    const seq = ++revision;
    clearTimeout(budgetTimer);
    const node = document.getElementById('mcp-budget');
    if (!node) return;
    const limit = getSettings().ui.tokenBudget;
    if (!limit || (plan && (plan.paused || !plan.slots.length))) {
        node.hidden = true;
        return;
    }
    budgetTimer = setTimeout(async () => {
        if (!node.isConnected) return;
        const ctx = getContext();
        const { slots } = plan ?? getActivePlan(ctx);
        const current = () => seq === revision && node.isConnected;
        const counts = await countSlots(slots.map(slot => previewText(slot.content, ctx)), ctx, current);
        if (!current()) return;
        const total = counts.reduce((a, b) => a + b, 0);
        node.hidden = !slots.length;
        node.classList.toggle('mcp-over-budget', total > limit);
        node.textContent = budgetText(total, limit);
    }, delay);
}

export function renderSummary(plan) {
    updateWand(plan);
    const content = document.getElementById('mcp-summary-content');
    if (!content) return;
    content.classList.toggle('mcp-paused', !!plan.paused);
    const counts = document.getElementById('mcp-summary-count');
    counts.textContent = plan.paused || `세트 ${plan.activeCount}개 · 슬롯 ${plan.slots.length}개`;
    const room = document.getElementById('mcp-room-btn');
    room.disabled = !plan.chatKey;
    const { paused, excluded, once } = plan.rule;
    room.classList.toggle('mcp-room-changed', paused || excluded.length > 0 || Object.keys(once).length > 0);
    room.title = !plan.chatKey ? '채팅방을 먼저 열어 주세요.' : '이 채팅만 전체 끄기 · 세트별 제외 · 다음 1회';
    document.getElementById('mcp-full-targets').innerHTML = plan.targets.slice(1).map(target =>
        `<dt data-scope="${target.id}">${scopeBadge(target)}</dt><dd>${escapeHtml(target.name || target.key || '선택 안 됨')}</dd>`).join('');
    scheduleBudget(plan);
    content.innerHTML = plan.targets.map(target => {
        const entries = plan.setsByScope.get(target.id);
        const targetName = target.key ? target.name || target.key : '선택 안 됨';
        return `<div class="mcp-summary-row" data-scope="${target.id}">
            <div class="mcp-summary-target">
                ${scopeBadge(target)}
                <span class="mcp-target-name" title="${escapeHtml(targetName)}">${escapeHtml(targetName)}</span>
            </div>
            <div class="mcp-summary-tags">
                ${entries.length ? entries.map(setChip).join('') : '<span class="mcp-muted">없음</span>'}
            </div>
        </div>`;
    }).join('');
    const sets = getSettings().sets;
    const stateRow = (ids, label, icon, cls) => {
        const names = ids.map(id => sets[id]?.name).filter(Boolean);
        if (names.length) content.insertAdjacentHTML('beforeend',
            `<button type="button" class="mcp-summary-row mcp-room-note ${cls}" data-room-note>
                <b><i class="fa-solid fa-${icon}"></i> ${label}</b><span>${names.map(escapeHtml).join(' · ')}</span>
            </button>`);
    };
    stateRow(Object.keys(once), plan.allowOnce ? '다음 1회' : '예약 보류', 'clock', 'mcp-queued');
    stateRow(excluded.filter(id => !Object.hasOwn(once, id)), '이 방 제외', 'minus', 'mcp-excluded');
    if ([...plan.entries.values()].some(entry => !entry.excluded && entry.slots.length && entry.sources.length > 1)) {
        content.insertAdjacentHTML('beforeend', '<small class="mcp-summary-note"><i class="fa-solid fa-link"></i> 여러 범위에서 선택한 세트는 한 번만 주입됩니다.</small>');
    }
}

/** 한 세트에 네 개의 체크박스를 나란히 놓아 검색·정렬과 슬롯 계산은 한 번만 한다. */
export function renderBindings(plan, sets, hasSets) {
    const head = document.getElementById('mcp-apply-head');
    const rows = document.getElementById('mcp-apply-rows');
    if (!head || !rows) return;
    head.innerHTML = `<tr><th scope="col">세트 <small>${sets.length}</small></th>${plan.targets.map(target =>
        `<th scope="col" data-scope="${target.id}">${scopeBadge(target)}</th>`).join('')}</tr>`;

    if (!sets.length) {
        const message = hasSets ? '조건에 맞는 세트가 없습니다.' : '세트 관리 탭에서 첫 세트를 만들어 보세요.';
        rows.innerHTML = `<tr><td colspan="5" class="mcp-empty-msg">${message}</td></tr>`;
        return;
    }

    const sorted = sets.sort((a, b) =>
        Number(plan.entries.has(b.id)) - Number(plan.entries.has(a.id)) || a.name.localeCompare(b.name));
    const excluded = new Set(plan.rule.excluded);
    rows.innerHTML = sorted.map(set => {
        const entry = plan.entries.get(set.id);
        const active = entry?.slots.length ?? set.slots.filter(isActiveSlot).length;
        const state = entry?.ticket ? '다음 1회' : excluded.has(set.id) ? '이 방 제외' : '';
        const details = [set.name, `전체 슬롯 ${set.slots.length}개 중 ${active}개 활성`, set.tags.join(', '), set.note].filter(Boolean).join('\n');
        const cells = plan.targets.map(target => {
            const checked = entry?.sources.includes(target);
            const label = `${set.name} · ${target.label} · ${target.name || (target.key ? target.key : '선택 안 됨')}`;
            return `<td data-scope="${target.id}">
                <label title="${escapeHtml(label)}"><input type="checkbox" class="mcp-bind-checkbox"
                    data-scope="${target.id}" data-target="${escapeHtml(target.key)}" aria-label="${escapeHtml(label)}"
                    ${checked ? 'checked' : ''} ${target.key ? '' : 'disabled'}></label>
            </td>`;
        }).join('');
        return `<tr data-set-id="${escapeHtml(set.id)}">
            <th scope="row">
                <button type="button" data-edit-set="${escapeHtml(set.id)}" title="${escapeHtml(details)}">
                    <span>${escapeHtml(set.name)}</span>
                    ${set.note ? '<i class="fa-solid fa-note-sticky" aria-label="메모 있음"></i>' : ''}
                    <small>활성 ${active}/${set.slots.length}</small>
                    ${state ? `<small class="${entry?.ticket ? 'mcp-queued' : 'mcp-excluded'}">${state}</small>` : ''}
                </button>
            </th>
            ${cells}
        </tr>`;
    }).join('');
}

const POSITION_GROUPS = { before_main: '메인 이전', after_main: '메인 이후', in_chat: '채팅 내', from_end: '전체 끝에서부터' };

export function previewHtml(messages, tokens, limit = 0, showDetails = true) {
    const total = tokens?.reduce((a, b) => a + b, 0) ?? 0;
    let previous = '';
    const items = messages.map((message, i) => {
        const group = POSITION_GROUPS[message.position] + (usesDepth(message.position) ? ` · Depth ${message.depth}` : '');
        const heading = previous === group ? '' : `<h4 class="mcp-preview-group-header">${group}</h4>`;
        previous = group;
        return `${heading}
            <article class="mcp-preview-msg" data-scope="${message.sources[0].id}">
                <div class="mcp-preview-msg-header">
                    <b>#${i + 1}</b>
                    ${message.sources.map(scopeBadge).join('')}
                    <strong>${escapeHtml(message.setName)} › ${escapeHtml(message.label || '이름 없는 슬롯')}</strong>
                </div>
                <div class="mcp-preview-meta">${message.role}${usesDepth(message.position) ? ' · Order ' + message.order : ''}
                    ${tokens && showDetails ? ' · 약 ' + tokens[i] + ' 토큰' : ''}</div>
                <div class="mcp-preview-msg-content">${escapeHtml(message.content)}</div>
            </article>`;
    }).join('');
    return `<div class="mcp-preview-content">
        <div class="mcp-preview-summary">
            <b>위치별 미리보기 · 슬롯 ${messages.length}개${tokens && !limit ? ' · 약 ' + total + ' 토큰' : ''}</b>
            ${tokens && limit ? `<div class="${total > limit ? 'mcp-over-budget' : ''}">${budgetText(total, limit)}</div>` : ''}
            <small>Mini Prompt 조각만 표시합니다. 메인 앞뒤 슬롯은 프리셋의 Main Prompt를 따라갑니다. 이름 외의 매크로는 전송할 때 실행됩니다.</small>
        </div>
        ${items}
    </div>`;
}

const HISTORY_POSITIONS = { before_main: 'Before Main', after_main: 'After Main', in_chat: 'Depth ', from_end: '전체 끝 Depth ' };
const HISTORY_STATUS = { prepared: '전송 전', sent: '전송 본문 대조', unconfirmed: '전송 확인 불가', stopped: '중단됨' };

/** 실제 요청에 넣은 조각만 보여 준다. 미리보기와 달리 매크로가 처리된 최종 문장이다. */
export function historyHtml(records) {
    if (!records.length) return '<div class="mcp-empty-msg">아직 주입 기록이 없습니다.</div>';
    return records.map((record, i) => {
        const { pieces } = record;
        const sets = new Set(pieces.map(piece => piece.setId ?? piece.setName));
        const items = pieces.map(piece => `<li class="${piece.missing ? 'mcp-history-missing' : ''}">
            <b>${escapeHtml(piece.setName)} › ${escapeHtml(piece.label || '이름 없는 슬롯')}</b>
            <small>${HISTORY_POSITIONS[piece.position]}${usesDepth(piece.position) ? piece.depth : ''}
                · ${escapeHtml(piece.role)}${piece.once ? ' · 다음 1회' : ''}${piece.missing ? ' · 전송 본문에서 찾지 못함' : ''}</small>
            <div class="mcp-history-text">${escapeHtml(piece.text)}</div>
        </li>`).join('');
        const result = pieces.length
            ? `세트 ${sets.size}개 · 슬롯 ${pieces.length}개 · ${HISTORY_STATUS[record.status]}`
            : '넣은 세트 없음';
        return `<details class="mcp-history-item" ${i ? '' : 'open'}>
            <summary><b>${record.time.toLocaleTimeString()} · ${REQUEST_LABELS[record.kind]}</b><span>${result}</span></summary>
            ${record.note || !pieces.length ? `<small class="mcp-hint">${escapeHtml(record.note || '적용된 세트가 없습니다.')}</small>` : ''}
            ${pieces.length ? `<ul>${items}</ul>` : ''}
        </details>`;
    }).join('');
}
