/**
 * 편집·미리보기만으로 setvar, roll, 사용자 정의 매크로 등이 실행되지 않도록 한다.
 * 이름만 읽어 표시하고 전체 매크로 처리는 전송 시 SillyTavern에 맡긴다.
 */
export function previewText(text, ctx) {
    return text.replace(/\{\{\s*(char|user)\s*\}\}/gi, (match, key) =>
        (key.toLowerCase() === 'char' ? ctx.name2 : ctx.name1) || match);
}

/** 토큰 조회로 키 입력을 막지 않는다. 비동기 토크나이저가 없을 때만 길이로 추정한다. */
export async function estimateTokens(text, ctx) {
    if (!text?.trim()) return 0;
    try {
        const count = await ctx.getTokenCountAsync?.(text);
        if (Number.isFinite(count)) return count;
    } catch {
        // 토크나이저가 연결되어 있지 않을 수 있다.
    }
    return Math.ceil(text.length / 3);
}

// 편집기·예산·미리보기에서 겹치는 계산만 공유한다. 완료된 값은 ST 캐시에 맡긴다.
const pending = new Map();
const queue = [];
let running = 0;
const MAX_PARALLEL = 6;

function runCounts() {
    while (running < MAX_PARALLEL && queue.length) {
        const job = queue.shift();
        if (!job.clients.some(current => current())) {
            pending.delete(job.key);
            job.resolve(0);
            continue;
        }
        running++;
        estimateTokens(job.text, job.ctx).then(count => {
            pending.delete(job.key);
            running--;
            job.resolve(count);
            runCounts();
        });
    }
}

export function countSlots(texts, ctx, current = () => true) {
    let model;
    try { model = ctx.getTokenizerModel?.(); } catch { /* 연결 전에는 모델이 없을 수 있다. */ }
    const scope = JSON.stringify([ctx.mainApi, ctx.chatCompletionSettings?.chat_completion_source, model,
        ctx.groupId, ctx.characterId, ctx.chatId]);
    const counts = texts.map(text => {
        if (!text?.trim()) return 0;
        const key = scope + text;
        let job = pending.get(key);
        if (!job) {
            job = { key, text, ctx, clients: [] };
            job.promise = new Promise(resolve => { job.resolve = resolve; });
            pending.set(key, job);
            queue.push(job);
        }
        job.clients.push(current);
        return job.promise;
    });
    runCounts();
    return Promise.all(counts);
}
