/**
 * Mini Prompt - UI HTML 템플릿
 */

import { FONT_RANGE, MAX_BUDGET } from './constants.js';

/** 드로어 패널 */
export const DRAWER_HTML = `
<div class="mcp-container">
    <div class="inline-drawer">
        <div class="inline-drawer-toggle inline-drawer-header">
            <b>Mini Prompt</b>
            <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
        </div>
        <div class="inline-drawer-content">

            <!-- 마스터 스위치 -->
            <div class="mcp-section">
                <label class="checkbox_label">
                    <input type="checkbox" id="mcp-master-enabled">
                    <span>확장 전체 활성화</span>
                </label>
                <small class="mcp-hint">끄면 모든 슬롯 주입이 중지됩니다.</small>
            </div>

            <hr class="mcp-hr">

            <!-- 슬롯 편집 진입 -->
            <div class="mcp-section">
                <button type="button" class="menu_button mcp-primary-btn" id="mcp-open-editor">
                    <i class="fa-solid fa-sliders"></i>
                    <span>Mini Prompt 열기</span>
                </button>
                <small class="mcp-hint">전역·프리셋·캐릭터·채팅방별로 세트를 적용하고 편집합니다.</small>
            </div>

            <hr class="mcp-hr">

            <!-- 주입할 요청 -->
            <div class="mcp-section">
                <div class="mcp-section-header">
                    <b>주입할 요청</b>
                </div>
                <label class="checkbox_label">
                    <input type="checkbox" id="mcp-inject-impersonate">
                    <span>사칭(Impersonate)요청에도 주입</span>
                </label>
                <label class="checkbox_label">
                    <input type="checkbox" id="mcp-inject-background">
                    <span>확장·스크립트의 백그라운드 요청에도 주입</span>
                </label>
                <small class="mcp-hint">백그라운드 요청은 다른 확장의 요약이나 이미지 프롬프트처럼 채팅에 바로 보이지 않는 생성입니다. 답변, 스와이프, 이어쓰기와 슬래시 명령(QR)인 /gen, /sysgen에는 항상 주입합니다.</small>
            </div>

            <hr class="mcp-hr">

            <!-- 최근 요청 기록 -->
            <div class="mcp-section">
                <details id="mcp-history">
                    <summary class="mcp-history-title"><b>최근 요청에 들어간 세트</b><i class="fa-solid fa-chevron-down" aria-hidden="true"></i></summary>
                    <small class="mcp-hint">최근 요청 5개에 주입된 내용입니다. 새로고침하면 지워집니다.</small>
                    <div id="mcp-history-list"></div>
                </details>
            </div>

            <hr class="mcp-hr">

            <!-- 표시 및 편집 설정 -->
            <div class="mcp-section">
                <div class="mcp-section-header">
                    <b>표시 및 편집 설정</b>
                </div>
                <label class="checkbox_label">
                    <input type="checkbox" id="mcp-show-tokens">
                    <span>토큰 수 표시</span>
                </label>
                <label class="checkbox_label">
                    <input type="checkbox" id="mcp-confirm-delete">
                    <span>삭제 시 확인창 표시</span>
                </label>
                <label class="checkbox_label">
                    <input type="checkbox" id="mcp-show-slot-notes">
                    <span>슬롯 메모란 표시</span>
                </label>
            </div>

            <hr class="mcp-hr">

            <div class="mcp-section">
                <div class="mcp-section-header">
                    <label for="mcp-font-scale"><b>글씨 크기</b></label>
                    <output id="mcp-font-value" for="mcp-font-scale"></output>
                </div>
                <div class="mcp-setting-line">
                    <input type="range" id="mcp-font-scale" min="${FONT_RANGE.min}" max="${FONT_RANGE.max}" step="5">
                    <button type="button" class="menu_button mcp-small-btn" id="mcp-font-reset">기본값</button>
                </div>
                <small class="mcp-hint" id="mcp-font-sample">Mini Prompt 패널과 미리보기에 적용됩니다.</small>
            </div>
            <hr class="mcp-hr">
            <div class="mcp-section">
                <label for="mcp-token-budget"><b>Mini Prompt 토큰 예산</b></label>
                <div class="mcp-setting-line">
                    <input type="number" class="text_pole" id="mcp-token-budget" min="0" max="${MAX_BUDGET}" step="1" inputmode="numeric">
                    <span>토큰</span>
                </div>
                <small class="mcp-hint">슬롯별 예상 토큰 합계가 예산을 넘으면 경고만 표시합니다. 모델에 따라 메시지 처리 비용이 포함될 수 있습니다. 0은 경고 끄기입니다.</small>
            </div>
            <hr class="mcp-hr">

            <!-- 데이터 관리 -->
            <div class="mcp-section">
                <div class="mcp-section-header">
                    <b>데이터 관리</b>
                </div>
                <div class="mcp-io-buttons">
                    <button type="button" class="menu_button mcp-small-btn" id="mcp-backup-save"><i class="fa-solid fa-download"></i>전체 백업</button>
                    <button type="button" class="menu_button mcp-small-btn" id="mcp-backup-open"><i class="fa-solid fa-upload"></i>전체 복원</button>
                    <input type="file" id="mcp-backup-file" accept=".json" hidden>
                </div>
                <button type="button" class="menu_button mcp-small-btn" id="mcp-cleanup-orphan">
                    <i class="fa-solid fa-broom"></i>
                    <span>고아 적용 매핑 정리</span>
                </button>
                <small class="mcp-hint">삭제된 캐릭터·그룹에 연결된 매핑만 정리합니다.</small>
                <button type="button" class="menu_button mcp-small-btn mcp-danger-btn" id="mcp-purge-all" style="margin-top:8px;">
                    <i class="fa-solid fa-triangle-exclamation"></i>
                    <span>전체 데이터 삭제</span>
                </button>
                <small class="mcp-hint">모든 세트, 태그와 적용 매핑을 삭제합니다.</small>
            </div>

        </div>
    </div>
</div>
`;

/**
 * 팝업 본체 - 두 메인 탭
 */
export const POPUP_HTML = `
<div class="mcp-popup-root">
    <div class="mcp-popup-heading">
        <h3 class="mcp-popup-title"><i class="fa-solid fa-sliders"></i> Mini Prompt</h3>
        <div class="mcp-heading-actions">
        <button type="button" class="menu_button mcp-small-btn" id="mcp-room-btn" aria-haspopup="dialog">
            <i class="fa-solid fa-message"></i><span>이 채팅만</span>
        </button>
        <button type="button" class="menu_button mcp-small-btn" id="mcp-preview-btn">
            <i class="fa-solid fa-eye"></i><span>주입 미리보기</span>
        </button>
        </div>
    </div>
    <section class="mcp-summary-box" aria-label="현재 적용 현황">
        <details class="mcp-target-details">
            <summary class="mcp-summary-header">
                <b>현재 적용 현황 <i class="fa-solid fa-chevron-down" aria-hidden="true"></i></b>
                <span id="mcp-summary-count" aria-live="polite"></span>
            </summary>
            <dl id="mcp-full-targets"></dl>
        </details>
        <div id="mcp-budget" role="status" hidden></div>
        <div id="mcp-summary-content"></div>
    </section>

    <!-- 메인 탭 -->
    <div class="mcp-main-tabs">
        <button type="button" class="menu_button mcp-main-tab-btn mcp-main-tab-active" data-main-tab="apply">
            <i class="fa-solid fa-link"></i>
            <span>범위별 적용</span>
        </button>
        <button type="button" class="menu_button mcp-main-tab-btn" data-main-tab="manage">
            <i class="fa-solid fa-folder"></i>
            <span>세트 관리</span>
        </button>
    </div>

    <!-- 탭 1: 적용 -->
    <div class="mcp-tab-pane" id="mcp-tab-apply">
        <div class="mcp-filter-bar">
            <select id="mcp-apply-tag-filter" class="text_pole mcp-filter-select" title="태그로 걸러보기"></select>
            <div class="mcp-filter-input-wrap">
                <i class="fa-solid fa-magnifying-glass mcp-filter-icon"></i>
                <input type="text" id="mcp-apply-name-search" class="text_pole mcp-filter-input" placeholder="세트 이름 검색">
                <button type="button" class="mcp-filter-clear" id="mcp-apply-search-clear" title="검색어 지우기">
                    <i class="fa-solid fa-xmark"></i>
                </button>
            </div>
        </div>

        <div class="mcp-apply-table-wrap">
            <table class="mcp-apply-table" aria-label="세트별 적용 범위">
                <thead id="mcp-apply-head"></thead>
                <tbody id="mcp-apply-rows"></tbody>
            </table>
        </div>
        <small class="mcp-hint">여러 범위에 체크해도 같은 세트는 한 번만 주입됩니다. 세트 이름을 누르면 편집할 수 있습니다.</small>
    </div>

    <!-- 탭 2: 세트 관리 -->
    <div class="mcp-tab-pane" id="mcp-tab-manage" style="display:none;">

        <!-- 검색 영역 -->
        <div class="mcp-search-box">
            <div class="mcp-filter-input-wrap">
                <i class="fa-solid fa-magnifying-glass mcp-filter-icon"></i>
                <input type="text" id="mcp-global-search" class="text_pole mcp-filter-input" placeholder="전체 검색 (이름 · 내용 · 메모)">
                <button type="button" class="mcp-filter-clear" id="mcp-global-search-clear" title="검색어 지우기">
                    <i class="fa-solid fa-xmark"></i>
                </button>
            </div>
            <div class="mcp-search-opts">
                <label class="checkbox_label mcp-search-opt"><input type="checkbox" id="mcp-search-names" checked><span>이름</span></label>
                <label class="checkbox_label mcp-search-opt"><input type="checkbox" id="mcp-search-content" checked><span>내용</span></label>
                <label class="checkbox_label mcp-search-opt"><input type="checkbox" id="mcp-search-notes" checked><span>메모</span></label>
            </div>
            <div id="mcp-search-results" class="mcp-search-results" style="display:none;"></div>
        </div>

        <div class="mcp-section">
            <div class="mcp-filter-bar mcp-manage-filter">
                <select id="mcp-manage-tag-filter" class="text_pole mcp-filter-select" aria-label="태그 분류별 세트 보기" title="태그 분류별 세트 보기"></select>
                <button type="button" class="menu_button mcp-small-btn" id="mcp-tag-manage-btn" title="태그 만들기 / 이름 변경 / 삭제">
                    <i class="fa-solid fa-tags"></i>
                    <span>태그 관리</span>
                </button>
            </div>
            <div class="mcp-set-controls">
                <select id="mcp-set-select" class="text_pole flex1"></select>
                <button type="button" class="menu_button mcp-icon-btn" id="mcp-set-add" title="세트 추가">
                    <i class="fa-solid fa-plus"></i>
                </button>
                <button type="button" class="menu_button mcp-icon-btn" id="mcp-set-rename" title="세트 이름 변경">
                    <i class="fa-solid fa-pencil"></i>
                </button>
                <button type="button" class="menu_button mcp-icon-btn" id="mcp-set-delete" title="세트 삭제">
                    <i class="fa-solid fa-trash"></i>
                </button>
            </div>

            <!-- 이 세트의 태그 -->
            <div class="mcp-set-tags-row">
                <span class="mcp-set-tags-label"><i class="fa-solid fa-tag"></i> 태그</span>
                <span id="mcp-set-tags" class="mcp-set-tags"></span>
                <button type="button" class="menu_button mcp-icon-btn" id="mcp-set-tags-edit" title="이 세트의 태그 지정">
                    <i class="fa-solid fa-pen-to-square"></i>
                </button>
            </div>

            <!-- 세트 메모 -->
            <div class="mcp-note-row">
                <label class="mcp-note-label" for="mcp-set-note">
                    <i class="fa-solid fa-note-sticky"></i> 세트 메모
                    <small>(주입되지 않음)</small>
                </label>
                <textarea id="mcp-set-note" class="text_pole mcp-note-input" rows="2" placeholder="이 세트를 언제 쓰는지 등 메모"></textarea>
            </div>

            <div class="mcp-set-meta">
                <span id="mcp-set-usage-info" class="mcp-token-info"></span>
                <span id="mcp-set-token-info" class="mcp-token-info"></span>
            </div>
        </div>

        <hr class="mcp-hr">

        <!-- 슬롯 목록 -->
        <div class="mcp-section">
            <div class="mcp-section-header">
                <b>슬롯 목록</b>
                <div class="mcp-section-actions">
                    <button type="button" class="menu_button mcp-small-btn" id="mcp-slot-add">
                        <i class="fa-solid fa-plus"></i>
                        <span>슬롯 추가</span>
                    </button>
                    <button type="button" class="menu_button mcp-small-btn" id="mcp-slots-toggle-all" title="전체 활성/비활성">
                        <i class="fa-solid fa-toggle-on"></i>
                        <span>전체 토글</span>
                    </button>
                </div>
            </div>
            <div id="mcp-slot-list" class="mcp-slot-list">
                <div class="mcp-empty-msg">슬롯이 없습니다.</div>
            </div>
        </div>

        <hr class="mcp-hr">

        <!-- Export / Import -->
        <div class="mcp-section">
            <div class="mcp-io-buttons">
                <button type="button" class="menu_button mcp-small-btn" id="mcp-export-btn">
                    <i class="fa-solid fa-download"></i>
                    <span>현재 세트 내보내기</span>
                </button>
                <button type="button" class="menu_button mcp-small-btn" id="mcp-import-btn">
                    <i class="fa-solid fa-upload"></i>
                    <span>파일 불러오기</span>
                </button>
                <button type="button" class="menu_button mcp-small-btn" id="mcp-export-all">
                    <i class="fa-solid fa-box-archive"></i><span>전체 백업</span>
                </button>
                <input type="file" id="mcp-import-file-input" accept=".json" style="display:none;">
            </div>
            <small class="mcp-hint">
                파일 불러오기에서 세트 하나를 추가하거나 전체 백업을 복원합니다.
            </small>
        </div>
    </div>
</div>
`;
