/** 최근 요청에 실제로 넣은 조각. 메모리에만 두고 settings.json에는 저장하지 않는다. */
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
export function recordRequest(kind, pieces, note = '') {
    records.unshift({
        kind, note, time: new Date(), status: 'prepared', done: false,
        pieces: pieces.map(({ slot, message }) => ({
            setName: slot.setName, label: slot.label, position: slot.position, depth: slot.depth,
            role: slot.role, once: !!slot.ticket, missing: false, text: message.content, message,
        })),
    });
    if (records.length > LIMIT) {
        // 백그라운드 요청이 이어져도 마지막 답변의 기록은 남긴다.
        const last = records.length - 1;
        const latestReply = records.findIndex(record => record.kind === 'reply');
        records.splice(latestReply === last ? last - 1 : last, 1);
    }
    listener();
}

/** 전송 직전의 본문과 대조한다. 그 사이 다른 확장이 고치거나 뺐다면 그 결과를 기록한다. */
export function confirmSent(messages) {
    if (!Array.isArray(messages)) return;
    const find = piece => messages.find(m => m === piece.message)
        ?? messages.find(m => m?.role === piece.role && m.content === piece.message.content);
    const record = records.find(r => r.status === 'prepared' && r.pieces.some(find));
    if (!record) return;
    for (const piece of record.pieces) {
        const sent = find(piece);
        piece.missing = !sent;
        if (typeof sent?.content === 'string') piece.text = sent.content;
    }
    record.status = 'sent';
    listener();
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
