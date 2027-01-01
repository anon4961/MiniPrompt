/**
 * Mini Prompt - Export / Import
 */

import { BACKUP_TYPE, readBackup } from './backup.js';
import {
    EXPORT_TYPE,
    DATA_VERSION,
    LOG_PREFIX_DEV,
    generateId,
    normalizeSlot,
    usesDepth,
} from './constants.js';
import {
    getSet,
    getAllSets,
    addSetObject,
    bindSet,
    save,
    getSettings,
} from './storage.js';

/**
 * 슬롯 세트를 export 객체로 변환
 */
function setToExportFormat(set) {
    return {
        type: EXPORT_TYPE,
        version: DATA_VERSION,
        exportDate: new Date().toISOString(),
        name: set.name,
        tags: Array.isArray(set.tags) ? [...set.tags] : [],
        note: set.note || '',
        prompts: (set.slots || []).map(slot => ({
            id: slot.id,
            name: slot.label,
            enabled: slot.enabled,
            content: slot.content,
            note: slot.note || '',
            role: slot.role,
            injection_position: usesDepth(slot.position) ? 1 : 0,
            injection_depth: slot.depth,
            injection_order: slot.order,
            position_raw: slot.position,
        })),
    };
}

/**
 * Export 객체를 세트 구조로 변환
 */
function importFormatToSet(data) {
    if (!data || data.type !== EXPORT_TYPE) {
        throw new Error(`잘못된 파일 형식입니다 (type: ${data?.type})`);
    }
    if (!Array.isArray(data.prompts)) {
        throw new Error('prompts 배열이 없습니다');
    }

    const slots = data.prompts.map(p => ({
        id: generateId('slot'),
        ...normalizeSlot({
            label: p.name || '이름 없음',
            enabled: p.enabled,
            content: p.content,
            note: p.note,
            role: p.role,
            position: p.position_raw || (Number(p.injection_position) === 1 ? 'in_chat' : 'before_main'),
            depth: p.injection_depth,
            order: p.injection_order,
        }),
    }));

    // 파일에 태그가 있으면 메모 끝에 참고로만 남기고, 태그 자체는 붙이지 않음
    // (남의 태그 체계가 내 목록에 멋대로 생기는 것을 방지 — 필요하면 사용자가 직접 지정)
    const importedTags = Array.isArray(data.tags) ? data.tags.filter(t => typeof t === 'string' && t) : [];
    let note = typeof data.note === 'string' ? data.note : '';
    if (importedTags.length > 0) {
        const hint = `[불러온 파일의 태그: ${importedTags.join(', ')}]`;
        note = note ? `${note}\n${hint}` : hint;
    }

    return {
        id: generateId('set'),
        name: data.name || 'Imported Set',
        tags: [],
        note: note,
        slots: slots,
        createdAt: Date.now(),
        updatedAt: Date.now(),
    };
}

/**
 * 단일 세트 export → JSON 문자열
 */
export function exportSet(setId) {
    const set = getSet(setId);
    if (!set) return null;
    const exportData = setToExportFormat(set);
    return JSON.stringify(exportData, null, 2);
}

/**
 * 파일 다운로드 트리거
 */
export function downloadAsFile(filename, jsonString) {
    try {
        const blob = new Blob([jsonString], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        }, 100);
        return true;
    } catch (e) {
        console.error(`${LOG_PREFIX_DEV} 파일 다운로드 실패:`, e);
        return false;
    }
}

/**
 * 파일명 생성
 */
export function makeExportFilename(setName) {
    const safe = String(setName || 'set').replace(/[^a-zA-Z0-9가-힣\-_ ]/g, '_').trim();
    const date = new Date().toISOString().slice(0, 10);
    return `MiniCustomPrompt_${safe}_${date}.json`;
}

/**
 * JSON 파싱 + 검증
 */
export function parseImportJson(jsonString) {
    let data;
    try {
        data = JSON.parse(jsonString);
    } catch (e) {
        return { valid: false, error: 'JSON 파싱 실패: ' + e.message };
    }
    if (!data || typeof data !== 'object') {
        return { valid: false, error: '올바른 객체가 아닙니다' };
    }
    if (data.type === BACKUP_TYPE) {
        try {
            readBackup(data);
            return { valid: true, kind: 'backup', data };
        } catch (e) {
            return { valid: false, error: e.message };
        }
    }
    if (data.type !== EXPORT_TYPE) {
        return { valid: false, error: `Mini Prompt 파일이 아닙니다 (type: ${data.type || '없음'})` };
    }
    if (!Array.isArray(data.prompts)) {
        return { valid: false, error: 'prompts 배열이 없습니다' };
    }
    if (data.name != null && typeof data.name !== 'string') {
        return { valid: false, error: '세트 이름은 문자열이어야 합니다.' };
    }
    const badIndex = data.prompts.findIndex(p => !p || typeof p !== 'object' || Array.isArray(p)
        || (p.content != null && typeof p.content !== 'string')
        || (p.name != null && typeof p.name !== 'string')
        || (p.enabled != null && typeof p.enabled !== 'boolean'));
    if (badIndex >= 0) {
        return { valid: false, error: (badIndex + 1) + '번째 슬롯의 형식이 잘못되었습니다.' };
    }
    data.name ||= 'Imported Set';
    return { valid: true, data };
}

/**
 * 이름 충돌 검사 (글로벌 풀 기준)
 */
export function checkImportConflict(parsedData) {
    if (!parsedData) return { hasConflict: false };
    const allSets = getAllSets();
    const conflicts = allSets.filter(s => s.name === parsedData.name);
    return {
        hasConflict: conflicts.length > 0,
        count: conflicts.length,
        importSetName: parsedData.name,
    };
}

/**
 * Import 실행
 * @param {object} parsedData
 * @param {string} conflictMode - 'append' | 'overwrite' | 'rename'
 * @param {object} autoApply - { scope: 'global'|'preset'|'character'|'chat', targetKey: string } | null
 * @returns {{success: boolean, set?: object, error?: string}}
 */
export function importSet(parsedData, conflictMode = 'rename', autoApply = null) {
    try {
        const newSet = importFormatToSet(parsedData);
        const settings = getSettings();
        const existingSets = Object.values(settings.sets || {});
        const matches = existingSets.filter(s => s.name === newSet.name);
        if (conflictMode === 'overwrite' && matches.length > 1) {
            return { success: false, error: '같은 이름의 세트가 여러 개라 덮어쓸 대상을 구별할 수 없습니다.' };
        }
        const existingByName = matches[0];

        if (existingByName) {
            if (conflictMode === 'overwrite') {
                // 기존 세트 ID는 유지하고 내용만 덮어쓰기 (binding 보존)
                newSet.id = existingByName.id;
                newSet.createdAt = existingByName.createdAt || Date.now();
                // 기존에 지정해둔 태그는 유지 (덮어쓰기로 분류가 사라지지 않도록)
                newSet.tags = Array.isArray(existingByName.tags) ? [...existingByName.tags] : [];
                settings.sets[existingByName.id] = newSet;
                save();
            } else if (conflictMode === 'append') {
                addSetObject(newSet);
            } else {
                // rename
                const names = new Set(existingSets.map(s => s.name));
                let counter = 2;
                let candidate = `${newSet.name} (${counter})`;
                while (names.has(candidate)) {
                    counter++;
                    candidate = `${newSet.name} (${counter})`;
                }
                newSet.name = candidate;
                addSetObject(newSet);
            }
        } else {
            addSetObject(newSet);
        }

        // 자동 적용 옵션
        if (autoApply?.scope && (autoApply.scope === 'global' || autoApply.targetKey)) {
            bindSet(autoApply.scope, autoApply.targetKey, newSet.id);
        }

        return { success: true, set: newSet };
    } catch (e) {
        console.error(`${LOG_PREFIX_DEV} Import 실패:`, e);
        return { success: false, error: e.message };
    }
}
