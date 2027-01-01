/** 어떤 요청의 프롬프트인지 가려낸다. GENERATE_AFTER_DATA에는 요청 종류가 들어 있지 않다. */
import { getContext } from './context.js';
import { previewText } from './macros.js';
import { getSettings } from './storage.js';

export const REQUEST_LABELS = {
    reply: '답변',
    impersonate: '사칭',
    slash: '슬래시 명령 /gen·/sysgen',
    quiet: '확장의 백그라운드 요청',
    script: '스크립트 요청',
    raw: '스크립트의 독립 요청',
    unknown: '종류를 구별할 수 없는 요청',
};

// 값이 없으면 꺼진 것이다. 기본값을 채워 넣으면 이전 버전의 전체 백업이 복원 검사에서 거부된다.
const OPTIONS = { impersonate: 'injectImpersonate', quiet: 'injectBackground', script: 'injectBackground' };

// 조립 중에 실패한 요청은 끝났다는 신호를 보내지 않는다. 오래된 기록이 이후 응답을 막지 않게 한다.
const STALE_MS = 60000;
// 이보다 짧은 지시문은 채팅 본문과 우연히 겹칠 수 있어 구별 근거로 쓰지 않는다.
const MIN_TEXT = 10;

export function isReply(type) {
    return [undefined, 'normal', 'regenerate', 'swipe', 'continue', 'append', 'appendFinal'].includes(type);
}

/** 시작 신호의 종류만으로 정한 요청 분류. 조용한 요청의 세부 종류는 trackRequests가 구별한다. */
export function kindOf(type) {
    return isReply(type) ? 'reply' : ['impersonate', 'quiet'].includes(type) ? type : 'unknown';
}

/** 구별할 수 없는 요청은 답변일 수도 있으므로 일반 세트를 넣는다. */
export function allowsInjection(kind) {
    if (kind === 'raw') return false;
    return !OPTIONS[kind] || getSettings().ui[OPTIONS[kind]] === true;
}

// 실행 중인 /gen, /sysgen의 프롬프트. 두 명령은 다른 확장의 백그라운드 요청과 같은 함수를 쓴다.
const runningCommands = new Set();
const watched = new WeakSet();

/** 명령의 인자, 반환값, 오류는 그대로 두고 실행 중이라는 사실만 기억한다. 여러 번 불러도 한 번만 적용된다. */
export function watchSlashCommands(ctx = getContext()) {
    return ['gen', 'sysgen'].map(name => {
        const command = ctx.SlashCommandParser?.commands?.[name];
        if (typeof command?.callback !== 'function') return false;
        if (watched.has(command.callback)) return true;
        const original = command.callback;
        command.callback = async function (...args) {
            const running = { text: String(args[1] ?? '') };
            runningCommands.add(running);
            try {
                return await original.apply(this, args);
            } finally {
                runningCommands.delete(running);
            }
        };
        watched.add(command.callback);
        return true;
    }).every(Boolean);
}

function quietKind(text) {
    if ([...runningCommands].some(command => command.text === text)) return 'slash';
    // 명령을 지켜볼 수 없는 환경에서는 /gen일 수도 있다.
    return watchSlashCommands() ? 'quiet' : 'unknown';
}

function messageText({ content }) {
    if (Array.isArray(content)) return content.map(part => part?.text ?? '').join('\n');
    return typeof content === 'string' ? content : '';
}

export function trackRequests(ctx) {
    const hasCombineEvent = !!(ctx.eventTypes ?? ctx.event_types).GENERATE_AFTER_COMBINE_PROMPTS;
    // 프롬프트를 준비 중인 답변 또는 사칭. 동시에 하나뿐이다.
    let main = null;
    let quiets = [];
    const scripts = new Map();
    // SillyTavern 자체 요청만 최종 데이터 전에 GENERATE_AFTER_COMBINE_PROMPTS를 보낸다.
    // JS-Slash-Runner의 요청은 이 신호 없이 GENERATE_AFTER_DATA만 보내므로 둘을 구별할 수 있다.
    let assembling = false;
    // 준비가 겹쳐 어느 쪽인지 가리지 못했다. 다음 답변이 시작될 때까지 단정하지 않는다.
    let contested = false;

    const fresh = item => Date.now() - item.time < STALE_MS;
    const waiting = () => quiets.filter(item => fresh(item) && !item.done);

    function pendingScript() {
        for (const [id, item] of scripts) if (!fresh(item)) scripts.delete(id);
        if (!scripts.size) return null;
        return [...scripts.values()].every(item => item.kind === 'raw') ? 'raw' : 'script';
    }

    return {
        get replying() { return main === 'reply'; },
        clear() {
            main = null;
            quiets = [];
            assembling = contested = false;
        },
        start(type, prompt) {
            if (type !== 'quiet') {
                main = kindOf(type);
                // 가리지 못한 채 끝난 요청이 이번 답변까지 막지 않게 한다.
                if (contested) for (const item of quiets) item.done = true;
                contested = false;
                if (!waiting().length) assembling = false;
                return main;
            }
            const raw = String(prompt ?? '');
            const kind = quietKind(raw);
            // 이름 외의 매크로는 결과를 미리 알 수 없으므로 본문 비교에 쓰지 않는다.
            const shown = previewText(raw, getContext()).trim();
            const text = shown.length < MIN_TEXT || shown.includes('{{') ? '' : shown;
            // 그룹 채팅은 요청 하나에 시작 신호를 두 번 보낸다.
            const same = waiting().find(item => item.kind === kind && item.text === text);
            if (same) same.time = Date.now();
            else quiets.push({ kind, text, time: Date.now(), done: false });
            return kind;
        },
        startScript(id, name) {
            scripts.set(id, { kind: name === 'generateRaw' ? 'raw' : 'script', time: Date.now() });
        },
        endScript(id) { scripts.delete(id); },
        // 조립 시점에 확실히 제외되는 요청에는 메인 위치 표식도 넣지 않는다.
        mayInject() {
            const kinds = waiting().map(q => q.kind);
            if (main) kinds.push(main);
            return kinds.length !== 1 || allowsInjection(kinds[0]);
        },
        combined() { assembling = true; },
        ended() { assembling = false; },
        identify(prompt) {
            const script = pendingScript();
            if (hasCombineEvent && !assembling) {
                // SillyTavern이 만든 데이터가 아니다. 준비 중인 답변의 기록에는 손대지 않는다.
                return script ?? (main || waiting().length ? 'unknown' : 'script');
            }
            quiets = waiting();
            const tail = Array.isArray(prompt) ? prompt.slice(-5).map(messageText).join('\n') : '';
            // 완료한 지시문이 채팅 기록에 남아 있어도 다음 요청의 종류를 바꾸지 않는다.
            const found = quiets.find(item => item.text && tail.includes(item.text));
            if (found) {
                found.done = true;
                assembling = false;
                return found.kind;
            }
            if (script) {
                // 스크립트의 데이터일 수도 있으므로 SillyTavern 요청을 계속 기다린다.
                contested = true;
                main = null;
                return 'unknown';
            }
            assembling = false;
            if (contested || (main && quiets.length)) {
                contested = true;
                main = null;
                return 'unknown';
            }
            if (main) {
                const kind = main;
                main = null;
                return kind;
            }
            if (new Set(quiets.map(item => item.kind)).size !== 1) return 'unknown';
            quiets[0].done = true;
            return quiets[0].kind;
        },
    };
}
