/** 실제로 완료된 이름 변경만 처리한다. 채팅 이동·취소는 매핑을 바꾸지 않는다. */
import { getContext, supportsOnce } from './context.js';
import { confirmSent, finishRequests, markStopped, recordRequest } from './history.js';
import { onPromptReady } from './injection.js';
import { allowsInjection, isReply, trackRequests, watchSlashCommands } from './requests.js';
import { getScopeTargets, finishOnce, migrateChatKey, migrateCharacterKey, migratePresetKey } from './storage.js';

export function setupEventHooks(ctx, refresh) {
    const events = ctx.eventTypes ?? ctx.event_types;
    const on = (name, handler) => {
        if (events[name]) ctx.eventSource.on(events[name], handler);
    };

    const requests = trackRequests(ctx);
    watchSlashCommands(ctx);
    // 슬래시 명령이 나중에 등록되는 환경을 위해 한 번 더 확인한다.
    on('APP_READY', () => watchSlashCommands());

    // 이번 응답 도중 병렬 요청이 있었는지. 그 요청이 끝날 때도 GENERATION_ENDED가 온다.
    let parallel = false;
    // 예약 세트를 넣어 보냈고 아직 답변을 받지 못한 요청
    let pending;
    const release = () => {
        parallel = false;
        pending = undefined;
    };
    const reset = () => {
        requests.clear();
        release();
    };
    ctx.eventSource.on('js_generation_requested', (id, name) => {
        requests.startScript(id, name);
        if (requests.replying || pending) parallel = true;
    });
    ctx.eventSource.on('js_generation_started', id => requests.endScript(id));
    on('GENERATE_AFTER_COMBINE_PROMPTS', data => {
        if (!data?.dryRun) requests.combined();
    });
    on('GENERATION_STARTED', (type, options, dryRun) => {
        if (dryRun) return;
        const replying = requests.replying;
        if (requests.start(type, options?.quiet_prompt) === 'reply') {
            release();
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
        const { chatKey, tickets } = pending;
        release();
        const live = getContext();
        const msg = live.chat?.[index];
        const stream = live.streamingProcessor;
        if (stream?.isStopped || stream?.abortController?.signal?.aborted) return;
        if (!msg || msg.is_user || msg.is_system || typeof msg.mes !== 'string') return;
        const text = msg.mes.trim();
        if (!text || text === '...') return;
        if (getScopeTargets(live).find(t => t.id === 'chat').key !== chatKey) return;
        if (finishOnce(chatKey, tickets)) refresh();
    });
    const inject = (kind, data) => {
        const result = onPromptReady(data);
        if (!result) return;
        recordRequest(kind, result.pieces, result.paused);
        return result;
    };
    // generateRaw도 CHAT_COMPLETION_PROMPT_READY를 보낸다. 일반 채팅의 조립이
    // 끝난 시점을 사용해 독립적인 요약·분류 요청에 채팅 설정이 섞이지 않게 한다.
    if (events.GENERATE_AFTER_DATA) {
        on('GENERATE_AFTER_DATA', (data, dryRun) => {
            if (dryRun) return;
            const kind = requests.identify(data?.prompt);
            if (!allowsInjection(kind)) {
                if (kind !== 'raw') recordRequest(kind, [], '이 종류의 요청에는 넣지 않도록 설정되어 있습니다.');
                return;
            }
            // 답변이 확실할 때만 다음 1회를 넣는다. 구별할 수 없으면 예약을 남긴다.
            const once = kind === 'reply' && supportsOnce(ctx);
            const result = inject(kind, { chat: data?.prompt, allowOnce: once });
            if (kind === 'reply') pending = result?.tickets.size ? result : undefined;
        });
    } else {
        on('CHAT_COMPLETION_PROMPT_READY', data => { inject('unknown', data); });
    }
    on('CHAT_COMPLETION_SETTINGS_READY', data => confirmSent(data?.messages));
    on('CHAT_CHANGED', () => { reset(); refresh(); });
    on('MAIN_API_CHANGED', refresh);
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
