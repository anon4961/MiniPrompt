/** Mini Prompt — SillyTavern Chat Completion 확장 */
import { LOG_PREFIX_DEV } from './src/constants.js';
import { getContext } from './src/context.js';
import { initSettings } from './src/storage.js';
import { setupEventHooks } from './src/events.js';
import { initUI, onContextChanged } from './src/ui.js';

try {
    const ctx = getContext();
    initSettings(ctx);
    setupEventHooks(ctx, onContextChanged);

    const ready = (ctx.eventTypes ?? ctx.event_types).APP_READY;
    if (ready) ctx.eventSource.on(ready, initUI);
    // 이미 로드된 페이지에서 확장을 켜는 경우도 지원한다.
    if (document.getElementById('extensions_settings')) initUI();
} catch (error) {
    console.error(LOG_PREFIX_DEV, '초기화 실패', error);
}
