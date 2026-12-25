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
