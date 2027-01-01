/** 요청 분류와 예약 소모, 채팅 전환과 이름 변경을 호스트 이벤트에 연결한다. */
import { getContext, supportsOnce } from './context.js';
import { confirmSent, finishRequests, markStopped, recordRequest } from './history.js';
import { getActivePlan, injectDryRun, onPromptReady } from './injection.js';
import { trackMainPositions } from './main-position.js';
import { COLLECT_EVENT, describePieces } from './pieces.js';
import { allowsInjection, isReply, kindOf, trackRequests, watchSlashCommands } from './requests.js';
import { getScopeTargets, rememberOpenRoom, finishOnce, migrateChatKey, migrateCharacterKey, migratePresetKey } from './storage.js';

const hooked = new WeakSet();

export function setupEventHooks(ctx, refresh) {
    watchSlashCommands(ctx);
    if (hooked.has(ctx.eventSource)) return;
    hooked.add(ctx.eventSource);
    rememberOpenRoom(ctx);
    const events = ctx.eventTypes ?? ctx.event_types;
    const on = (name, handler) => {
        if (events[name]) ctx.eventSource.on(events[name], handler);
    };

    const requests = trackRequests(ctx);
    const positions = trackMainPositions(ctx);
    if (positions) {
        on('CHAT_COMPLETION_PROMPT_READY', positions.capture);
        ctx.eventSource.makeFirst?.(events.CHAT_COMPLETION_PROMPT_READY, positions.capture);
    }
    // 슬래시 명령이 나중에 등록되는 환경을 위해 한 번 더 확인한다.
    on('APP_READY', () => watchSlashCommands());

    // 이번 응답 도중 병렬 요청이 있었는지. 그 요청이 끝날 때도 GENERATION_ENDED가 온다.
    let parallel = false;
    // 예약 세트를 넣어 보냈고 아직 답변을 받지 못한 요청
    let pending;
    let continuation;
    let continuing = false;
    // 전송하지 않고 프롬프트만 만드는 요청(dry run)의 종류
    let dryType;
    const release = () => {
        parallel = false;
        pending = undefined;
        continuation = undefined;
    };
    const reset = () => {
        positions?.clear();
        requests.clear();
        release();
    };
    ctx.eventSource.on('js_generation_requested', (id, name) => {
        requests.startScript(id, name);
        if (requests.replying || pending) parallel = true;
    });
    ctx.eventSource.on('js_generation_started', id => requests.endScript(id));
    const prepare = data => {
        const dry = data?.dryRun;
        if (!dry) requests.combined();
        if (!positions || !(dry ? allowsInjection(kindOf(dryType)) : requests.mayInject())) return;
        const allowOnce = dry ? isReply(dryType) : requests.replying;
        positions.prepare(getActivePlan(getContext(), { allowOnce }).slots, dry ? dryType === 'continue' : continuing, dry);
    };
    on('GENERATE_AFTER_COMBINE_PROMPTS', prepare);
    if (positions) ctx.eventSource.makeLast?.(events.GENERATE_AFTER_COMBINE_PROMPTS, prepare);
    ctx.eventSource.on(COLLECT_EVENT, ask => describePieces(ask, positions?.placeholders));
    on('GENERATION_STARTED', (type, options, dryRun) => {
        if (dryRun) {
            dryType = type;
            return;
        }
        const replying = requests.replying;
        continuing = type === 'continue';
        if (requests.start(type, options?.quiet_prompt) === 'reply') {
            release();
            if (['continue', 'append', 'appendFinal'].includes(type)) {
                const last = getContext().chat?.at(-1);
                if (last && !last.is_user && !last.is_system && typeof last.mes === 'string') {
                    continuation = { message: last, text: last.mes };
                }
            }
            return;
        }
        // quiet 요청(/gen, 다른 확장)은 응답과 병렬로 실행될 수 있다. 진행 중인 응답의 예약 상태를 지우지 않는다.
        if (replying || pending) parallel = true;
    });
    on('GENERATION_STOPPED', scriptId => {
        markStopped(scriptId !== undefined);
        // JS-Slash-Runner는 자기 요청만 멈출 때 ID를 함께 보낸다. 진행 중인 답변과는 관계없다.
        if (scriptId === undefined) reset();
        else requests.endScript(scriptId);
    });
    // 스트리밍은 ENDED 뒤에 MESSAGE_RECEIVED를 보낸다. 다른 확장이 수신
    // 처리를 늦추더라도 완료된 스트림의 예약을 남겨 둔다.
    on('GENERATION_ENDED', () => {
        positions?.unregister();
        finishRequests();
        requests.ended();
        if (!pending) return;
        // 병렬 요청이 먼저 끝난 신호일 수 있다. 실패했다면 다음 응답 시작 때 정리된다.
        if (parallel) return;
        const stream = getContext().streamingProcessor;
        if (stream?.isFinished && !stream.isStopped && !stream.abortController?.signal?.aborted) return;
        const sent = pending;
        setTimeout(() => {
            if (pending === sent) release();
        }, 0);
    });
    on('MESSAGE_RECEIVED', (index, type) => {
        if (!pending || !isReply(type)) return;
        const { chatKey, tickets, previous } = pending;
        release();
        const live = getContext();
        const msg = live.chat?.[index];
        const stream = live.streamingProcessor;
        if (stream?.isStopped || stream?.abortController?.signal?.aborted) return;
        if (!msg || msg.is_user || msg.is_system || typeof msg.mes !== 'string') return;
        // appendFinal과 스트리밍 완료 이벤트는 기존 본문을 포함한다.
        let text = msg.mes.trim();
        if (previous && (msg === previous.message || previous.inPrompt || stream?.continueMessage === previous.text)) {
            const original = previous.text.trim();
            if (text.startsWith(original)) text = text.slice(original.length).trim();
        }
        if (!text || text === '...') return;
        if (getScopeTargets(live).find(t => t.id === 'chat').key !== chatKey) return;
        if (finishOnce(chatKey, tickets)) refresh();
    });
    const confirm = data => {
        positions?.strip(data?.messages);
        const record = confirmSent(data?.messages, data?.type, pending?.record);
        if (!pending || record !== pending.record) return;
        // 같은 세트의 슬롯이 하나라도 최종 본문에 남으면 해당 예약만 사용한다.
        const included = new Set(record.pieces.filter(p => p.once && !p.missing).map(p => p.setId));
        for (const id of pending.tickets.keys()) if (!included.has(id)) pending.tickets.delete(id);
    };
    on('CHAT_COMPLETION_SETTINGS_READY', confirm);
    const inject = (kind, data) => {
        const result = onPromptReady(data);
        if (!result) return;
        result.record = recordRequest(kind, result.pieces, result.paused, data.chat);
        // 다른 확장이 등록한 설정 변경 리스너의 처리 결과까지 대조한다.
        if (result.pieces.length && events.CHAT_COMPLETION_SETTINGS_READY) {
            ctx.eventSource.makeLast?.(events.CHAT_COMPLETION_SETTINGS_READY, confirm);
        }
        return result;
    };
    // generateRaw도 CHAT_COMPLETION_PROMPT_READY를 보낸다. 일반 채팅의 조립이
    // 끝난 시점을 사용해 독립적인 요약·분류 요청에 채팅 설정이 섞이지 않게 한다.
    if (events.GENERATE_AFTER_DATA) {
        on('GENERATE_AFTER_DATA', (data, dryRun) => {
            const main = positions?.take(data?.prompt);
            if (dryRun) {
                positions?.endDryRun();
                if (allowsInjection(kindOf(dryType))) injectDryRun(data?.prompt, { allowOnce: isReply(dryType) && supportsOnce(ctx), main });
                return;
            }
            const kind = requests.identify(data?.prompt);
            if (!allowsInjection(kind)) {
                if (kind !== 'raw') recordRequest(kind, [], '이 종류의 요청에는 넣지 않도록 설정되어 있습니다.');
                return;
            }
            // 답변이 확실할 때만 다음 1회를 넣는다. 구별할 수 없으면 예약을 남긴다.
            const once = kind === 'reply' && supportsOnce(ctx);
            if (once && continuation) {
                continuation.inPrompt = Array.isArray(data?.prompt) && data.prompt.some(m =>
                    m?.role === 'assistant' && m.content === continuation.text);
            }
            const result = inject(kind, { chat: data?.prompt, allowOnce: once, main });
            if (kind === 'reply') {
                pending = result?.tickets.size ? { ...result, previous: continuation } : undefined;
                continuation = undefined;
            }
        });
    } else {
        on('CHAT_COMPLETION_PROMPT_READY', data => { inject('unknown', data); });
    }
    on('CHAT_CHANGED', () => {
        reset();
        rememberOpenRoom();
        refresh();
    });
    on('MAIN_API_CHANGED', () => { positions?.clear(); refresh(); });
    on('PRESET_CHANGED', refresh);
    // 구버전은 PRESET_CHANGED 없이 이 이벤트만 보낸다.
    if (!events.PRESET_CHANGED) on('OAI_PRESET_CHANGED_AFTER', refresh);
    on('PRESET_RENAMED', ({ apiId, oldName, newName }) => {
        if (apiId !== 'openai') return;
        migratePresetKey(oldName, newName);
        refresh();
    });
    // 연결은 남긴다. 같은 이름의 프리셋을 다시 가져오면 그대로 적용된다.
    on('PRESET_DELETED', refresh);
    on('CHARACTER_RENAMED', (oldAvatar, newAvatar) => {
        migrateCharacterKey(oldAvatar, newAvatar);
        refresh();
    });
    on('CHAT_RENAMED', ({ avatarId, groupId, oldFileName, newFileName }) => {
        const charKey = groupId != null && groupId !== '' ? 'group_' + groupId : avatarId;
        const stripExtension = file => file?.replace(/\.jsonl$/i, '');
        // ST 1.19.1은 서버가 정리한 실제 파일명이 아니라 입력한 이름을 보낸다.
        // 서버(sanitize-filename)가 지우는 문자를 똑같이 지워 실제 채팅 ID에 맞춘다.
        const savedName = file => stripExtension(file)?.replace(/[/?<>\\:*|"\x00-\x1f\x80-\x9f]/g, '');
        migrateChatKey(charKey, stripExtension(oldFileName), savedName(newFileName));
        refresh();
    });
}
