/**
 * Mini Prompt (MiniCustomPrompt)
 * 상수 및 기본값 정의
 */

export const EXTENSION_NAME = 'MiniCustomPrompt';
export const EXTENSION_DISPLAY_NAME = 'Mini Prompt';
export const SETTINGS_KEY = 'MiniCustomPrompt';
export const DATA_VERSION = 5;
export const FONT_RANGE = { min: 80, max: 150 };
export const MAX_BUDGET = 10000000;

export function clampSetting(value, min, max, fallback) {
    if (typeof value === 'string' && value.trim()) value = Number(value);
    return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;
}
export const EXPORT_TYPE = 'MiniCustomPrompt';

// 로그 prefix
export const LOG_PREFIX = '[Mini Prompt]';
export const LOG_PREFIX_DEV = '[MiniCustomPrompt]';

// 태그 필터 특수값
export const TAG_FILTER_ALL = Symbol('all');
export const TAG_FILTER_UNTAGGED = Symbol('untagged');
export const UNTAGGED_LABEL = '미분류';

// 슬롯 기본값
export const DEFAULT_SLOT = {
    label: '새 슬롯',
    enabled: true,
    content: '',
    note: '',                        // 메모 (주입되지 않음, 사용자 참고용)
    role: 'system',                  // 'system' | 'user' | 'assistant'
    position: 'in_chat',             // 'before_main' | 'after_main' | 'in_chat' | 'from_end'
    depth: 0,
    order: 100,
};

// 위치 옵션 (앞의 세 개는 SillyTavern 작가노트와 동일한 라벨). 같은 자리에 겹치면 이 순서로 넣는다.
export const POSITION_LABELS = {
    'before_main': 'Before Main Prompt / Story String',
    'after_main': 'After Main Prompt / Story String',
    'in_chat': 'In-chat @ Depth',
    'from_end': '전체 끝에서부터 @ Depth',
};

/** Depth와 Order를 사용하는 위치인지 */
export function usesDepth(position) {
    return position === 'in_chat' || position === 'from_end';
}

// 목록·요약·중복 제거의 공통 순서
export const SCOPES = [
    { id: 'global', label: '전역', icon: 'globe', binding: 'global' },
    { id: 'preset', label: '프리셋', icon: 'sliders', binding: 'presets' },
    { id: 'character', label: '캐릭터', icon: 'user', binding: 'characters' },
    { id: 'chat', label: '채팅방', icon: 'message', binding: 'chats' },
];

export const MAX_INJECTION_VALUE = 9999;
export const ROLE_ORDER = ['assistant', 'user', 'system'];

export function injectionNumber(value, fallback) {
    if (typeof value === 'string' && value.trim()) value = Number(value);
    if (!Number.isFinite(value)) return fallback;
    return Math.max(0, Math.min(MAX_INJECTION_VALUE, Math.trunc(value)));
}

// 기존 설정과 가져온 파일에 동일한 규칙을 적용한다.
export function normalizeSlot(slot) {
    return {
        label: typeof slot.label === 'string' ? slot.label : DEFAULT_SLOT.label,
        enabled: slot.enabled === undefined || slot.enabled === true,
        content: typeof slot.content === 'string' ? slot.content : '',
        note: typeof slot.note === 'string' ? slot.note : '',
        role: ROLE_ORDER.includes(slot.role) ? slot.role : DEFAULT_SLOT.role,
        position: typeof slot.position === 'string' && Object.hasOwn(POSITION_LABELS, slot.position) ? slot.position : DEFAULT_SLOT.position,
        depth: injectionNumber(slot.depth, DEFAULT_SLOT.depth),
        order: injectionNumber(slot.order, DEFAULT_SLOT.order),
    };
}

// 기본 설정 구조 (v5)
export const DEFAULT_SETTINGS = {
    version: DATA_VERSION,
    enabled: true,                   // 마스터 스위치
    sets: {},                        // 글로벌 세트 풀: { setId: SetObject }
    tags: [],                        // 전역 태그 목록 (순서 유지, 빈 태그도 존재 가능)
    bindings: {                      // 적용 매핑
        global: [],                  // 모든 채팅에 적용할 세트 ID
        presets: {},                 // { "openai:프리셋 이름": ["setId"] }
        characters: {},              // { "avatar.png": ["setId1", "setId2"] }
        chats: {},                   // { "chatKey": ["setId3"] }
    },
    chatRules: {},                  // 채팅방별 중지, 세트 제외, 다음 응답 예약
    ui: {
        fontScale: 100,
        tokenBudget: 0,              // 0이면 경고 끄기
        showTokenCount: true,
        confirmBeforeDelete: true,
        showSlotNotes: true,         // 슬롯 메모 입력란 표시 여부
    },
};

/**
 * 빈 세트 생성
 */
export function createEmptySet(name = '새 세트') {
    return {
        id: generateId('set'),
        name: name,
        tags: [],                    // 다중 태그
        note: '',                    // 메모 (주입되지 않음)
        slots: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
    };
}

/**
 * 빈 슬롯 생성
 */
export function createEmptySlot(label = '새 슬롯') {
    return {
        id: generateId('slot'),
        ...DEFAULT_SLOT,
        label: label,
    };
}

// 고유 ID 생성
export function generateId(prefix = 'id') {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
}

// 채팅방 키 합성
export function makeChatKey(charKey, chatFile) {
    if (!charKey || !chatFile) return null;
    return `${charKey}__${chatFile}`;
}
