/** 현재 채팅의 예외와 일회성 예약. 기존 연결을 수정하지 않는다. */
import { getContext, supportsOnce } from './context.js';
import { changeChatRule, getAllSets, getScopeTargets } from './storage.js';
import { getActivePlan, isActiveSlot } from './injection.js';
import { escapeHtml } from './views.js';

function rowHtml(set, plan, canQueue) {
    const sources = plan.entries.get(set.id)?.sources ?? [];
    const active = sources.length > 0;
    const excluded = plan.rule.excluded.includes(set.id);
    const queued = Object.hasOwn(plan.rule.once, set.id);
    const hasContent = set.slots.some(isActiveSlot);
    const original = sources.map(s => s.label).join(' · ') || '기본 적용 없음';
    const status = queued ? '다음 1회' : excluded ? '이 방에서 제외' : original;
    const sub = queued ? (excluded ? '이후 다시 제외' : '이후 기본 설정') : excluded ? original : '';
    const actions = [];
    function button(action, label, icon) {
        actions.push(`<button type="button" class="menu_button mcp-small-btn" data-room-action="${action}"
            aria-label="${escapeHtml(set.name)} · ${label}"><i class="fa-solid fa-${icon}"></i>${label}</button>`);
    }
    if (queued) {
        button('cancel', '예약 취소', 'xmark');
    } else {
        if (excluded) button('restore', '제외 해제', 'rotate-left');
        else if (active) button('exclude', '제외', 'minus');
        if (hasContent && (!active || excluded) && canQueue) button('once', '다음 1회', 'clock');
    }
    return `<div class="mcp-room-row" data-room-set="${escapeHtml(set.id)}">
        <div class="mcp-room-name">
            <b>${escapeHtml(set.name)}</b>
            <small class="${queued ? 'mcp-queued' : excluded ? 'mcp-excluded' : ''}">${status}${sub ? ' · ' + sub : ''}${hasContent ? '' : ' · 활성 슬롯 없음'}</small>
        </div>
        <div class="mcp-room-actions">${actions.join('')}</div>
    </div>`;
}

export async function openRoomControls(refresh) {
    const ctx = getContext();
    const initial = getActivePlan(ctx);
    const canQueue = supportsOnce(ctx);
    const key = initial.chatKey;
    if (!key) return;
    const name = initial.targets.find(t => t.id === 'chat').name;
    const html = `<div class="mcp-dialog-content mcp-room-panel">
        <h3>이 채팅에서만 특별히 설정하는 곳</h3>
        <div class="mcp-room-title">${escapeHtml(name)}</div>
        <details class="mcp-room-guide">
            <summary>설명<i class="fa-solid fa-chevron-down" aria-hidden="true"></i></summary>
            <p>이 채팅방에서만 최우선적으로 적용될 설정을 관리하는 창입니다. 각 프롬프트 옆의 버튼은 다음을 의미합니다.</p>
            <p><b>[제외]</b> : 해당 프롬프트는 이 채팅방에서 현재 주입되고 있는 프롬프트입니다. 이 프롬프트를 특별히 이 채팅방에서만 제외하고 싶은 경우 선택합니다.</p>
            <p><b>[다음1회]</b> : 해당 프롬프트는 이 채팅방에서 현재 주입되지 않는 프롬프트입니다. 이 프롬프트를 이 채팅방에서 특별히 다음 번의 본 채팅 전송 시 1회만 주입하고 싶은 경우 선택합니다.</p>
        </details>
        <label class="checkbox_label mcp-room-switch">
            <input id="mcp-room-paused" type="checkbox"><b>이 채팅에서 전체 끄기</b>
        </label>
        <small class="mcp-hint" id="mcp-room-help"></small>
        <input type="search" id="mcp-room-find" class="text_pole" placeholder="세트 이름 검색" aria-label="세트 이름 검색">
        <div class="mcp-room-list"></div>
    </div>`;
    const popup = new ctx.Popup(html, ctx.POPUP_TYPE.TEXT, '', { okButton: '완료', allowVerticalScrolling: true });
    const closed = popup.show();
    const root = document.querySelector('.mcp-room-panel');
    const paused = root.querySelector('#mcp-room-paused');
    const list = root.querySelector('.mcp-room-list');
    const help = root.querySelector('#mcp-room-help');
    const search = root.querySelector('#mcp-room-find');
    const excluded = new Set(initial.rule.excluded);
    const rank = id => Object.hasOwn(initial.rule.once, id) || excluded.has(id) ? 0 : initial.entries.has(id) ? 1 : 2;
    // 같은 창에서 옵션을 여러 번 바꿔도 누른 행이 다른 위치로 움직이지 않게 한다.
    const sets = getAllSets().sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name));
    function render(plan = getActivePlan()) {
        const stale = plan.chatKey !== key;
        paused.checked = plan.rule.paused;
        paused.disabled = stale;
        search.disabled = stale || paused.checked;
        list.hidden = search.disabled;
        if (stale) {
            help.textContent = '채팅이 바뀌었습니다. 창을 다시 열어 주세요.';
            return;
        }
        if (paused.checked) {
            help.textContent = '이 채팅의 주입을 모두 멈췄습니다. 다시 켜면 기존 체크와 1회 예약이 유지됩니다.';
            return;
        }
        help.textContent = canQueue ? '' : '다음 1회는 SillyTavern 업데이트가 필요합니다.';
        const query = search.value.trim().toLowerCase();
        const visible = sets.filter(s => s.name.toLowerCase().includes(query));
        const scroll = list.scrollTop;
        list.innerHTML = visible.map(s => rowHtml(s, plan, canQueue)).join('')
            || '<div class="mcp-empty-msg">표시할 세트가 없습니다.</div>';
        list.scrollTop = scroll;
    }
    function apply(action, id) {
        if (getScopeTargets().find(t => t.id === 'chat').key === key && changeChatRule(key, action, id)) refresh();
        else render();
    }
    root.addEventListener('mcp-room-refresh', e => render(e.detail));
    paused.addEventListener('change', () => apply(paused.checked ? 'pause' : 'resume'));
    search.addEventListener('input', () => render());
    list.addEventListener('click', event => {
        const btn = event.target.closest('[data-room-action]');
        if (!btn) return;
        const row = btn.closest('[data-room-set]');
        const id = row.dataset.roomSet;
        const index = Array.from(list.children).indexOf(row);
        apply(btn.dataset.roomAction, id);
        list.children[index]?.querySelector('button')?.focus({ preventScroll: true });
    });
    render(initial);
    await closed;
}
