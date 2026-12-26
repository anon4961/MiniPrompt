/**
 * ST는 Chat Completion을 만들면서 main의 식별자를 버린다. 작가노트와 같은
 * 경로로 위치만 받아 두고, 요청 종류가 확정된 뒤에 실제 슬롯을 한 번 넣는다.
 * 등록할 때는 슬롯 원문·매크로·세트 ID 등 사용자 정보를 넘기지 않는다.
 */
import { LOG_PREFIX_DEV } from './constants.js';
import { getContext } from './context.js';

const POSITIONS = { before_main: 2, after_main: 0 }; // BEFORE_PROMPT, IN_PROMPT

export function trackMainPositions(ctx) {
    const events = ctx.eventTypes ?? ctx.event_types;
    if (!events.GENERATE_AFTER_COMBINE_PROMPTS || !events.GENERATE_AFTER_DATA ||
        !events.CHAT_COMPLETION_PROMPT_READY || typeof ctx.setExtensionPrompt !== 'function' || !ctx.extensionPrompts) return;

    const nonce = Array.from(crypto.getRandomValues(new Uint16Array(3)), n => n.toString(16).padStart(4, '0')).join('');
    const markers = { before_main: 'MPB' + nonce, after_main: 'MPA' + nonce };
    const pending = new Map();
    let captured = new WeakMap();
    let used = false;

    function remove(key, registration) {
        const { prompts, filter } = registration;
        if (prompts[key]?.filter === filter) delete prompts[key];
        if (pending.get(key) === registration) pending.delete(key);
    }

    function unregister() {
        for (const [key, registration] of pending) remove(key, registration);
    }

    function clear() {
        unregister();
        captured = new WeakMap();
    }

    function prepare(slots) {
        const live = getContext();
        const prompts = live.extensionPrompts;
        if (!prompts || live.mainApi !== 'openai') return;
        try {
            for (const [side, position] of Object.entries(POSITIONS)) {
                if (!slots.some(slot => slot.position === side)) continue;
                const key = 'MiniPrompt_' + markers[side];
                const active = pending.get(key);
                if (active && prompts[key]?.filter === active.filter) {
                    // 두 요청이 모두 조립을 시작한 뒤에 표식을 읽는 경우.
                    active.remaining++;
                    continue;
                }
                if (Object.hasOwn(prompts, key)) continue;
                // ST는 filter 호출 전에 해당 항목을 지역 변수에 확보한다.
                // 읽히는 즉시 등록을 해제해 다른 요청이나 확장에 남기지 않는다.
                const registration = {
                    prompts, remaining: 1,
                    filter() {
                        if (--registration.remaining === 0) remove(key, registration);
                        return true;
                    },
                };
                used = true;
                pending.set(key, registration);
                live.setExtensionPrompt(key, markers[side], position, 0, false, 0, registration.filter);
            }
        } catch (error) {
            clear();
            console.warn(LOG_PREFIX_DEV, '메인 프롬프트 위치를 확인할 수 없습니다.', error);
        }
    }

    function removeMarkers(text) {
        return text.replaceAll(markers.before_main, '').replaceAll(markers.after_main, '');
    }

    // 같은 역할의 메시지를 합치는 옵션과 In-chat 메인은 표식을 한 줄로 합친다.
    // 원래 줄바꿈을 복원하고, 실제 주입이 필요한 경우에만 그 경계를 다시 나눈다.
    function strip(chat) {
        if (!used || !Array.isArray(chat)) return;
        const points = {};
        let found = false;
        let write = 0;
        for (const message of chat) {
            const content = message?.content;
            if (Array.isArray(content)) {
                for (const part of content) {
                    if (typeof part?.text === 'string' && part.text.includes(nonce)) part.text = removeMarkers(part.text);
                }
            } else if (typeof content === 'string' && content.includes(nonce)) {
                const lines = [];
                const sides = [];
                for (const line of content.split('\n')) {
                    const side = line === markers.before_main ? 'before_main' : line === markers.after_main ? 'after_main' : null;
                    if (!side) {
                        // 다른 확장이 텍스트를 합쳐 경계가 사라지면 표식만 지운다.
                        lines.push(removeMarkers(line));
                        continue;
                    }
                    found = true;
                    // 표식이 복제되면 어느 쪽이 원본인지 단정하지 않는다.
                    points[side] = side in points ? null : { index: write, line: lines.length };
                    sides.push(side);
                }
                if (!lines.length) continue;
                message.content = lines.join('\n');
                for (const side of sides) {
                    const point = points[side];
                    if (!point?.line) continue;
                    if (point.line === lines.length) {
                        point.index++;
                        point.line = 0;
                    } else {
                        point.content = message.content;
                    }
                }
            }
            if (chat[write] !== message) chat[write] = message;
            write++;
        }
        if (!found) return;
        chat.length = write;
        for (const [side, point] of Object.entries(points)) {
            if (!point) continue;
            // 다른 리스너가 앞에 메시지를 더해도 원래 대상 옆에 붙인다.
            point.after = !point.line && point.index > 0 && (side === 'after_main' || point.index === write);
            point.target = chat[point.index - Number(point.after)];
        }
        return points;
    }

    function capture(data) {
        const points = strip(data?.chat);
        if (used && Array.isArray(data?.chat) && !data.dryRun) captured.set(data.chat, points ?? {});
    }

    function take(chat) {
        const points = captured.get(chat) ?? strip(chat) ?? {};
        captured.delete(chat);
        for (const [side, point] of Object.entries(points)) {
            if (!point) continue;
            if (!point.target && !chat.length) continue; // 비활성 메인의 빈 자리만 남았던 경우
            const index = chat.indexOf(point.target);
            if (index < 0 || (point.line && point.content !== point.target.content)) {
                delete points[side];
            } else {
                point.index = index + Number(point.after);
            }
        }
        return points;
    }

    return { prepare, capture, take, clear, unregister, strip };
}
