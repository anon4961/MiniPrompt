/** SillyTavern은 채팅·API가 바뀔 때마다 새 컨텍스트를 반환한다. */
export function getContext() {
    return globalThis.SillyTavern.getContext();
}

export function supportsOnce(ctx = getContext()) {
    const events = ctx.eventTypes ?? ctx.event_types;
    return !!(events?.GENERATE_AFTER_DATA && events.GENERATION_STARTED && events.MESSAGE_RECEIVED);
}
