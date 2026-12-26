/** 전체 복원은 개별 세트 불러오기와 달리 ID·메모·범위 연결까지 유지한다. */
import { DATA_VERSION, SETTINGS_KEY } from './constants.js';
import { getContext } from './context.js';
import { getSettings, initSettings, removeLegacyCopies } from './storage.js';

export const BACKUP_TYPE = SETTINGS_KEY + '.Backup';

export function exportBackup() {
    const settings = structuredClone(getSettings());
    removeLegacyCopies(settings);
    // 없는 세트를 가리키는 연결은 주입에 영향이 없지만, 남아 있으면 복원할 때 파일 전체가 거부된다.
    const { sets, bindings } = settings;
    const existing = ids => ids.filter(id => Object.hasOwn(sets, id));
    bindings.global = existing(bindings.global);
    for (const map of [bindings.presets, bindings.characters, bindings.chats]) {
        for (const key of Object.keys(map)) {
            map[key] = existing(map[key]);
            if (!map[key].length) delete map[key];
        }
    }
    const data = { type: BACKUP_TYPE, version: 1, exportDate: new Date().toISOString(), settings };
    // 복원할 수 없는 파일을 정상 백업으로 내주지 않는다.
    readBackup(data);
    return JSON.stringify(data, null, 2);
}

function requireValid(ok, field) {
    if (!ok) throw new Error(`전체 백업의 ${field} 형식이 잘못되었습니다.`);
}

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// 실시간 설정과 분리하여 검증한다. 자동 보정으로 손상된 파일이 빈 설정으로 복원되는 것을 막는다.
export function readBackup(data) {
    if (data?.type !== BACKUP_TYPE || data.version !== 1 || data.settings?.version !== DATA_VERSION) {
        throw new Error('이 버전에서 지원하는 Mini Prompt 전체 백업이 아닙니다.');
    }
    const settings = structuredClone(data.settings);
    removeLegacyCopies(settings);
    let repaired = false;
    initSettings({
        extensionSettings: { [SETTINGS_KEY]: settings },
        saveSettingsDebounced: () => { repaired = true; },
    });
    requireValid(!repaired, '세트, 슬롯 또는 설정');
    const { sets, bindings, chatRules } = settings;
    const validId = id => typeof id === 'string' && id && Object.hasOwn(sets, id);
    for (const key of Object.keys(sets)) requireValid(key && key !== '__proto__', '세트 ID');
    const validList = ids => Array.isArray(ids) && ids.every(validId);
    requireValid(validList(bindings.global), '전역 연결');
    for (const map of [bindings.presets, bindings.characters, bindings.chats]) {
        requireValid(isRecord(map), '범위 연결');
        for (const [key, ids] of Object.entries(map)) {
            requireValid(key && key !== '__proto__' && validList(ids), '범위 연결');
        }
    }
    for (const [key, rule] of Object.entries(chatRules)) {
        requireValid(key.includes('__') && validList(rule.excluded)
            && Object.keys(rule.once).every(validId), '채팅방 설정');
    }
    return settings;
}

export function restoreBackup(data, persist = ctx => ctx.saveSettingsDebounced()) {
    const settings = readBackup(data);
    const ctx = getContext();
    ctx.extensionSettings[SETTINGS_KEY] = settings;
    return persist(ctx);
}

// 1.19.1·1.20.1의 getContext에는 지연 저장만 있다. 전체 복원 때만 즉시 저장을 요청한다.
// ST의 saveSettings는 오류를 내부에서 처리하므로 호출이 끝나도 성공 이벤트까지 확인한다.
export async function saveRestoredSettings(ctx) {
    const { eventSource } = ctx;
    const event = (ctx.eventTypes ?? ctx.event_types)?.SETTINGS_UPDATED;
    const restored = getSettings(ctx);
    let acknowledged = false;
    const confirm = () => { acknowledged = true; };
    try {
        if (event && eventSource?.removeListener) {
            const saveNow = ctx.saveSettings ?? (await import('../../../../../script.js')).saveSettings;
            if (typeof saveNow === 'function') {
                eventSource.on(event, confirm);
                try {
                    await saveNow.call(ctx);
                    if (acknowledged && getSettings(ctx) === restored) return true;
                } finally {
                    eventSource.removeListener(event, confirm);
                }
            }
        }
    } catch (error) {
        console.warn('[Mini Prompt] 즉시 저장을 확인할 수 없어 지연 저장을 요청합니다.', error);
    }
    ctx.saveSettingsDebounced();
    return false;
}

export function backupStats(settings) {
    const { sets, tags, bindings, chatRules } = settings;
    const list = Object.values(sets);
    const links = [bindings.presets, bindings.characters, bindings.chats]
        .flatMap(map => Object.values(map)).reduce((n, ids) => n + ids.length, bindings.global.length);
    return {
        '세트': list.length,
        '슬롯': list.reduce((n, set) => n + set.slots.length, 0),
        '태그': tags.length,
        '범위 연결': links,
        '별도 설정이 있는 채팅방': Object.keys(chatRules).length,
        '다음 응답 예약': Object.values(chatRules).reduce((n, rule) => n + Object.keys(rule.once).length, 0),
    };
}
