/** Chat Completion의 완성된 메시지 배열에 Mini Prompt 슬롯을 한 번에 삽입한다. */
import { LOG_PREFIX_DEV, ROLE_ORDER } from './constants.js';
import { getContext, supportsOnce } from './context.js';
import { getBindings, getScopeTargets, getSettings, getChatRule } from './storage.js';
import { previewText } from './macros.js';

const POSITION_ORDER = ['before_main', 'after_main', 'in_chat'];

export function isActiveSlot(slot) {
    return slot.enabled && !!slot.content.trim();
}

function compareSlots(a, b) {
    const position = POSITION_ORDER.indexOf(a.position) - POSITION_ORDER.indexOf(b.position);
    if (position || a.position !== 'in_chat') return position;
    // ST의 최종 메시지 순서. 동률이면 범위 → 세트 적용 순서 → 드래그 순서 유지.
    return b.depth - a.depth || a.order - b.order || ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role);
}

const ONCE_SOURCE = { id: 'once', label: '다음 1회', icon: 'clock', name: '이번 채팅의 다음 응답만' };

/** 요약, 마법봉, 미리보기, 실제 전송이 같은 대상과 중복 제거 규칙을 사용한다. */
export function getActivePlan(ctx = getContext(), { allowOnce = supportsOnce(ctx) } = {}) {
    const settings = getSettings(ctx);
    const targets = getScopeTargets(ctx);
    const chatKey = targets.find(t => t.id === 'chat').key;
    const rule = getChatRule(chatKey, settings);
    const excluded = new Set(rule.excluded);
    const entries = new Map();
    const setsByScope = new Map();
    function collect(id, target) {
        if (!Object.hasOwn(settings.sets, id)) return;
        if (!entries.has(id)) {
            const set = settings.sets[id];
            const ticket = allowOnce && Object.hasOwn(rule.once, id) ? rule.once[id] : null;
            entries.set(id, { set, sources: [], slots: set.slots.filter(isActiveSlot), ticket, excluded: excluded.has(id) });
        }
        if (target) entries.get(id).sources.push(target);
    }
    for (const target of targets) {
        setsByScope.set(target.id, []);
        for (const id of getBindings(target.id, target.key, settings)) collect(id, target);
    }
    if (allowOnce) {
        for (const id of Object.keys(rule.once)) collect(id, null);
    }

    let paused = '';
    if (!settings.enabled) paused = '확장 전체가 꺼져 있습니다.';
    else if (ctx.mainApi !== 'openai') paused = 'Chat Completion에서만 주입됩니다.';
    else if (!chatKey) paused = '채팅방을 열면 주입됩니다.';
    else if (rule.paused) paused = '이 채팅에서 전체 꺼짐';

    const slots = [];
    let activeCount = 0;
    for (const entry of entries.values()) {
        const { set, ticket, sources } = entry;
        if (entry.excluded && !ticket) continue;
        const effective = entry.excluded ? [] : [...sources];
        if (ticket) effective.push(ONCE_SOURCE);
        // 체크박스의 원래 연결(sources)은 그대로 두고 요약에는 실제 적용만 표시한다.
        if (!entry.excluded) {
            for (const source of sources) setsByScope.get(source.id).push(entry);
        }
        if (paused || !entry.slots.length) continue;
        activeCount++;
        for (const slot of entry.slots) {
            slots.push({ ...slot, setId: set.id, setName: set.name, sources: effective, ticket });
        }
    }
    slots.sort(compareSlots);
    return { targets, setsByScope, entries, slots, activeCount, paused, chatKey, rule, allowOnce };
}

export function getPreviewMessages(ctx = getContext()) {
    return getActivePlan(ctx).slots.map(slot => ({
        ...slot, content: previewText(slot.content, ctx),
    }));
}

/**
 * 모든 위치는 Mini Prompt 주입 전 배열 기준이다. 앞서 삽입한 슬롯 수가
 * 다음 슬롯의 깊이를 바꾸거나, 같은 위치의 순서를 뒤집지 않게 한다.
 * SillyTavern의 메시지 배열 참조와 기존 메시지의 부가 필드를 유지한다.
 * 실제로 넣은 메시지와 그 슬롯을 돌려준다.
 */
export function injectSlots(chat, slots, substitute) {
    const pieces = [];
    if (!slots.length) return pieces;
    const mainEnd = chat[0]?.role === 'system' ? 1 : 0;
    const result = [];
    let cursor = 0;
    for (const slot of slots) {
        let content;
        try {
            content = substitute(slot.content);
        } catch (error) {
            console.warn(LOG_PREFIX_DEV, '매크로 처리 실패로 슬롯 하나를 건너뜁니다.', error);
            continue;
        }
        if (typeof content !== 'string' || !content.trim()) continue;
        let index = 0;
        if (slot.position === 'after_main') index = mainEnd;
        if (slot.position === 'in_chat') {
            index = Math.max(mainEnd, chat.length - slot.depth);
            // 함수 호출과 연속된 tool 응답 사이를 분리하면 일부 API가 요청을 거절한다.
            while (index > mainEnd && chat[index]?.role === 'tool') index--;
        }
        while (cursor < index) result.push(chat[cursor++]);
        const message = { role: slot.role, content };
        result.push(message);
        pieces.push({ slot, message });
    }
    if (!pieces.length) return pieces;
    while (cursor < chat.length) result.push(chat[cursor++]);
    for (let i = 0; i < result.length; i++) chat[i] = result[i];
    return pieces;
}

export function onPromptReady(data) {
    if (data?.dryRun || !Array.isArray(data?.chat)) return;
    try {
        const ctx = getContext();
        const { slots, chatKey, paused } = getActivePlan(ctx, { allowOnce: data.allowOnce === true });
        const pieces = injectSlots(data.chat, slots, text => ctx.substituteParams(text));
        const tickets = new Map(pieces.filter(p => p.slot.ticket).map(p => [p.slot.setId, p.slot.ticket]));
        return { chatKey, tickets, pieces, paused };
    } catch (error) {
        console.error(LOG_PREFIX_DEV, '주입 중 오류', error);
    }
}
