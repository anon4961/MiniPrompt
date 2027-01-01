/** Chat Completion의 완성된 메시지 배열에 Mini Prompt 슬롯을 한 번에 삽입한다. */
import { LOG_PREFIX_DEV, POSITION_LABELS, ROLE_ORDER, usesDepth } from './constants.js';
import { getContext, supportsOnce } from './context.js';
import { getBindings, getScopeTargets, getSettings, getChatRule } from './storage.js';
import { previewText } from './macros.js';
import { rememberPieces } from './pieces.js';

const POSITION_ORDER = Object.keys(POSITION_LABELS);

export function isActiveSlot(slot) {
    return slot.enabled && !!slot.content.trim();
}

function compareSlots(a, b) {
    const position = POSITION_ORDER.indexOf(a.position) - POSITION_ORDER.indexOf(b.position);
    if (position || !usesDepth(a.position)) return position;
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
export function injectSlots(chat, slots, substitute, main) {
    if (!slots.length) return [];
    const first = chat[0]?.role === 'system' ? 1 : 0;
    // 위치를 전달하는 API가 없는 구버전 호스트에서만 종전 동작을 유지한다.
    main ??= { before_main: { index: 0 }, after_main: { index: first } };
    const groups = new Map();
    for (const slot of slots) {
        let point = slot.position === 'in_chat' ? main.in_chat?.(slot.depth) : main[slot.position];
        if (usesDepth(slot.position)) {
            // ST가 채팅 기록의 위치를 알려 주지 않는 요청에서는 채팅 내 슬롯도 전체 끝에서부터 센다.
            point ??= { index: Math.max(first, chat.length - slot.depth) };
            if (!point.line) {
                let { index } = point;
                // 함수 호출과 연속된 tool 응답 사이를 분리하면 일부 API가 요청을 거절한다.
                while (index > first && chat[index]?.role === 'tool') index--;
                point = { index };
            }
        }
        if (!point) continue;
        let content;
        try {
            content = substitute(slot.content);
        } catch (error) {
            console.warn(LOG_PREFIX_DEV, '매크로 처리 실패로 슬롯 하나를 건너뜁니다.', error);
            continue;
        }
        if (typeof content !== 'string' || !content.trim()) continue;
        const { index, line = 0 } = point;
        if (!groups.has(index)) groups.set(index, new Map());
        const cuts = groups.get(index);
        if (!cuts.has(line)) cuts.set(line, []);
        cuts.get(line).push({ slot, message: { role: slot.role, content } });
    }
    if (!groups.size) return [];

    // 메인이 대화 중간에 있으면 Depth 슬롯이 메인보다 앞에 올 수 있다.
    // 합쳐진 메시지를 나눠도 그 이후 슬롯의 Depth는 바뀌지 않는다.
    const result = [];
    const pieces = [];
    for (let i = 0; i <= chat.length; i++) {
        const original = chat[i];
        const cuts = groups.get(i);
        let start = 0;
        let lines;
        if (cuts) {
            for (const cut of [...cuts.keys()].sort((a, b) => a - b)) {
                if (cut) {
                    lines ??= original.content.split('\n');
                    result.push({ ...original, content: lines.slice(start, cut).join('\n') });
                    start = cut;
                }
                for (const piece of cuts.get(cut)) {
                    result.push(piece.message);
                    pieces.push(piece);
                }
            }
        }
        if (i < chat.length) result.push(lines ? { ...original, content: lines.slice(start).join('\n') } : original);
    }
    for (let i = 0; i < result.length; i++) chat[i] = result[i];
    return pieces;
}

/**
 * SillyTavern이 전송하지 않고 프롬프트만 만드는 요청(dry run)에도 같은 자리에 넣는다.
 * 그 결과를 읽는 다른 확장이 실제 요청과 같은 내용을 보게 하기 위함이다.
 * 변수나 난수가 미리 실행되지 않게 이름 매크로만 바꾸고, 기록과 1회 예약은 건드리지 않는다.
 */
export function injectDryRun(chat, { allowOnce, main }) {
    if (!Array.isArray(chat)) return;
    try {
        const ctx = getContext();
        rememberPieces(injectSlots(chat, getActivePlan(ctx, { allowOnce }).slots, text => previewText(text, ctx), main));
    } catch (error) {
        console.error(LOG_PREFIX_DEV, '미리 계산한 프롬프트에 넣는 중 오류', error);
    }
}

export function onPromptReady(data) {
    if (data?.dryRun || !Array.isArray(data?.chat)) return;
    try {
        const ctx = getContext();
        const { slots, chatKey, paused } = getActivePlan(ctx, { allowOnce: data.allowOnce === true });
        const missing = data.main && slots.some(s => !usesDepth(s.position) && !data.main[s.position]);
        const pieces = injectSlots(data.chat, slots, text => ctx.substituteParams(text), data.main);
        rememberPieces(pieces);
        const tickets = new Map(pieces.filter(p => p.slot.ticket).map(p => [p.slot.setId, p.slot.ticket]));
        return { chatKey, tickets, pieces, paused: missing
            ? '메인 위치를 확인할 수 없는 슬롯은 건너뛰었습니다. 프리셋의 Main Prompt를 확인하세요.' : paused };
    } catch (error) {
        console.error(LOG_PREFIX_DEV, '주입 중 오류', error);
    }
}
