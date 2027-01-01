/**
 * ST는 Chat Completion을 만들면서 main의 식별자를 버린다. 작가노트와 같은
 * 경로로 위치만 받아 두고, 요청 종류가 확정된 뒤에 실제 슬롯을 한 번 넣는다.
 * 등록할 때는 슬롯 원문·매크로·세트 ID 등 사용자 정보를 넘기지 않는다.
 *
 * 채팅 내 Depth도 같은 방식으로 받는다. 완성된 배열에서는 채팅 기록과 프리셋이
 * 그 아래에 둔 프롬프트, 작가노트를 구별할 수 없어 끝에서부터 세면 위치가 밀린다.
 */
import { LOG_PREFIX_DEV } from './constants.js';
import { getContext } from './context.js';
import { previewText } from './macros.js';

const POSITIONS = { before_main: 2, after_main: 0 }; // BEFORE_PROMPT, IN_PROMPT
const IN_CHAT = 1;

export function trackMainPositions(ctx) {
    const events = ctx.eventTypes ?? ctx.event_types;
    if (!events.GENERATE_AFTER_COMBINE_PROMPTS || !events.GENERATE_AFTER_DATA ||
        !events.CHAT_COMPLETION_PROMPT_READY || typeof ctx.setExtensionPrompt !== 'function' || !ctx.extensionPrompts) return;

    const nonce = Array.from(crypto.getRandomValues(new Uint16Array(3)), n => n.toString(16).padStart(4, '0')).join('');
    const markers = { before_main: 'MPB' + nonce, after_main: 'MPA' + nonce };
    const depthMarker = depth => `MPD${nonce}d${depth}d`;
    const anyMarker = new RegExp(`MP(?:[AB]${nonce}|D${nonce}d\\d+d)`, 'g');
    const pending = new Map();
    // 조립된 메시지 → 그 요청에 등록했던 표식들
    const placeholders = new WeakMap();
    let latest = [];
    let captured = new WeakMap();
    let used = false;
    // '빈 메시지 대체' 설정을 쓸 때 채팅 기록의 끝을 찾는 기준 Depth
    let anchor = 1;

    function remove(key, registration) {
        const { prompts, filter } = registration;
        if (prompts[key]?.filter === filter) delete prompts[key];
        if (pending.get(key) === registration) pending.delete(key);
    }

    function unregister() {
        for (const [key, registration] of pending) remove(key, registration);
    }

    /** dry run은 끝나도 GENERATION_ENDED가 오지 않는다. 읽히지 않은 표식만 지우고, 실제 요청과 함께 쓰는 것은 남긴다. */
    function endDryRun() {
        for (const [key, registration] of pending) if (!registration.real) remove(key, registration);
    }

    function clear() {
        unregister();
        captured = new WeakMap();
    }

    /** @param continuing 이어쓰기 요청인지 @param dry 전송하지 않고 프롬프트만 만드는 요청인지 */
    function prepare(slots, continuing, dry = false) {
        latest = [];
        const live = getContext();
        const prompts = live.extensionPrompts;
        if (!prompts || live.mainApi !== 'openai') return;
        try {
            const wanted = Object.keys(POSITIONS).filter(side => slots.some(slot => slot.position === side))
                .map(side => ['MiniPrompt_' + markers[side], markers[side], POSITIONS[side], 0]);
            const depths = new Set(slots.filter(slot => slot.position === 'in_chat').map(slot => slot.depth));
            if (depths.size) {
                const { send_if_empty, continue_prefill } = live.chatCompletionSettings ?? {};
                // 프리필을 쓰지 않는 이어쓰기는 마지막 메시지를 채팅 기록에서 빼내 맨 뒤로 옮긴다.
                anchor = continuing && !continue_prefill ? 2 : 1;
                // 깊은 위치가 컨텍스트 한도로 잘려도 채팅 기록을 찾을 수 있게 항상 등록한다.
                depths.add(anchor);
                // 채팅 기록이 표식으로 끝나면 ST가 마지막 메시지를 Assistant로 보지 않아
                // '빈 메시지 대체' 문구를 넣지 않는다. 이 설정을 쓰면 등록하지 않고 계산한다.
                if (send_if_empty) for (let depth = 0; depth < anchor; depth++) depths.delete(depth);
            }
            // ST는 같은 깊이의 확장 프롬프트를 키 순서로 합친다. 작가노트와 월드 인포를 나누지 않게 뒤에 둔다.
            for (const depth of depths) wanted.push(['zz_MiniPrompt_' + depthMarker(depth), depthMarker(depth), IN_CHAT, depth]);
            latest = wanted.map(([key, value, position, depth]) => ({ key, value, position, depth, role: 0 }));
            for (const [key, marker, position, depth] of wanted) {
                const active = pending.get(key);
                if (active && prompts[key]?.filter === active.filter) {
                    // 두 요청이 모두 조립을 시작한 뒤에 표식을 읽는 경우.
                    active.remaining++;
                    active.real ||= !dry;
                    continue;
                }
                if (Object.hasOwn(prompts, key)) continue;
                // ST는 filter 호출 전에 해당 항목을 지역 변수에 확보한다.
                // 읽히는 즉시 등록을 해제해 다른 요청이나 확장에 남기지 않는다.
                const registration = {
                    prompts, real: !dry, remaining: 1,
                    filter() {
                        if (--registration.remaining === 0) remove(key, registration);
                        return true;
                    },
                };
                used = true;
                pending.set(key, registration);
                live.setExtensionPrompt(key, marker, position, depth, false, 0, registration.filter);
            }
        } catch (error) {
            clear();
            console.warn(LOG_PREFIX_DEV, '프롬프트를 넣을 위치를 확인할 수 없습니다.', error);
        }
    }

    function removeMarkers(text) {
        return text.replace(anyMarker, '');
    }

    /** 표식만 있는 줄이면 위치 이름을, 채팅 내 위치는 Depth 숫자를 돌려준다. */
    function sideOf(line) {
        if (line === markers.before_main) return 'before_main';
        if (line === markers.after_main) return 'after_main';
        const depth = line.startsWith('MPD' + nonce) ? line.slice(3 + nonce.length + 1, -1) : '';
        return depth && line === depthMarker(depth) ? depth : null;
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
                    const side = sideOf(line);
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
            // Depth 0은 프리셋 하단의 프롬프트가 아니라 마지막 채팅 메시지를 따라간다.
            point.after = !point.line && point.index > 0 && (side === 'after_main' || side === '0' || point.index === write);
            point.target = chat[point.index - Number(point.after)];
            point.fromEnd = chat.length - point.index;
        }
        return points;
    }

    function capture(data) {
        const points = strip(data?.chat);
        if (!used || !Array.isArray(data?.chat)) return;
        captured.set(data.chat, points ?? {});
        if (points) for (const message of data.chat) placeholders.set(message, latest);
    }

    /** 채팅 기록이 시작되는 위치. 컨텍스트 한도로 앞부분이 잘리면 깊은 표식도 함께 빠진다. */
    function historyTop(chat, limit) {
        const live = getContext();
        const { new_chat_prompt, new_group_chat_prompt } = live.chatCompletionSettings ?? {};
        const isGroup = live.groupId != null && live.groupId !== '';
        const heading = previewText((isGroup ? new_group_chat_prompt : new_chat_prompt) ?? '', live);
        const before = chat.slice(0, limit);
        const top = heading ? before.findLastIndex(m => m?.role === 'system' && m.content === heading) + 1 : 0;
        if (top) return top;
        // '새 채팅' 문구를 찾을 수 없는 프리셋에서는 앞쪽 System 프롬프트가 끝나는 곳을 사용한다.
        const dialogue = before.findIndex(m => m?.role !== 'system');
        return dialogue < 0 ? limit : dialogue;
    }

    /** 마지막 채팅 메시지의 뒤. '빈 메시지 대체' 때문에 표식을 등록하지 않은 경우에만 사용한다. */
    function historyEnd(chat, point) {
        const live = getContext();
        // 첫 메시지를 이어 쓰면 채팅 기록에 남는 메시지가 없다.
        if (live.chat?.filter(m => !m.is_system).length < anchor) return point;
        let end = point.index + Number(!!point.line);
        while (chat[end]?.role === 'system') end++;
        end++;
        while (chat[end]?.role === 'tool') end++;
        const filler = live.chatCompletionSettings?.send_if_empty;
        if (filler && chat[end]?.role === 'user' && chat[end].content === filler) end++;
        return { index: Math.min(end, chat.length) };
    }

    /** 채팅 기록의 위치를 확인하지 못한 요청이면 undefined를 돌려준다. */
    function inChat(chat, points) {
        const found = Object.keys(points).filter(side => !(side in POSITIONS) && points[side]).map(Number);
        if (!found.length) return;
        return depth => {
            if (points[depth]) return points[depth];
            if (depth < anchor && points[anchor]) return historyEnd(chat, points[anchor]);
            return { index: historyTop(chat, Math.min(...found.map(d => points[d].index))) };
        };
    }

    function take(chat) {
        const points = captured.get(chat) ?? strip(chat) ?? {};
        captured.delete(chat);
        for (const [side, point] of Object.entries(points)) {
            if (!point) continue;
            if (!point.target && !chat.length) continue; // 비활성 메인의 빈 자리만 남았던 경우
            const index = chat.indexOf(point.target);
            if (index < 0 || (point.line && point.content !== point.target.content)) {
                // 다른 확장이 메시지를 바꿔 넣었다. 메인은 추측하지 않고, 채팅 내 위치는 끝에서의 거리를 유지한다.
                points[side] = side in POSITIONS ? undefined : { index: Math.max(0, chat.length - point.fromEnd) };
            } else {
                point.index = index + Number(point.after);
            }
        }
        if (Array.isArray(chat)) points.in_chat = inChat(chat, points);
        return points;
    }

    return { prepare, capture, take, clear, unregister, endDryRun, strip, placeholders };
}
