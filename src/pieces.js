/**
 * 프롬프트를 분석하는 다른 확장이 Mini Prompt 조각을 구별할 수 있게 한다.
 * 요청을 받았을 때만 답하며, 전송되는 메시지에는 아무 표시도 남기지 않는다.
 */
import { LOG_PREFIX_DEV, usesDepth } from './constants.js';

export const COLLECT_EVENT = 'prompt_pieces_collect';
const known = new WeakMap();

export function rememberPieces(pieces) {
    for (const { slot, message } of pieces) known.set(message, slot);
}

/**
 * @param ask { messages, pieces, placeholders } messages의 객체 중 Mini Prompt가 넣은 것을 pieces에 추가한다.
 *   placeholders에는 그 요청을 조립할 때 잠시 등록한 위치 표식을 extensionPrompts의 항목과 같은 형식으로 추가한다.
 * @param markers 조립된 메시지 → 표식 목록 (WeakMap)
 */
export function describePieces(ask, markers) {
    try {
        if (!Array.isArray(ask?.messages)) return;
        const assembled = ask.messages.find(message => markers?.has(message));
        if (assembled && Array.isArray(ask.placeholders)) ask.placeholders.push(...markers.get(assembled).map(item => ({ ...item })));
        if (!Array.isArray(ask.pieces)) return;
        for (const message of ask.messages) {
            const slot = known.get(message);
            if (!slot) continue;
            const depth = usesDepth(slot.position);
            ask.pieces.push({
                message, source: 'Mini Prompt', id: slot.id, name: slot.label, group: slot.setName,
                position: slot.position, depth: depth ? slot.depth : null, order: depth ? slot.order : null,
                role: slot.role, once: !!slot.ticket, template: slot.content,
            });
        }
    } catch (error) {
        console.warn(LOG_PREFIX_DEV, '조각 정보를 전달하지 못했습니다.', error);
    }
}
