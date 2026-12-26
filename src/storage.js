/** 공용 세트와 범위별 적용 정보. 설정 원본은 SillyTavern이 관리한다. */
import { getContext } from './context.js';
import {
    SETTINGS_KEY,
    DATA_VERSION,
    DEFAULT_SETTINGS,
    SCOPES,
    createEmptySet,
    makeChatKey,
    generateId,
    normalizeSlot,
    FONT_RANGE, MAX_BUDGET, clampSetting,
} from './constants.js';

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function cleanStrings(values) {
    return [...new Set(Array.isArray(values) ? values.filter(v => typeof v === 'string' && v) : [])];
}

// v1은 각 캐릭터·채팅에 세트 자체를 저장했다. 꺼진 세트도 풀에 보존한다.
function migrateNestedSets(settings) {
    for (const scope of ['characters', 'chats']) {
        for (const [key, target] of Object.entries(settings[scope] ?? {})) {
            if (!Array.isArray(target?.sets) || !key || key === '__proto__') continue;
            for (const item of target.sets) {
                if (!isRecord(item)) continue;
                const { enabled, ...set } = item;
                if (typeof set.id !== 'string' || !set.id || set.id in settings.sets) {
                    set.id = generateId('set');
                }
                settings.sets[set.id] = set;
                if (enabled) (settings.bindings[scope][key] ??= []).push(set.id);
            }
        }
    }
}

// v1에서 복사했던 원본은 이미 v5인 설정과 구버전 전체 백업에도 남아 있을 수 있다.
export function removeLegacyCopies(settings) {
    let changed = false;
    for (const key of ['characters', 'chats']) {
        if (Object.hasOwn(settings, key)) {
            delete settings[key];
            changed = true;
        }
    }
    return changed;
}

/** 기존 character/chat 키와 적용 순서를 유지하고, 새 범위는 빈 상태로 시작한다. */
export function initSettings(ctx = getContext()) {
    const store = ctx.extensionSettings;
    if (!isRecord(store[SETTINGS_KEY])) {
        store[SETTINGS_KEY] = structuredClone(DEFAULT_SETTINGS);
        ctx.saveSettingsDebounced();
        return store[SETTINGS_KEY];
    }

    const settings = store[SETTINGS_KEY];
    let changed = false;
    function setIfChanged(obj, key, value) {
        if (obj[key] === value) return;
        obj[key] = value;
        changed = true;
    }
    function cleanList(obj, key) {
        const cleaned = cleanStrings(obj[key]);
        if (!Array.isArray(obj[key]) || cleaned.length !== obj[key].length) {
            setIfChanged(obj, key, cleaned);
        }
    }

    if (typeof settings.enabled !== 'boolean') setIfChanged(settings, 'enabled', true);
    for (const key of ['bindings', 'sets', 'ui', 'chatRules']) {
        if (!isRecord(settings[key])) setIfChanged(settings, key, {});
    }
    for (const [key, value] of Object.entries(DEFAULT_SETTINGS.ui)) {
        if (typeof value === 'boolean' && typeof settings.ui[key] !== 'boolean') setIfChanged(settings.ui, key, value);
    }

    const { ui } = settings;
    setIfChanged(ui, 'fontScale', clampSetting(ui.fontScale, FONT_RANGE.min, FONT_RANGE.max, 100));
    setIfChanged(ui, 'tokenBudget', clampSetting(ui.tokenBudget, 0, MAX_BUDGET, 0));

    const { bindings } = settings;
    cleanList(bindings, 'global');
    for (const key of ['presets', 'characters', 'chats']) {
        if (!isRecord(bindings[key])) setIfChanged(bindings, key, {});
        for (const target of Object.keys(bindings[key])) cleanList(bindings[key], target);
    }

    if (Number(settings.version) === 1) migrateNestedSets(settings);
    cleanList(settings, 'tags');
    const knownTags = new Set(settings.tags);
    for (const [id, set] of Object.entries(settings.sets)) {
        if (!isRecord(set)) {
            delete settings.sets[id];
            changed = true;
            continue;
        }
        setIfChanged(set, 'id', id);
        if (typeof set.name !== 'string') setIfChanged(set, 'name', '이름 없는 세트');
        if (typeof set.note !== 'string') setIfChanged(set, 'note', '');
        cleanList(set, 'tags');
        for (const tag of set.tags) {
            if (knownTags.has(tag)) continue;
            knownTags.add(tag);
            settings.tags.push(tag);
            changed = true;
        }

        if (!Array.isArray(set.slots)) setIfChanged(set, 'slots', []);
        if (set.slots.some(slot => !isRecord(slot))) setIfChanged(set, 'slots', set.slots.filter(isRecord));
        const ids = new Set();
        for (const slot of set.slots) {
            if (typeof slot.id !== 'string' || !slot.id || ids.has(slot.id)) {
                setIfChanged(slot, 'id', generateId('slot'));
            }
            ids.add(slot.id);
            for (const [key, value] of Object.entries(normalizeSlot(slot))) setIfChanged(slot, key, value);
        }
    }
    for (const [key, rule] of Object.entries(settings.chatRules)) {
        if (!isRecord(rule) || !key || key === '__proto__') {
            delete settings.chatRules[key];
            changed = true;
            continue;
        }
        setIfChanged(rule, 'paused', rule.paused === true);
        cleanList(rule, 'excluded');
        if (!isRecord(rule.once)) setIfChanged(rule, 'once', {});
        for (const [id, ticket] of Object.entries(rule.once)) {
            if (!Object.hasOwn(settings.sets, id) || typeof ticket !== 'string' || !ticket) {
                delete rule.once[id];
                changed = true;
            }
        }
        if (rule.excluded.some(id => !Object.hasOwn(settings.sets, id))) {
            setIfChanged(rule, 'excluded', rule.excluded.filter(id => Object.hasOwn(settings.sets, id)));
        }
        if (pruneRule(settings, key)) changed = true;
    }
    if (!settings.version || settings.version < DATA_VERSION) setIfChanged(settings, 'version', DATA_VERSION);
    if (settings.version === DATA_VERSION && removeLegacyCopies(settings)) changed = true;
    if (changed) ctx.saveSettingsDebounced();
    return settings;
}

export function getSettings(ctx = getContext()) {
    return ctx.extensionSettings[SETTINGS_KEY] || initSettings(ctx);
}

export function save() {
    getContext().saveSettingsDebounced();
}

function makePresetKey(name) {
    return typeof name === 'string' && name.trim() ? 'openai:' + name : null;
}

// /ask는 CHAT_CHANGED 없이 발화자와 ctx.chatId를 함께 바꾼다.
// 캐릭터 범위는 발화자를 따르지만, 대화 단위의 설정은 열린 방을 따른다.
const openRooms = new WeakMap();
export function rememberOpenRoom(ctx = getContext()) {
    const owner = ctx.characters?.[ctx.characterId];
    if ((ctx.groupId != null && ctx.groupId !== '') || !owner?.avatar) {
        openRooms.delete(ctx.eventSource);
        return;
    }
    openRooms.set(ctx.eventSource, { avatar: owner.avatar, file: ctx.chatId ?? ctx.getCurrentChatId?.() ?? owner.chat });
}

/** 프리셋 이름은 선택 목록의 숫자 인덱스와 달리 재시작·목록 변경 후에도 유지된다. */
export function getScopeTargets(ctx = getContext()) {
    const groupId = ctx.groupId;
    const isGroup = groupId != null && groupId !== '';
    const character = ctx.characters?.[ctx.characterId];
    const group = isGroup ? ctx.groups?.find(g => String(g.id) === String(groupId)) : null;
    const charKey = isGroup ? 'group_' + groupId : character?.avatar;
    const chatFile = ctx.chatId ?? ctx.getCurrentChatId?.() ?? (isGroup ? group?.chat_id : character?.chat);
    const room = openRooms.get(ctx.eventSource);
    const guest = !isGroup && charKey && room && room.avatar !== charKey;
    const file = guest ? room.file : chatFile;
    const preset = ctx.mainApi === 'openai'
        ? ctx.getPresetManager?.('openai')?.getSelectedPresetName?.() ?? ctx.chatCompletionSettings?.preset_settings_openai
        : null;
    const targets = {
        global: { key: 'global', name: '모든 채팅방' },
        preset: { key: makePresetKey(preset), name: preset },
        character: { key: charKey, name: isGroup ? group?.name : character?.name },
        chat: { key: makeChatKey(guest ? room.avatar : charKey, file), name: file },
    };
    return SCOPES.map(scope => ({
        ...scope,
        ...targets[scope.id],
        label: isGroup && scope.id === 'character' ? '그룹' : scope.label,
    }));
}

// ===== 세트 풀 CRUD (글로벌) =====

/**
 * 모든 세트 반환 (객체 배열)
 */
export function getAllSets() {
    const settings = getSettings();
    return Object.values(settings.sets || {});
}

/**
 * 세트 ID로 가져오기
 */
export function getSet(setId) {
    if (!setId) return null;
    const settings = getSettings();
    return Object.hasOwn(settings.sets, setId) ? settings.sets[setId] : null;
}

/**
 * 세트 추가
 * @param {string} name
 * @returns {object} 새 세트
 */
export function addSet(name) {
    const settings = getSettings();
    const newSet = createEmptySet(name || '새 세트');
    settings.sets[newSet.id] = newSet;
    save();
    return newSet;
}

/**
 * 기존 세트 객체를 풀에 추가 (import용)
 * 중복 ID인 경우 새 ID 부여
 */
export function addSetObject(setObj) {
    const settings = getSettings();
    if (!setObj || typeof setObj !== 'object') return null;
    if (settings.sets[setObj.id]) {
        // ID 충돌: 새 ID 부여
        setObj = { ...setObj, id: generateId('set') };
    }
    settings.sets[setObj.id] = setObj;
    save();
    return setObj;
}

/**
 * 세트 업데이트
 */
export function updateSet(setId, updates) {
    const set = getSet(setId);
    if (!set) return false;
    Object.assign(set, updates, { updatedAt: Date.now() });
    save();
    return true;
}

/**
 * 세트 삭제 (글로벌 풀에서 제거 + 모든 binding에서도 제거)
 */
export function deleteSet(setId) {
    const settings = getSettings();
    if (!Object.hasOwn(settings.sets, setId)) return false;
    delete settings.sets[setId];
    for (const [key, rule] of Object.entries(settings.chatRules)) {
        rule.excluded = rule.excluded.filter(id => id !== setId);
        delete rule.once[setId];
        pruneRule(settings, key);
    }
    const { bindings } = settings;
    bindings.global = bindings.global.filter(id => id !== setId);
    for (const map of [bindings.presets, bindings.characters, bindings.chats]) {
        for (const [key, ids] of Object.entries(map)) {
            if (!ids.includes(setId)) continue;
            map[key] = ids.filter(id => id !== setId);
            if (!map[key].length) delete map[key];
        }
    }

    save();
    return true;
}

// ===== 태그 CRUD (전역) =====

/**
 * 전역 태그 목록 반환 (순서 유지)
 */
export function getAllTags() {
    const settings = getSettings();
    return Array.isArray(settings.tags) ? [...settings.tags] : [];
}

/**
 * 전역 태그 추가
 * @returns {boolean} 실제로 추가되었으면 true (중복이면 false)
 */
export function addTag(name) {
    const clean = String(name || '').trim();
    if (!clean) return false;
    const settings = getSettings();
    if (!Array.isArray(settings.tags)) settings.tags = [];
    if (settings.tags.includes(clean)) return false;
    settings.tags.push(clean);
    save();
    return true;
}

/**
 * 전역 태그 이름 변경 (모든 세트의 해당 태그도 함께 변경)
 */
export function renameTag(oldName, newName) {
    const clean = String(newName || '').trim();
    if (!oldName || !clean || oldName === clean) return false;
    const settings = getSettings();
    if (!Array.isArray(settings.tags)) return false;
    const idx = settings.tags.indexOf(oldName);
    if (idx === -1) return false;
    if (settings.tags.includes(clean)) return false;  // 이름 충돌

    settings.tags[idx] = clean;
    for (const set of Object.values(settings.sets || {})) {
        if (!Array.isArray(set.tags)) continue;
        const i = set.tags.indexOf(oldName);
        if (i !== -1) {
            set.tags[i] = clean;
            set.updatedAt = Date.now();
        }
    }
    save();
    return true;
}

/**
 * 전역 태그 삭제 (세트는 삭제되지 않고 해당 태그만 제거됨)
 * @returns {number} 태그가 제거된 세트 수
 */
export function deleteTag(name) {
    if (!name) return 0;
    const settings = getSettings();
    if (!Array.isArray(settings.tags)) return 0;
    const idx = settings.tags.indexOf(name);
    if (idx !== -1) settings.tags.splice(idx, 1);

    let affected = 0;
    for (const set of Object.values(settings.sets || {})) {
        if (!Array.isArray(set.tags)) continue;
        const i = set.tags.indexOf(name);
        if (i !== -1) {
            set.tags.splice(i, 1);
            set.updatedAt = Date.now();
            affected++;
        }
    }
    save();
    return affected;
}

/**
 * 특정 태그를 쓰는 세트 수
 */
export function getTagUsageCount(name) {
    const settings = getSettings();
    let count = 0;
    for (const set of Object.values(settings.sets || {})) {
        if (Array.isArray(set.tags) && set.tags.includes(name)) count++;
    }
    return count;
}

/**
 * 세트에 태그 하나 토글
 */
export function toggleSetTag(setId, tag) {
    const set = getSet(setId);
    if (!set) return false;
    const clean = String(tag || '').trim();
    if (!clean) return false;
    if (!Array.isArray(set.tags)) set.tags = [];
    const i = set.tags.indexOf(clean);
    if (i === -1) {
        set.tags.push(clean);
        addTag(clean);
    } else {
        set.tags.splice(i, 1);
    }
    set.updatedAt = Date.now();
    save();
    return true;
}

// ===== 슬롯 CRUD =====

export function addSlot(setId, slot) {
    const set = getSet(setId);
    if (!set) return false;
    if (!Array.isArray(set.slots)) set.slots = [];
    set.slots.push(slot);
    set.updatedAt = Date.now();
    save();
    return true;
}

export function updateSlot(setId, slotId, updates) {
    const set = getSet(setId);
    if (!set || !Array.isArray(set.slots)) return false;
    const slot = set.slots.find(s => s.id === slotId);
    if (!slot) return false;
    Object.assign(slot, updates);
    set.updatedAt = Date.now();
    save();
    return true;
}

export function deleteSlot(setId, slotId) {
    const set = getSet(setId);
    if (!set || !Array.isArray(set.slots)) return false;
    const idx = set.slots.findIndex(s => s.id === slotId);
    if (idx === -1) return false;
    set.slots.splice(idx, 1);
    set.updatedAt = Date.now();
    save();
    return true;
}

export function reorderSlots(setId, newSlotIds) {
    const set = getSet(setId);
    if (!set || !Array.isArray(set.slots)) return false;

    const idMap = new Map(set.slots.map(s => [s.id, s]));
    const reordered = [];
    for (const id of newSlotIds) {
        if (idMap.has(id)) {
            reordered.push(idMap.get(id));
            idMap.delete(id);
        }
    }
    for (const remaining of idMap.values()) {
        reordered.push(remaining);
    }

    set.slots = reordered;
    set.updatedAt = Date.now();
    save();
    return true;
}

// ===== 적용 매핑 =====

/** 전역은 단일 배열, 나머지 범위는 대상별 배열이다. 알 수 없는 범위에는 쓰지 않는다. */
function bindingLocation(bindings, scope, targetKey) {
    if (scope === 'global') return [bindings, 'global'];
    const prop = SCOPES.find(s => s.id === scope)?.binding;
    if (!prop || !targetKey) return [];
    return [bindings[prop], targetKey];
}

export function getBindings(scope, targetKey, settings = getSettings()) {
    const [map, key] = bindingLocation(settings.bindings, scope, targetKey);
    return map && Object.hasOwn(map, key) ? [...map[key]] : [];
}

export function bindSet(scope, targetKey, setId) {
    const settings = getSettings();
    if (!Object.hasOwn(settings.sets, setId)) return false;
    const [map, key] = bindingLocation(settings.bindings, scope, targetKey);
    if (!map || key === '__proto__') return false;
    if (!Object.hasOwn(map, key)) map[key] = [];
    if (!map[key].includes(setId)) {
        map[key].push(setId);
        save();
    }
    return true;
}

export function unbindSet(scope, targetKey, setId) {
    const [map, key] = bindingLocation(getSettings().bindings, scope, targetKey);
    if (!map || !Object.hasOwn(map, key)) return false;
    const idx = map[key].indexOf(setId);
    if (idx < 0) return false;
    map[key].splice(idx, 1);
    if (!map[key].length && scope !== 'global') delete map[key];
    save();
    return true;
}

export function getSetUsage(setId) {
    const { bindings } = getSettings();
    const count = map => Object.values(map).filter(ids => ids.includes(setId)).length;
    const globalCount = Number(bindings.global.includes(setId));
    const presetCount = count(bindings.presets);
    const charCount = count(bindings.characters);
    const chatCount = count(bindings.chats);
    return { globalCount, presetCount, charCount, chatCount, total: globalCount + presetCount + charCount + chatCount };
}

// 임시 동작은 네 범위의 체크와 독립적이다. 예약마다 다른 ID를 발급해
// 생성 중 사용자가 새로 예약한 항목을 이전 응답이 소모하지 않게 한다.
export function getChatRule(key, settings = getSettings()) {
    return key && Object.hasOwn(settings.chatRules, key)
        ? settings.chatRules[key]
        : { paused: false, excluded: [], once: {} };
}

function pruneRule(settings, key) {
    const rule = settings.chatRules[key];
    if (rule.paused || rule.excluded.length || Object.keys(rule.once).length) return false;
    delete settings.chatRules[key];
    return true;
}

export function changeChatRule(key, action, id) {
    if (!key || key === '__proto__') return false;
    const settings = getSettings();
    const rule = getChatRule(key, settings);
    if (action === 'pause' || action === 'resume') {
        rule.paused = action === 'pause';
    } else {
        if (!Object.hasOwn(settings.sets, id) || id === '__proto__') return false;
        switch (action) {
            case 'exclude':
                if (!rule.excluded.includes(id)) rule.excluded.push(id);
                delete rule.once[id];
                break;
            case 'restore':
                rule.excluded = rule.excluded.filter(value => value !== id);
                delete rule.once[id];
                break;
            case 'once':
                rule.once[id] = generateId('once');
                break;
            case 'cancel':
                delete rule.once[id];
                break;
            default:
                return false;
        }
    }
    settings.chatRules[key] = rule;
    pruneRule(settings, key);
    save();
    return true;
}

export function finishOnce(key, tickets) {
    const settings = getSettings();
    const rule = settings.chatRules[key];
    if (!rule) return false;
    let changed = false;
    for (const [id, ticket] of tickets) {
        if (!Object.hasOwn(rule.once, id) || rule.once[id] !== ticket) continue;
        delete rule.once[id];
        changed = true;
    }
    if (changed) {
        pruneRule(settings, key);
        save();
    }
    return changed;
}

function moveRoom(settings, oldKey, newKey) {
    if (!oldKey || !newKey || oldKey === newKey) return false;
    const moved = moveBinding(settings.bindings.chats, oldKey, newKey);
    if (!Object.hasOwn(settings.chatRules, oldKey)) return moved;
    const dest = getChatRule(newKey, settings);
    const source = settings.chatRules[oldKey];
    settings.chatRules[newKey] = {
        paused: source.paused || dest.paused,
        excluded: [...new Set([...dest.excluded, ...source.excluded])],
        once: { ...source.once, ...dest.once },
    };
    delete settings.chatRules[oldKey];
    return true;
}

function roomKeys(settings) {
    return new Set([...Object.keys(settings.bindings.chats), ...Object.keys(settings.chatRules)]);
}

// 이름 변경이 완료된 경우에만 이전한다. 기존 대상에 매핑이 있으면 순서를 유지해 합친다.
function moveBinding(map, oldKey, newKey) {
    if (!oldKey || !newKey || oldKey === newKey || !Object.hasOwn(map, oldKey)) return false;
    map[newKey] = [...new Set([...(map[newKey] || []), ...map[oldKey]])];
    delete map[oldKey];
    return true;
}

export function migrateChatKey(charKey, oldFile, newFile) {
    const room = openRooms.get(getContext().eventSource);
    if (room && room.avatar === charKey && room.file === oldFile) room.file = newFile;
    const moved = moveRoom(getSettings(), makeChatKey(charKey, oldFile), makeChatKey(charKey, newFile));
    if (moved) save();
    return moved;
}

export function migratePresetKey(oldName, newName) {
    if (moveBinding(getSettings().bindings.presets, makePresetKey(oldName), makePresetKey(newName))) save();
}

export function migrateCharacterKey(oldAvatar, newAvatar) {
    if (!oldAvatar || !newAvatar || oldAvatar === newAvatar) return;
    const room = openRooms.get(getContext().eventSource);
    if (room?.avatar === oldAvatar) room.avatar = newAvatar;
    const settings = getSettings();
    const { characters } = settings.bindings;
    let changed = moveBinding(characters, oldAvatar, newAvatar);
    for (const key of roomKeys(settings)) {
        if (key.startsWith(oldAvatar + '__')) {
            moveRoom(settings, key, newAvatar + key.slice(oldAvatar.length));
            changed = true;
        }
    }
    if (changed) save();
}

// ===== 고아 binding 감지 =====

/**
 * 더 이상 존재하지 않는 캐릭터·채팅방의 binding 검색
 * 세트 자체는 안전 (다른 곳에서 쓸 수 있음)
 */
export function findOrphanedBindings() {
    const settings = getSettings();
    const result = { orphanedCharacters: [], orphanedChats: [] };

    const { characters, groups } = getContext();
    if (!characters?.length) {
        return result;
    }

    const validAvatars = new Set(characters.map(c => c.avatar));
    const validGroupKeys = new Set((groups || []).map(g => `group_${g.id}`));

    for (const charKey of Object.keys(settings.bindings.characters || {})) {
        if (!validAvatars.has(charKey) && !validGroupKeys.has(charKey)) {
            result.orphanedCharacters.push(charKey);
        }
    }

    for (const chatKey of roomKeys(settings)) {
        // avatar 파일명 자체에도 "__"가 있을 수 있다.
        let valid = false;
        for (let i = chatKey.indexOf('__'); i >= 0; i = chatKey.indexOf('__', i + 1)) {
            const key = chatKey.slice(0, i);
            if (validAvatars.has(key) || validGroupKeys.has(key)) {
                valid = true;
                break;
            }
        }
        if (!valid) result.orphanedChats.push(chatKey);
    }

    return result;
}

/**
 * 고아 binding 삭제 (사용자 확인 후 호출)
 */
export function removeOrphanedBindings(charKeys = [], chatKeys = []) {
    const settings = getSettings();
    let removedChars = 0;
    let removedChats = 0;

    for (const k of charKeys) {
        if (settings.bindings.characters[k]) {
            delete settings.bindings.characters[k];
            removedChars++;
        }
    }
    for (const k of chatKeys) {
        if (settings.bindings.chats[k] || settings.chatRules[k]) {
            delete settings.chatRules[k];
            delete settings.bindings.chats[k];
            removedChats++;
        }
    }

    if (removedChars > 0 || removedChats > 0) {
        save();
    }
    return { removedChars, removedChats };
}

/**
 * 전체 데이터 삭제 (세트 + binding)
 */
export function purgeAllData() {
    const settings = getSettings();
    const removedSets = Object.keys(settings.sets || {}).length;
    settings.sets = {};
    settings.tags = [];
    settings.chatRules = {};
    delete settings.characters;
    delete settings.chats;
    settings.bindings = structuredClone(DEFAULT_SETTINGS.bindings);
    save();
    return { removedSets };
}
