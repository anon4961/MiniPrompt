/** 최근 요청에 실제로 넣은 조각. 메모리에만 두고 settings.json에는 저장하지 않는다. */
import { isReply } from './requests.js';

const LIMIT = 5;
let records = [];
let listener = () => {};

export function onHistoryChange(callback) {
    listener = callback;
}

export function getHistory() {
    return records;
}

export function clearHistory() {
    records = [];
    listener();
}

/** @param pieces injectSlots가 배열에 넣은 메시지 객체와 그 슬롯 */
export function recordRequest(kind, pieces, note = '', chat = []) {
    const record = {
        kind, note, time: new Date(), status: 'prepared', done: false,
        pieces: pieces.map(({ slot, message }) => ({
            setId: slot.setId, setName: slot.setName, label: slot.label, position: slot.position, depth: slot.depth,
            role: slot.role, once: !!slot.ticket, missing: false, text: message.content, message,
        })),
    };
    // 같은 문장이 원래 대화에도 있으면 복제된 조각으로 잘못 세지 않는다.
    if (pieces.length) {
        record.originals = new WeakSet(chat.filter(m => m && typeof m === 'object'));
        for (const { message } of pieces) record.originals.delete(message);
    }
    records.unshift(record);
    if (records.length > LIMIT) {
        // 백그라운드 요청이 이어져도 마지막 답변의 기록은 남긴다.
        const last = records.length - 1;
        const latestReply = records.findIndex(record => record.kind === 'reply');
        records.splice(latestReply === last ? last - 1 : last, 1);
    }
    listener();
    return record;
}

/** 전송 직전의 본문과 대조한다. 그 사이 다른 확장이 고치거나 뺐다면 그 결과를 기록한다. */
export function confirmSent(messages, type, pending) {
    if (!Array.isArray(messages)) return;
    const available = new Set(messages.filter(m => m && typeof m === 'object'));
    // 병렬 요청이 먼저 끝나면 GENERATION_ENDED가 이 응답의 본문 대조보다 빠를 수 있다.
    const candidates = records.filter(r => r.status === 'prepared' && (!r.done || r === pending) && r.pieces.length);
    // 호스트는 배열을 새로 만들지만 보통 메시지 객체는 유지한다.
    const record = candidates.find(r => r.pieces.some(p => available.has(p.message)))
        ?? candidates.find(r => messages.some(m => r.originals.has(m)))
        ?? candidates.find(r => type == null || (r.kind === 'reply' && isReply(type))
            || r.kind === type || (type === 'quiet' && r.kind === 'slash') || r.kind === 'unknown');
    if (!record) return;

    // 모든 원본 객체를 먼저 배정한 뒤, 남은 복사본만 역할과 본문으로 한 번씩 대조한다.
    const matched = record.pieces.map(p => available.delete(p.message) ? p.message : null);
    if (matched.includes(null)) {
        const copies = new Map();
        for (const m of available) {
            if (record.originals.has(m) || typeof m.content !== 'string') continue;
            const key = m.role + '\n' + m.content;
            if (!copies.has(key)) copies.set(key, []);
            copies.get(key).push(m);
        }
        record.pieces.forEach((p, i) => {
            matched[i] ??= copies.get(p.message.role + '\n' + p.message.content)?.pop();
        });
    }
    record.pieces.forEach((piece, i) => {
        const sent = matched[i];
        const content = Array.isArray(sent?.content)
            ? sent.content.map(part => part?.text ?? '').join('\n')
            : sent?.content;
        piece.missing = typeof content !== 'string' || !content.trim();
        if (!piece.missing) piece.text = content;
        if (typeof sent?.role === 'string') piece.role = sent.role;
    });
    record.status = record.pieces.every(p => p.missing) ? 'unconfirmed' : 'sent';
    listener();
    return record;
}

export function finishRequests() {
    for (const record of records) record.done = true;
}

export function markStopped(fromScript) {
    const stopped = records.filter(r => !r.done && (r.kind === 'script') === fromScript);
    if (!stopped.length) return;
    for (const record of stopped) {
        record.status = 'stopped';
        record.done = true;
    }
    listener();
}
