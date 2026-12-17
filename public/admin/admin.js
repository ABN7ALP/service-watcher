// ==================================================================
// Admin Dashboard — نسخة كاملة منظمة
// ==================================================================

const escapeHtml = (str) => {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
};
const formatDate = (d) => new Date(d).toLocaleString('ar-SA', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
// ✅ لحقول <input type="datetime-local"> فقط — null/تاريخ غير صالح يعني "فارغ" (لا تاريخ محدَّد)،
// وإلا "YYYY-MM-DDTHH:mm" بالتوقيت المحلي للمتصفح (toISOString تستخدم UTC فتُزيح الوقت المعروض خطأً)
const toLocalInputValue = (d) => {
    if (!d) return '';
    const date = new Date(d);
    if (isNaN(date.getTime())) return '';
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

// ✅ طلب صريح — بطاقات الإطارات بالقائمة: staticUrl أولاً، ثم assetUrl، ثم احتياطي محايد. معالج
// 'error' عام وحيد (مثل app.js تماماً — أحداث error على <img> لا تصعد بالمعيار، capture:true
// إلزامي) يقرأ سلسلة المحاولات المتبقية من data-frame-thumb-chain (مفصولة بـ"|") عند فشل أي
// محاولة، وإن استُنفِدت كلها يُحقَن شارة "بلا ملف" — نفس الشارة تُحقَن مباشرة عند الرسم لإطار
// بلا assetUrl/staticUrl إطلاقاً من البداية (لا حاجة لانتظار فشل تحميل لا وجود له أصلاً)
const FRAME_THUMB_PLACEHOLDER = '/images/default-avatar.webp';
document.addEventListener('error', (event) => {
    const img = event.target;
    if (!(img instanceof HTMLImageElement) || !img.dataset.frameThumb) return;
    const chain = img.dataset.frameThumbChain ? img.dataset.frameThumbChain.split('|').filter(Boolean) : [];
    const next = chain.shift();
    if (next) {
        img.dataset.frameThumbChain = chain.join('|');
        img.src = next;
        return;
    }
    if (img.src !== new URL(FRAME_THUMB_PLACEHOLDER, window.location.href).href) {
        img.src = FRAME_THUMB_PLACEHOLDER;
        console.warn('[FRAME STUDIO] تعذّر تحميل صورة إطار — استُخدم الاحتياطي المحايد:', img.closest('[data-frame-card]')?.dataset.frameCard);
    }
    const nameEl = img.closest('[data-frame-card]')?.querySelector('[data-frame-name]');
    if (nameEl && !nameEl.querySelector('.frame-no-asset-badge')) {
        nameEl.insertAdjacentHTML('beforeend', ' <span class="frame-no-asset-badge">بلا ملف</span>');
    }
}, true);

class AdminDashboard {
    constructor() {
        this.token = localStorage.getItem('token');
        this.adminData = JSON.parse(localStorage.getItem('user') || '{}');
        this.currentPage = 'dashboard';
        this.socket = null;
        this.state = { users: {} };
        this.agentsSubTab = 'list';
        this.init();
    }

    async init() {
        if (!this.checkAuth()) { window.location.href = '/login.html'; return; }
        this.setupEventListeners();
        this.loadCurrentPage();
        this.initSocket();
        this.updateAdminInfo();
        this.startAutoRefresh();
    }

    checkAuth() {
        if (!this.token || !this.adminData || !this.adminData.isAdmin) return false;
        try {
            const payload = JSON.parse(atob(this.token.split('.')[1]));
            if (payload.exp * 1000 < Date.now()) { this.logout(); return false; }
            return true;
        } catch { return false; }
    }

    async api(method, path, body) {
        const options = { method, headers: { 'Authorization': `Bearer ${this.token}` } };
        if (body !== undefined) {
            options.headers['Content-Type'] = 'application/json';
            options.body = JSON.stringify(body);
        }
        const response = await fetch(`/api/admin${path}`, options);
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            if (response.status === 401 || response.status === 403) {
                this.showToast('انتهت صلاحية الجلسة، يرجى تسجيل الدخول من جديد', 'error');
                setTimeout(() => this.logout(), 1500);
            }
            throw new Error(data.message || `خطأ (${response.status})`);
        }
        return data;
    }

    // ---------- نظام نوافذ موحّد ----------
    openModal(html) {
        const root = document.getElementById('admin-modal-root');
        const wrapper = document.createElement('div');
        wrapper.innerHTML = html.trim();
        const modalEl = wrapper.firstElementChild;
        root.appendChild(modalEl);
        modalEl.addEventListener('click', (e) => {
            if (e.target === modalEl || e.target.closest('.modal-close') || e.target.closest('[data-dismiss]')) modalEl.remove();
        });
        return modalEl;
    }

    confirmAction(message, onConfirm, danger = true) {
        const modal = this.openModal(`
            <div class="modal-overlay active">
                <div class="modal-content" style="max-width:420px;">
                    <div class="modal-body text-center py-4">
                        <i class="fas fa-exclamation-triangle fa-2x mb-3" style="color:${danger ? '#e74c3c' : '#3498db'}"></i>
                        <p>${escapeHtml(message)}</p>
                        <div class="d-flex gap-2 justify-content-center mt-4">
                            <button class="btn btn-secondary" data-dismiss>إلغاء</button>
                            <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" id="confirmActionBtn">تأكيد</button>
                        </div>
                    </div>
                </div>
            </div>
        `);
        modal.querySelector('#confirmActionBtn').addEventListener('click', async () => { modal.remove(); await onConfirm(); });
    }

    // ✅ نافذة إدخال نصي أنيقة بدل prompt() الأصلي (غير قابل للتنسيق أصلاً)
    promptModal(title, placeholder, onSubmit, { defaultValue = '', confirmText = 'تأكيد', danger = false } = {}) {
        const modal = this.openModal(`
            <div class="modal-overlay active">
                <div class="modal-content" style="max-width:420px;">
                    <div class="modal-header"><h3>${escapeHtml(title)}</h3><button class="modal-close"><i class="fas fa-times"></i></button></div>
                    <div class="modal-body">
                        <textarea class="form-control" id="promptModalInput" rows="3" placeholder="${escapeHtml(placeholder)}">${escapeHtml(defaultValue)}</textarea>
                    </div>
                    <div class="modal-footer">
                        <button class="btn btn-secondary" data-dismiss>إلغاء</button>
                        <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" id="promptModalConfirm">${escapeHtml(confirmText)}</button>
                    </div>
                </div>
            </div>
        `);
        const input = modal.querySelector('#promptModalInput');
        input.focus();
        modal.querySelector('#promptModalConfirm').addEventListener('click', () => {
            const value = input.value.trim();
            modal.remove();
            onSubmit(value);
        });
    }

    setupEventListeners() {
        document.querySelectorAll('.menu-item').forEach(item => {
            item.addEventListener('click', (e) => { e.preventDefault(); this.switchPage(item.dataset.page); });
        });
        document.querySelector('.btn-logout')?.addEventListener('click', () => this.logout());

        const userSearch = document.getElementById('userSearch');
        if (userSearch) {
            let t;
            userSearch.addEventListener('input', (e) => {
                clearTimeout(t);
                t = setTimeout(() => this.loadUsers(1, e.target.value), 450);
            });
        }

        document.getElementById('depositsStatusFilter')?.addEventListener('change', () => this.loadDeposits(1));
        document.getElementById('depositIntentsStatusFilter')?.addEventListener('change', () => this.loadDepositIntents(1));
        document.getElementById('withdrawalStatusFilter')?.addEventListener('change', () => this.loadWithdrawals());
        document.getElementById('customGiftsStatusFilter')?.addEventListener('change', () => this.loadCustomGifts());
        document.getElementById('reportsStatusFilter')?.addEventListener('change', () => this.loadReports());
                document.getElementById('supportStatusFilter')?.addEventListener('change', () => this.loadSupportTickets());
        document.getElementById('supportTypeFilter')?.addEventListener('change', () => this.loadSupportTickets());
                document.getElementById('logsSeverityFilter')?.addEventListener('change', () => this.loadLogs(1));

        let clientErrSearchTimer;
        document.getElementById('clientErrorsSearch')?.addEventListener('input', (e) => {
            clearTimeout(clientErrSearchTimer);
            clientErrSearchTimer = setTimeout(() => this.loadClientErrors(1, e.target.value), 450);
        });
        document.getElementById('transactionsTypeFilter')?.addEventListener('change', () => this.loadTransactions(1));
        document.getElementById('addGiftBtn')?.addEventListener('click', () => this.showGiftFormModal());
        document.getElementById('addCosmeticBtn')?.addEventListener('click', () => this.showCosmeticFormModal());
        document.getElementById('addAnnouncementPopupBtn')?.addEventListener('click', () => this.showAnnouncementPopupFormModal());
        document.getElementById('addFrameBtn')?.addEventListener('click', () => this.showFrameStudioModal());
        document.getElementById('addMusicTrackBtn')?.addEventListener('click', () => this.showMusicTrackFormModal());
        document.getElementById('suggestionsStatusFilter')?.addEventListener('change', () => this.loadSuggestions());
        document.getElementById('suggestionsTypeFilter')?.addEventListener('change', () => this.loadSuggestions());
        document.getElementById('systemHealthCheckNowBtn')?.addEventListener('click', () => this.runSystemHealthCheckNow());
        document.getElementById('walletHealthCheckNowBtn')?.addEventListener('click', () => this.runWalletHealthCheckNow());

        const musicSearch = document.getElementById('musicSearch');
        if (musicSearch) {
            let t;
            musicSearch.addEventListener('input', (e) => {
                clearTimeout(t);
                t = setTimeout(() => this.loadMusicTracks(1, e.target.value), 450);
            });
        }

        let txSearchTimer;
        document.getElementById('transactionsSearch')?.addEventListener('input', (e) => {
            clearTimeout(txSearchTimer);
            txSearchTimer = setTimeout(() => this.loadTransactions(1, e.target.value), 450);
        });

        const mobileToggle = document.createElement('button');
        mobileToggle.className = 'mobile-menu-toggle';
        mobileToggle.innerHTML = '<i class="fas fa-bars"></i>';
        document.body.appendChild(mobileToggle);
        mobileToggle.addEventListener('click', () => document.querySelector('.admin-sidebar').classList.toggle('active'));
    }

    switchPage(page) {
        document.querySelectorAll('.menu-item').forEach(i => i.classList.remove('active'));
        document.querySelector(`.menu-item[data-page="${page}"]`)?.classList.add('active');
        document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
        let pageEl = document.getElementById(`${page}-page`);
        if (!pageEl) {
            pageEl = document.getElementById('placeholder-page');
            if (!pageEl) {
                pageEl = document.createElement('div');
                pageEl.id = 'placeholder-page';
                pageEl.className = 'page';
                document.querySelector('.admin-main').appendChild(pageEl);
            }
            pageEl.innerHTML = `<div class="page-header"><h1><i class="fas fa-tools"></i> قيد الإنشاء</h1></div>`;
        }
        pageEl.classList.add('active');
        this.currentPage = page;
        this.loadPageData(page);
        document.querySelector('.admin-sidebar').classList.remove('active');
    }

    loadPageData(page) {
        const map = {
            dashboard: () => this.loadDashboard(),
            users: () => this.loadUsers(),
            deposits: () => this.loadDeposits(1),
            depositintents: () => this.loadDepositIntents(1),
            withdrawals: () => this.loadWithdrawals(),
            transactions: () => this.loadTransactions(1),
            agents: () => this.loadAgents(),
            hostpool: () => this.loadHostPool(),
            gifts: () => this.loadGifts(),
            luckygifts: () => this.loadLuckyGifts(),
            cosmetics: () => this.loadCosmetics(),
            checkin: () => this.loadCheckinConfig(),
            announcements: () => this.loadAnnouncementPopups(),
            frames: () => this.loadFrames(),
            customgifts: () => this.loadCustomGifts(),
            music: () => this.loadMusicTracks(1),
            suggestions: () => this.loadSuggestions(),
            reports: () => this.loadReports(),
            support: () => this.loadSupportTickets(),
            logs: () => this.loadLogs(1),
            'client-errors': () => this.loadClientErrors(1),
            'client-compat': () => this.loadClientCompat(),
            'system-health': () => this.loadSystemHealth(),
            settings: () => this.loadSettings()
        };
        map[page]?.();
    }

    renderPagination(containerId, totalPages, currentPage, onClick) {
        const el = document.getElementById(containerId);
        if (!el) return;
        el.innerHTML = '';
        if (!totalPages || totalPages <= 1) return;
        const startPage = Math.max(1, currentPage - 2);
        const endPage = Math.min(totalPages, currentPage + 2);
        const mk = (label, page, disabled, active) => {
            const li = document.createElement('li');
            li.className = `page-item ${disabled ? 'disabled' : ''} ${active ? 'active' : ''}`;
            const a = document.createElement('a');
            a.className = 'page-link'; a.href = '#'; a.innerHTML = label;
            if (!disabled) a.addEventListener('click', (e) => { e.preventDefault(); onClick(page); });
            li.appendChild(a);
            return li;
        };
        el.appendChild(mk('<i class="fas fa-chevron-right"></i>', currentPage - 1, currentPage === 1, false));
        for (let i = startPage; i <= endPage; i++) el.appendChild(mk(i, i, false, i === currentPage));
        el.appendChild(mk('<i class="fas fa-chevron-left"></i>', currentPage + 1, currentPage === totalPages, false));
    }

    // ================= Dashboard =================
    async loadDashboard() {
        try {
            const data = await this.api('GET', '/dashboard');
            const s = data.stats;
            document.getElementById('totalUsers').textContent = s.totalUsers.toLocaleString();
            document.getElementById('totalDeposits').textContent = `$${s.totalDeposits.toLocaleString()}`;
            document.getElementById('pendingDeposits').textContent = s.pendingDeposits;
            document.getElementById('totalWithdrawals').textContent = `$${s.totalWithdrawals.toLocaleString()}`;
            document.getElementById('pendingWithdrawals').textContent = s.pendingWithdrawals;
            document.getElementById('todayTransactions').textContent = s.todayTransactions;
            document.getElementById('lastUpdate').textContent = new Date().toLocaleTimeString('ar-SA');

            this.renderAttentionPanel(s);
            this.renderTopList('topDepositors', data.topUsers.depositors, 'totalDeposited', '$');
            this.renderTopList('topGifters', data.topUsers.gifters, 'totalGifted', ' كوينز');
        } catch (error) {
            this.showToast(error.message, 'error');
        }
    }

    renderAttentionPanel(stats) {
        const el = document.getElementById('attention-panel');
        if (!el) return;
        const items = [
            { count: stats.pendingDeposits, label: 'طلب شحن رصيد بانتظار المراجعة', icon: 'fa-file-invoice-dollar', page: 'deposits' },
            { count: stats.pendingDepositIntents, label: 'طلب شحن كوينز بانتظار المراجعة', icon: 'fa-coins', page: 'depositintents' },
            { count: stats.pendingWithdrawals, label: 'طلب سحب بانتظار المراجعة', icon: 'fa-money-bill-wave', page: 'withdrawals' },
            { count: stats.pendingReports, label: 'بلاغ بانتظار المراجعة', icon: 'fa-flag', page: 'reports' }
        ].filter(i => i.count > 0);

        if (items.length === 0) {
            el.innerHTML = `<div class="activity-item success"><div class="activity-icon"><i class="fas fa-check-circle"></i></div><div class="activity-content"><div class="title">لا توجد مهام عاجلة الآن</div><div class="description">كل الطلبات تمت مراجعتها 👏</div></div></div>`;
            return;
        }
        el.innerHTML = `<h5 class="mb-3"><i class="fas fa-bell text-warning"></i> يحتاج انتباهك الآن</h5>` + items.map(i => `
            <div class="activity-item warning" data-goto="${i.page}" style="cursor:pointer;">
                <div class="activity-icon"><i class="fas ${i.icon}"></i></div>
                <div class="activity-content"><div class="title">${i.count} ${i.label}</div></div>
                <i class="fas fa-chevron-left" style="align-self:center;color:#bbb;"></i>
            </div>
        `).join('');
        el.querySelectorAll('[data-goto]').forEach(item => item.addEventListener('click', () => this.switchPage(item.dataset.goto)));
    }

    renderTopList(elId, users, field, suffix) {
        const c = document.getElementById(elId);
        if (!c) return;
        if (!users || users.length === 0) { c.innerHTML = '<div class="empty-state">لا توجد بيانات</div>'; return; }
        c.innerHTML = users.map((u, i) => `
            <div class="top-user-item" data-user-id="${u._id}" style="cursor:pointer;">
                <div class="rank rank-${i + 1}">${i + 1}</div>
                <img src="${u.profileImage || 'https://i.ibb.co/601T5nRV/7d580cf284dbd895ae2db4b598ec8bb2.jpg'}" class="top-user-avatar">
                <div class="top-user-info"><div class="username">${escapeHtml(u.username)}</div>
                <div class="value">${(u[field] || 0).toLocaleString()}${suffix}</div></div>
            </div>
        `).join('');
        c.querySelectorAll('.top-user-item').forEach(item => item.addEventListener('click', () => this.showUserDetails(item.dataset.userId)));
    }

    // ================= Users =================
    async loadUsers(page = 1, search = '') {
        try {
            const data = await this.api('GET', `/users?page=${page}&limit=50&search=${encodeURIComponent(search)}`);
            this.state.users = { page, search };
            const tbody = document.getElementById('usersTableBody');
            if (!data.users || data.users.length === 0) {
                tbody.innerHTML = `<tr><td colspan="9" class="text-center py-5"><div class="empty-state"><i class="fas fa-users fa-2x"></i><p>لا يوجد مستخدمون</p></div></td></tr>`;
                this.renderPagination('usersPagination', 0, 1, () => {});
                return;
            }
            tbody.innerHTML = data.users.map(u => `
                <tr>
                    <td title="اضغط للنسخ" class="copy-id-cell" data-id="${u.customId}">${u.customId || u._id.slice(-6)}</td>
                    <td><img src="${u.profileImage || 'https://i.ibb.co/601T5nRV/7d580cf284dbd895ae2db4b598ec8bb2.jpg'}" class="user-avatar"></td>
                    <td><strong>${escapeHtml(u.username)}</strong> ${u.isAdmin ? '<span class="status-badge status-pending">مدير</span>' : ''} ${u.isAgent ? '<span class="status-badge status-online">وكيل</span>' : ''}</td>
                    <td>${escapeHtml(u.email)}</td>
                    <td><strong>$${(u.balance || 0).toFixed(2)}</strong></td>
                    <td>${(u.coins || 0).toLocaleString()}</td>
                    <td>${u.level || 1}</td>
                    <td><span class="status-badge ${u.isBanned ? 'status-banned' : 'status-online'}">${u.isBanned ? 'محظور' : 'نشط'}</span></td>
                    <td>
                        <button class="btn-action btn-view" title="عرض" data-action="view" data-id="${u._id}"><i class="fas fa-eye"></i></button>
                        <button class="btn-action btn-edit" title="تعديل الرصيد" data-action="funds" data-id="${u._id}"><i class="fas fa-coins"></i></button>
                        <button class="btn-action btn-ban" title="${u.isBanned ? 'إلغاء الحظر' : 'حظر'}" data-action="${u.isBanned ? 'unban' : 'ban'}" data-id="${u._id}" data-username="${escapeHtml(u.username)}"><i class="fas ${u.isBanned ? 'fa-unlock' : 'fa-ban'}"></i></button>
                    </td>
                </tr>
            `).join('');

            tbody.querySelectorAll('button[data-action]').forEach(btn => {
                btn.addEventListener('click', () => {
                    const { action, id, username } = btn.dataset;
                    if (action === 'view') this.showUserDetails(id);
                    if (action === 'funds') this.showAdjustFundsModal(id);
                    if (action === 'ban') this.showBanModal(id, username);
                    if (action === 'unban') this.confirmAction(`هل تريد إلغاء حظر ${username}؟`, () => this.unbanUser(id), false);
                });
            });
            tbody.querySelectorAll('.copy-id-cell').forEach(td => td.addEventListener('click', () => {
                navigator.clipboard.writeText(td.dataset.id).then(() => this.showToast('تم نسخ المعرّف', 'success'));
            }));

            this.renderPagination('usersPagination', data.totalPages, data.currentPage, (p) => this.loadUsers(p, search));
        } catch (error) { this.showToast(error.message, 'error'); }
    }

    async showUserDetails(userId) {
        try {
            const data = await this.api('GET', `/users/${userId}`);
            const { user, transactions, hasWithdrawalPin, beansBreakdown } = data;

            const modal = this.openModal(`
                <div class="modal-overlay active">
                    <div class="modal-content" style="max-width:820px;">
                        <div class="modal-header">
                            <h3><i class="fas fa-user"></i> ملف المستخدم</h3>
                            <button class="modal-close"><i class="fas fa-times"></i></button>
                        </div>
                        <div class="modal-body">
                            <div class="d-flex align-items-center gap-3 mb-4" style="border-bottom:1px solid #eee;padding-bottom:16px;">
                                <img src="${user.profileImage || '/images/default-avatar.webp'}" onerror="this.onerror=null;this.src='/images/default-avatar.webp';" style="width:85px;height:85px;border-radius:50%;object-fit:cover;border:3px solid var(--admin-primary);flex-shrink:0;">
                                <div style="flex:1;min-width:0;">
                                    <h4 style="margin:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(user.username)}">${escapeHtml(user.username)}</h4>
                                    <p class="text-muted" style="margin:0;font-size:0.85rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(user.email)}">${escapeHtml(user.email)} · ID: ${user.customId}</p>
                                    <div class="mt-2">
                                        ${user.isBanned ? `<span class="status-badge status-banned">محظور — ${escapeHtml(user.banReason || '')}</span>` : '<span class="status-badge status-online">نشط</span>'}
                                        ${user.isAdmin ? '<span class="status-badge status-pending">مدير</span>' : ''}
                                        ${user.isAgent ? '<span class="status-badge status-completed">وكيل شحن</span>' : ''}
                                    </div>
                                </div>
                            </div>

                            <div style="display:flex;flex-wrap:wrap;gap:10px;margin-bottom:20px;">
                                <div class="stat-card success" style="flex:1 1 140px;min-width:140px;padding:15px;"><div class="stat-info"><h3 style="font-size:1.3rem;">$${(user.balance || 0).toFixed(2)}</h3><p>الرصيد</p></div></div>
                                <div class="stat-card warning" style="flex:1 1 140px;min-width:140px;padding:15px;"><div class="stat-info"><h3 style="font-size:1.3rem;">${(user.coins || 0).toLocaleString()}</h3><p>الكوينز</p></div></div>
                                <div class="stat-card primary" style="flex:1 1 140px;min-width:140px;padding:15px;"><div class="stat-info"><h3 style="font-size:1.3rem;">${user.level}</h3><p>المستوى</p></div></div>
                            </div>

                            ${beansBreakdown ? `
                            <h6><i class="fas fa-gem"></i> تفصيل الألماس (لماذا غير مؤهَّل للسحب؟)</h6>
                            <div style="display:flex;flex-wrap:wrap;gap:10px;margin-bottom:20px;">
                                <div class="stat-card success" style="flex:1 1 150px;min-width:150px;padding:12px;"><div class="stat-info"><h3 style="font-size:1.1rem;">${(beansBreakdown.eligible || 0).toLocaleString()}</h3><p>مؤهَّل الآن للدولار</p></div></div>
                                <div class="stat-card warning" style="flex:1 1 150px;min-width:150px;padding:12px;"><div class="stat-info"><h3 style="font-size:1.1rem;">${(beansBreakdown.pending || 0).toLocaleString()}</h3><p>قيد فترة الأمان (${beansBreakdown.beanHoldHours}س)${beansBreakdown.nextEligibleAt ? ' — ' + formatDate(beansBreakdown.nextEligibleAt) : ''}</p></div></div>
                                <div class="stat-card primary" style="flex:1 1 150px;min-width:150px;padding:12px;"><div class="stat-info"><h3 style="font-size:1.1rem;">${(beansBreakdown.beansP || 0).toLocaleString()}</h3><p>ترويجي (لا يُسحَب أبداً)</p></div></div>
                            </div>` : ''}

                            <h6><i class="fas fa-history"></i> آخر المعاملات</h6>
                            <div class="table-responsive" style="max-height:220px;overflow-y:auto;">
                                <table class="table table-sm">
                                    <thead><tr><th>التاريخ</th><th>النوع</th><th>المبلغ</th><th>الحالة</th></tr></thead>
                                    <tbody>
                                        ${(transactions.slice(0, 10)).map(tx => `
                                            <tr>
                                                <td>${formatDate(tx.createdAt)}</td>
                                                <td>${this.txTypeText(tx.type)}</td>
                                                <td class="${tx.amount < 0 ? 'text-danger' : 'text-success'}">${tx.amount > 0 ? '+' : ''}${tx.amount} ${tx.currency}</td>
                                                <td>${this.statusText(tx.status)}</td>
                                            </tr>
                                        `).join('') || '<tr><td colspan="4" class="text-center text-muted">لا توجد معاملات بعد</td></tr>'}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                        <div class="modal-footer">
                            <button class="btn btn-secondary" data-dismiss>إغلاق</button>
                            <button class="btn btn-success" id="fundsBtn"><i class="fas fa-coins"></i> تعديل الرصيد</button>
                            <button class="btn btn-info text-white" id="transferBeansBtn"><i class="fas fa-exchange-alt"></i> تحويل ألماس إلى قابل للسحب</button>
                            <button class="btn ${user.isAgent ? 'btn-secondary' : 'btn-info text-white'}" id="agentBtn">${user.isAgent ? 'إلغاء صلاحية الوكيل' : 'تعيين كوكيل شحن'}</button>
                            ${hasWithdrawalPin ? `<button class="btn btn-warning" id="resetPinBtn"><i class="fas fa-key"></i> إعادة تعيين رمز السحب</button>` : ''}
                            ${!user.isBanned
                                ? `<button class="btn btn-danger" id="banBtn"><i class="fas fa-ban"></i> حظر</button>`
                                : `<button class="btn btn-success" id="unbanBtn"><i class="fas fa-check"></i> إلغاء الحظر</button>`}
                        </div>
                    </div>
                </div>
            `);

            modal.querySelector('#fundsBtn').addEventListener('click', () => { modal.remove(); this.showAdjustFundsModal(userId); });
            modal.querySelector('#transferBeansBtn').addEventListener('click', () => { modal.remove(); this.showTransferBeansModal(userId); });
            modal.querySelector('#agentBtn').addEventListener('click', () => this.toggleAgentStatus(userId, !user.isAgent, modal));
            modal.querySelector('#resetPinBtn')?.addEventListener('click', () => this.confirmAction(`إعادة تعيين رمز السحب لـ${user.username}؟ سيُطلب منه إنشاء رمز جديد، والسحب سيُحظَر 24 ساعة`, async () => {
                try {
                    await this.api('POST', `/users/${userId}/reset-withdrawal-pin`);
                    this.showToast('تم تصفير رمز السحب', 'success');
                    modal.remove();
                } catch (error) { this.showToast(error.message, 'error'); }
            }, true));
            modal.querySelector('#banBtn')?.addEventListener('click', () => { modal.remove(); this.showBanModal(userId, user.username); });
            modal.querySelector('#unbanBtn')?.addEventListener('click', () => this.confirmAction(`إلغاء حظر ${user.username}؟`, async () => { await this.unbanUser(userId); modal.remove(); }, false));
        } catch (error) { this.showToast(error.message, 'error'); }
    }

    showBanModal(userId, username) {
        const modal = this.openModal(`
            <div class="modal-overlay active">
                <div class="modal-content" style="max-width:450px;">
                    <div class="modal-header"><h3><i class="fas fa-ban"></i> حظر ${escapeHtml(username)}</h3><button class="modal-close"><i class="fas fa-times"></i></button></div>
                    <div class="modal-body">
                        <div class="form-group"><label>سبب الحظر *</label><textarea class="form-control" id="banReasonInput" rows="3" required></textarea></div>
                        <div class="form-group"><label>مدة الحظر (أيام)</label><input type="number" class="form-control" id="banDurationInput" min="1" placeholder="اترك فارغاً للحظر الدائم"></div>
                    </div>
                    <div class="modal-footer">
                        <button class="btn btn-secondary" data-dismiss>إلغاء</button>
                        <button class="btn btn-danger" id="confirmBanBtn"><i class="fas fa-ban"></i> تأكيد الحظر</button>
                    </div>
                </div>
            </div>
        `);
        modal.querySelector('#confirmBanBtn').addEventListener('click', async () => {
            const reason = modal.querySelector('#banReasonInput').value.trim();
            const duration = modal.querySelector('#banDurationInput').value;
            if (!reason) { this.showToast('يرجى إدخال سبب الحظر', 'error'); return; }
            try {
                await this.api('POST', `/users/${userId}/ban`, { reason, duration: duration ? parseInt(duration) : null });
                this.showToast('تم حظر المستخدم بنجاح', 'success');
                modal.remove();
                document.getElementById('admin-modal-root').querySelectorAll('.modal-overlay').forEach(m => m.remove());
                this.loadUsers(this.state.users.page || 1, this.state.users.search || '');
            } catch (error) { this.showToast(error.message, 'error'); }
        });
    }

    async unbanUser(userId) {
        try {
            await this.api('POST', `/users/${userId}/unban`);
            this.showToast('تم إلغاء الحظر بنجاح', 'success');
            this.loadUsers(this.state.users.page || 1, this.state.users.search || '');
        } catch (error) { this.showToast(error.message, 'error'); }
    }

    async toggleAgentStatus(userId, makeAgent, parentModal) {
        if (makeAgent) {
            this.promptModal('تعيين كوكيل شحن', 'رقم واتساب الوكيل (مع رمز الدولة)...', async (whatsapp) => {
                if (!whatsapp) return;
                try {
                    await this.api('POST', `/users/${userId}/set-agent`, { isAgent: true, agentWhatsapp: whatsapp });
                    this.showToast('تم تعيين الوكيل', 'success');
                    if (parentModal) parentModal.remove();
                    this.showUserDetails(userId);
                } catch (error) { this.showToast(error.message, 'error'); }
            }, { confirmText: 'تعيين' });
        } else {
            try {
                await this.api('POST', `/users/${userId}/set-agent`, { isAgent: false, agentWhatsapp: null });
                this.showToast('تم إلغاء صلاحية الوكيل', 'success');
                if (parentModal) parentModal.remove();
                this.showUserDetails(userId);
            } catch (error) { this.showToast(error.message, 'error'); }
        }
    }

    showAdjustFundsModal(userId) {
        const modal = this.openModal(`
            <div class="modal-overlay active">
                <div class="modal-content" style="max-width:450px;">
                    <div class="modal-header"><h3><i class="fas fa-coins"></i> تعديل الرصيد</h3><button class="modal-close"><i class="fas fa-times"></i></button></div>
                    <div class="modal-body">
                        <p class="text-muted small">استخدم قيمة سالبة للخصم، وموجبة للإضافة.</p>
                        <div class="form-group"><label>تغيير الرصيد ($)</label><input type="number" step="0.01" class="form-control" id="balanceChangeInput" value="0"></div>
                        <div class="form-group"><label>تغيير الكوينز</label><input type="number" class="form-control" id="coinsChangeInput" value="0"></div>
                        <div class="form-group"><label>السبب * (سيُسجَّل في سجل التدقيق)</label><textarea class="form-control" id="fundsReasonInput" rows="2" required></textarea></div>
                    </div>
                    <div class="modal-footer">
                        <button class="btn btn-secondary" data-dismiss>إلغاء</button>
                        <button class="btn btn-success" id="confirmFundsBtn"><i class="fas fa-check"></i> تأكيد التعديل</button>
                    </div>
                </div>
            </div>
        `);
        modal.querySelector('#confirmFundsBtn').addEventListener('click', async () => {
            const balanceChange = parseFloat(modal.querySelector('#balanceChangeInput').value) || 0;
            const coinsChange = parseInt(modal.querySelector('#coinsChangeInput').value) || 0;
            const reason = modal.querySelector('#fundsReasonInput').value.trim();
            try {
                const result = await this.api('POST', `/users/${userId}/adjust-funds`, { balanceChange, coinsChange, reason });
                this.showToast(result.message, 'success');
                modal.remove();
                this.loadUsers(this.state.users.page || 1, this.state.users.search || '');
            } catch (error) { this.showToast(error.message, 'error'); }
        });
    }

    // 🛡️ مراجعة ما قبل الدمج v2 (البند 2): beans_p (ترويجي، لا يصل للدولار) -> beans_w (قابل
    // للسحب) — تحويل يدوي موثَّق لحالات فردية (تسوية نزاع، تعويض مستخدم استلم هدايا حقيقية
    // قبل الترحيل...). نفس نمط showAdjustFundsModal أعلاه بالضبط
    showTransferBeansModal(userId) {
        const modal = this.openModal(`
            <div class="modal-overlay active">
                <div class="modal-content" style="max-width:450px;">
                    <div class="modal-header"><h3><i class="fas fa-exchange-alt"></i> تحويل ألماس إلى قابل للسحب</h3><button class="modal-close"><i class="fas fa-times"></i></button></div>
                    <div class="modal-body">
                        <p class="text-muted small">يحوّل من الألماس الترويجي (beans_p) إلى الألماس القابل للسحب نقداً (beans_w) لهذا المستخدم فقط.</p>
                        <div class="form-group"><label>الكمية</label><input type="number" min="1" step="1" class="form-control" id="transferAmountInput" value="0"></div>
                        <div class="form-group"><label>السبب * (سيُسجَّل في سجل التدقيق)</label><textarea class="form-control" id="transferReasonInput" rows="2" required></textarea></div>
                    </div>
                    <div class="modal-footer">
                        <button class="btn btn-secondary" data-dismiss>إلغاء</button>
                        <button class="btn btn-info text-white" id="confirmTransferBtn"><i class="fas fa-check"></i> تأكيد التحويل</button>
                    </div>
                </div>
            </div>
        `);
        modal.querySelector('#confirmTransferBtn').addEventListener('click', async () => {
            const amount = parseInt(modal.querySelector('#transferAmountInput').value, 10) || 0;
            const reason = modal.querySelector('#transferReasonInput').value.trim();
            try {
                const result = await this.api('POST', `/users/${userId}/transfer-beans-to-withdrawable`, { amount, reason });
                this.showToast(result.message, 'success');
                modal.remove();
            } catch (error) { this.showToast(error.message, 'error'); }
        });
    }

    // ================= Deposits =================
    async loadDeposits(page = 1) {
        const status = document.getElementById('depositsStatusFilter')?.value || 'pending';
        try {
            const data = await this.api('GET', `/deposits?status=${status}&page=${page}`);
            const c = document.getElementById('depositsListContainer');
            if (!data.deposits.length) { c.innerHTML = '<div class="empty-state"><i class="fas fa-inbox fa-2x"></i><p>لا توجد طلبات</p></div>'; this.renderPagination('depositsPagination', 0, 1, () => {}); return; }

            c.innerHTML = data.deposits.map(d => `
                <div class="top-user-item" style="align-items:flex-start;">
                    <img src="${d.user?.profileImage || 'https://i.ibb.co/601T5nRV/7d580cf284dbd895ae2db4b598ec8bb2.jpg'}" class="top-user-avatar">
                    <div class="top-user-info" style="flex:2">
                        <div class="username">${escapeHtml(d.user?.username || 'مستخدم محذوف')}</div>
                        <div style="font-size:0.85rem;color:#7f8c8d;">المبلغ: <strong>$${d.amount}</strong> | ${formatDate(d.createdAt)}
                        ${d.receiptImage ? `<br><a href="${d.receiptImage}" target="_blank">عرض الإيصال <i class="fas fa-external-link-alt"></i></a>` : '<br><span class="text-warning">لم يُرفَع إيصال بعد</span>'}
                        </div>
                    </div>
                    ${d.status === 'pending' ? `
                        <div style="display:flex; gap:6px;">
                            <button class="btn-action btn-view" data-approve="${d._id}" title="قبول"><i class="fas fa-check"></i></button>
                            <button class="btn-action btn-delete" data-reject="${d._id}" title="رفض"><i class="fas fa-times"></i></button>
                        </div>
                    ` : `<span class="status-badge ${d.status === 'completed' ? 'status-completed' : 'status-banned'}">${this.statusText(d.status)}</span>`}
                </div>
            `).join('');

            c.querySelectorAll('[data-approve]').forEach(btn => btn.addEventListener('click', () =>
                this.confirmAction('تأكيد الموافقة على طلب الشحن؟', async () => {
                    await this.api('POST', `/deposits/${btn.dataset.approve}/approve`);
                    this.showToast('تمت الموافقة', 'success'); this.loadDeposits(page);
                }, false)
            ));
            c.querySelectorAll('[data-reject]').forEach(btn => btn.addEventListener('click', () => {
                this.promptModal('رفض طلب الشحن', 'سبب الرفض...', (reason) => {
                    this.api('POST', `/deposits/${btn.dataset.reject}/reject`, { reason })
                        .then(() => { this.showToast('تم الرفض', 'success'); this.loadDeposits(page); })
                        .catch(e => this.showToast(e.message, 'error'));
                }, { confirmText: 'رفض', danger: true });
            }));

            this.renderPagination('depositsPagination', data.totalPages, data.currentPage, (p) => this.loadDeposits(p));
        } catch (error) { this.showToast(error.message, 'error'); }
    }

    // ================= Deposit Intents (شحن الكوينزات عبر شام كاش) =================
    async loadDepositIntents(page = 1) {
        const status = document.getElementById('depositIntentsStatusFilter')?.value || 'submitted';
        // ✅ مراجعة PR (بند 1): same_ip إشارة رمادية محايدة فقط (CGNAT) — لا تحمل نفس وزن
        // linked_accounts/duplicate_receipt_hash (ربط فعلي حقيقي)
        const RISK_META = {
            account_under_7_days: { label: 'حساب أصغر من 7 أيام', cls: 'bg-warning text-dark' },
            linked_accounts: { label: 'حسابات مرتبطة (جهاز/محفظة)', cls: 'bg-danger' },
            duplicate_receipt_hash: { label: 'إيصال مكرَّر', cls: 'bg-danger' }
        };
        const riskChip = (flag) => {
            if (RISK_META[flag]) return `<span class="badge ${RISK_META[flag].cls}">${RISK_META[flag].label}</span>`;
            if (flag.startsWith('previous_rejections:')) return `<span class="badge bg-warning text-dark">رفض سابق ×${flag.split(':')[1]}</span>`;
            if (flag.startsWith('same_ip:')) return `<span class="badge bg-secondary">نفس IP مع ${flag.split(':')[1]} حساب</span>`;
            return `<span class="badge bg-secondary">${escapeHtml(flag)}</span>`;
        };
        const DEFAULT_AVATAR = 'https://i.ibb.co/601T5nRV/7d580cf284dbd895ae2db4b598ec8bb2.jpg';
        // ✅ لا صور معطوبة إطلاقاً: onerror يبدّل لصورة افتراضية مرة واحدة فقط (onerror=null يمنع حلقة)
        const avatarHTML = (url, size = 42) => `<img src="${escapeHtml(url || DEFAULT_AVATAR)}" style="width:${size}px;height:${size}px;border-radius:50%;object-fit:cover;flex:none" onerror="this.onerror=null;this.src='${DEFAULT_AVATAR}'">`;
        const BONUS_LABELS = { package: 'بونص الباقة', method: 'بونص شام كاش', first_recharge: 'مضاعفة أول شحنة' };
        const fmtCoins = (n) => (n || 0).toLocaleString('en-US');

        try {
            const data = await this.api('GET', `/deposit-intents?status=${status}&page=${page}`);
            const c = document.getElementById('depositIntentsListContainer');
            if (!data.intents.length) { c.innerHTML = '<div class="empty-state"><i class="fas fa-inbox fa-2x"></i><p>لا توجد طلبات</p></div>'; this.renderPagination('depositIntentsPagination', 0, 1, () => {}); return; }

            const statusLabel = { awaiting_payment: 'بانتظار الدفع', submitted: 'قيد المراجعة', approved: 'مقبول', rejected: 'مرفوض', expired: 'منتهي' };
            const statusClass = { approved: 'status-completed', rejected: 'status-banned', expired: 'status-banned', awaiting_payment: 'status-pending' };

            c.innerHTML = data.intents.map(it => {
                const exact = ((it.exactAmountCents || 0) / 100).toFixed(2);
                const finalTotal = it.status === 'approved' && it.creditedCoins != null ? it.creditedCoins : it.totalCoinsSnapshot;
                const creditedDiffers = it.status === 'approved' && it.creditedCoins != null && it.creditedCoins !== it.totalCoinsSnapshot;
                return `
                <div class="card mb-3">
                    <div class="card-body p-3">
                        <div class="d-flex align-items-center gap-2 mb-2">
                            ${avatarHTML(it.user?.profileImage)}
                            <div class="flex-grow-1" style="min-width:0">
                                <div class="fw-bold text-truncate">${escapeHtml(it.user?.username || 'مستخدم محذوف')}</div>
                                <div class="text-muted" style="font-size:0.78rem">${formatDate(it.createdAt)}</div>
                            </div>
                            ${it.status !== 'submitted' ? `<span class="status-badge ${statusClass[it.status] || ''}">${statusLabel[it.status] || it.status}</span>` : ''}
                        </div>

                        <div class="d-flex flex-wrap justify-content-between align-items-start gap-2 mb-2">
                            <div>
                                <div class="fw-bold" style="font-size:1.4rem;color:var(--admin-primary)">$${exact}</div>
                                <div class="text-muted" style="font-size:0.78rem">أصل الطلب: $${it.amountUsd}</div>
                            </div>
                            <div style="font-size:0.82rem">
                                <div class="d-flex align-items-center gap-1 justify-content-end">المرجع: <b>${escapeHtml(it.refCode)}</b>
                                    <button type="button" class="btn btn-sm btn-link p-0 copy-chip" data-copy="${escapeHtml(it.refCode)}" title="نسخ"><i class="fas fa-copy"></i></button>
                                </div>
                                ${it.txnNo ? `<div class="d-flex align-items-center gap-1 justify-content-end">رقم العملية: <b style="font-size:1.05rem">${escapeHtml(it.txnNo)}</b>
                                    <button type="button" class="btn btn-sm btn-link p-0 copy-chip" data-copy="${escapeHtml(it.txnNo)}" title="نسخ"><i class="fas fa-copy"></i></button>
                                </div>` : ''}
                                ${it.senderName ? `<div class="d-flex align-items-center gap-1 justify-content-end">المرسل في شام كاش: <b>${escapeHtml(it.senderName)}</b>
                                    <button type="button" class="btn btn-sm btn-link p-0 copy-chip" data-copy="${escapeHtml(it.senderName)}" title="نسخ"><i class="fas fa-copy"></i></button>
                                </div>` : ''}
                            </div>
                        </div>

                        <div class="bg-light rounded p-2 mb-2" style="font-size:0.82rem">
                            <div class="d-flex justify-content-between"><span>الأساس</span><b>${fmtCoins(it.baseCoins)} 🪙</b></div>
                            ${(it.bonusLines || []).map(b => `<div class="d-flex justify-content-between text-success"><span>${BONUS_LABELS[b.type] || b.type}</span><b>+${fmtCoins(b.coins)}</b></div>`).join('')}
                            <div class="d-flex justify-content-between border-top pt-1 mt-1 fw-bold"><span>${it.status === 'approved' ? 'أُودِع فعلياً' : 'الإجمالي'}</span><span>${fmtCoins(finalTotal)} 🪙</span></div>
                            ${creditedDiffers ? `<div class="text-warning" style="font-size:0.74rem">* يقل عن اللقطة الأصلية (${fmtCoins(it.totalCoinsSnapshot)}) — بند أول شحنة أُسقِط وقت الموافقة</div>` : ''}
                        </div>

                        ${it.receiptImage
                            ? `<a href="${it.receiptImage}" target="_blank" class="d-inline-block mb-2"><img src="${it.receiptImage}" style="width:64px;height:64px;object-fit:cover;border-radius:8px;border:1px solid var(--admin-border)" alt="الإيصال"></a>`
                            : `<div class="text-muted mb-2" style="font-size:0.78rem"><i class="far fa-image"></i> لا يوجد إيصال مرفق</div>`}

                        ${(it.riskFlags || []).length ? `<div class="d-flex flex-wrap gap-1 mb-2">${it.riskFlags.map(riskChip).join('')}</div>` : ''}

                        ${it.status === 'submitted' ? `
                            <div class="text-warning mb-2" style="font-size:0.76rem"><i class="fas fa-triangle-exclamation"></i> طابِق رقم العملية والمبلغ واسم المرسل في تطبيق شام كاش قبل القبول</div>
                            <div class="d-flex gap-2">
                                <button type="button" class="btn btn-success flex-fill" data-approve="${it._id}"><i class="fas fa-check"></i> قبول</button>
                                <button type="button" class="btn btn-danger flex-fill" data-reject="${it._id}"><i class="fas fa-times"></i> رفض</button>
                            </div>
                        ` : ''}
                    </div>
                </div>
            `; }).join('');

            c.querySelectorAll('.copy-chip').forEach(btn => btn.addEventListener('click', () =>
                navigator.clipboard.writeText(btn.dataset.copy).then(() => this.showToast('تم النسخ', 'success'))
            ));
            c.querySelectorAll('[data-approve]').forEach(btn => btn.addEventListener('click', () =>
                this.confirmAction('تأكيد الموافقة وإيداع الكوينز؟', async () => {
                    await this.api('POST', `/deposit-intents/${btn.dataset.approve}/approve`);
                    this.showToast('تمت الموافقة', 'success'); this.loadDepositIntents(page);
                }, false)
            ));
            c.querySelectorAll('[data-reject]').forEach(btn => btn.addEventListener('click', () => {
                this.promptModal('رفض طلب الشحن', 'سبب الرفض...', (reason) => {
                    this.api('POST', `/deposit-intents/${btn.dataset.reject}/reject`, { reason })
                        .then(() => { this.showToast('تم الرفض', 'success'); this.loadDepositIntents(page); })
                        .catch(e => this.showToast(e.message, 'error'));
                }, { confirmText: 'رفض', danger: true });
            }));

            this.renderPagination('depositIntentsPagination', data.totalPages, data.currentPage, (p) => this.loadDepositIntents(p));
        } catch (error) { this.showToast(error.message, 'error'); }
    }

    // ================= Withdrawals =================
    async loadWithdrawals() {
        const status = document.getElementById('withdrawalStatusFilter')?.value || 'pending';
        try {
            const data = await this.api('GET', `/withdrawals?status=${status}`);
            const c = document.getElementById('withdrawalsListContainer');
            if (!data.data.withdrawals.length) { c.innerHTML = '<div class="empty-state"><i class="fas fa-inbox fa-2x"></i><p>لا توجد طلبات</p></div>'; return; }

            c.innerHTML = data.data.withdrawals.map(w => `
                <div class="top-user-item" style="align-items:flex-start;">
                    <img src="${w.user?.profileImage || 'https://i.ibb.co/601T5nRV/7d580cf284dbd895ae2db4b598ec8bb2.jpg'}" class="top-user-avatar">
                    <div class="top-user-info" style="flex:2">
                        <div class="username">${escapeHtml(w.user?.username || 'مستخدم محذوف')}</div>
                        <div style="font-size:0.85rem;color:#7f8c8d;">
                            ${w.method === 'sham_cash' ? `شام كاش - المحفظة: ${escapeHtml(w.walletNumber || '')}` : `مكتب - ${escapeHtml(w.officeInfo?.country || '')}/${escapeHtml(w.officeInfo?.governorate || '')} - ${escapeHtml(w.officeInfo?.phone || '')}`}
                            <br>الاسم: ${escapeHtml(w.fullName)} | المبلغ: <strong>${w.amount}$</strong>
                        </div>
                    </div>
                    ${w.status === 'pending' ? `
                        <div style="display:flex; gap:6px;">
                            <button class="btn-action btn-view" data-approve="${w._id}" title="قبول"><i class="fas fa-check"></i></button>
                            <button class="btn-action btn-delete" data-reject="${w._id}" title="رفض"><i class="fas fa-times"></i></button>
                        </div>
                    ` : `<span class="status-badge ${w.status === 'completed' ? 'status-completed' : 'status-banned'}">${w.status === 'completed' ? 'مقبول' : 'مرفوض'}</span>`}
                </div>
            `).join('');

            c.querySelectorAll('[data-approve]').forEach(btn => btn.addEventListener('click', () =>
                this.confirmAction('تأكيد الموافقة على السحب؟', async () => {
                    await this.api('POST', `/withdrawals/${btn.dataset.approve}/review`, { action: 'approve' });
                    this.showToast('تمت الموافقة', 'success'); this.loadWithdrawals();
                }, false)
            ));
            c.querySelectorAll('[data-reject]').forEach(btn => btn.addEventListener('click', () => {
                this.promptModal('رفض طلب السحب', 'سبب الرفض...', (reason) => {
                    this.api('POST', `/withdrawals/${btn.dataset.reject}/review`, { action: 'reject', reason })
                        .then(() => { this.showToast('تم الرفض واسترداد الرصيد', 'success'); this.loadWithdrawals(); })
                        .catch(e => this.showToast(e.message, 'error'));
                }, { confirmText: 'رفض', danger: true });
            }));
        } catch (error) { this.showToast(error.message, 'error'); }
    }

    // ================= Custom Gifts (هدايا v2 — المرحلة 4) =================
    async loadCustomGifts() {
        const status = document.getElementById('customGiftsStatusFilter')?.value || 'pending';
        try {
            const data = await this.api('GET', `/custom-gifts?status=${status}`);
            const c = document.getElementById('customGiftsListContainer');
            if (!data.data.customGifts.length) { c.innerHTML = '<div class="empty-state"><i class="fas fa-inbox fa-2x"></i><p>لا توجد هدايا</p></div>'; return; }

            const statusBadge = (g) => g.status === 'pending'
                ? ''
                : g.status === 'approved'
                    ? '<span class="status-badge status-completed">مقبولة</span>'
                    : `<span class="status-badge status-banned" title="${escapeHtml(g.rejectReason || '')}">مرفوضة</span>`;

            c.innerHTML = data.data.customGifts.map(g => `
                <div class="top-user-item" style="align-items:flex-start;">
                    <img src="${g.imageUrl}" class="top-user-avatar" style="border-radius:10px;object-fit:cover;">
                    <div class="top-user-info" style="flex:2">
                        <div class="username">${escapeHtml(g.name)}</div>
                        <div style="font-size:0.85rem;color:#7f8c8d;">
                            المالك: ${escapeHtml(g.owner?.username || 'مستخدم محذوف')} |
                            رسم التصميم: <strong>${g.createCost}</strong> | سعر الإرسال: <strong>${g.sendPrice}</strong>
                            ${g.status === 'rejected' && g.rejectReason ? `<br>سبب الرفض: ${escapeHtml(g.rejectReason)}` : ''}
                        </div>
                    </div>
                    ${g.status === 'pending' ? `
                        <div style="display:flex; gap:6px;">
                            <button class="btn-action btn-view" data-approve="${g._id}" title="قبول"><i class="fas fa-check"></i></button>
                            <button class="btn-action btn-delete" data-reject="${g._id}" title="رفض"><i class="fas fa-times"></i></button>
                        </div>
                    ` : statusBadge(g)}
                </div>
            `).join('');

            c.querySelectorAll('[data-approve]').forEach(btn => btn.addEventListener('click', () =>
                this.confirmAction('تأكيد الموافقة على هذي الهدية المخصّصة؟', async () => {
                    await this.api('POST', `/custom-gifts/${btn.dataset.approve}/review`, { action: 'approve' });
                    this.showToast('تمت الموافقة', 'success'); this.loadCustomGifts();
                }, false)
            ));
            c.querySelectorAll('[data-reject]').forEach(btn => btn.addEventListener('click', () => {
                this.promptModal('رفض الهدية المخصّصة', 'سبب الرفض...', (reason) => {
                    this.api('POST', `/custom-gifts/${btn.dataset.reject}/review`, { action: 'reject', reason })
                        .then(() => { this.showToast('تم الرفض واسترداد رسم التصميم', 'success'); this.loadCustomGifts(); })
                        .catch(e => this.showToast(e.message, 'error'));
                }, { confirmText: 'رفض', danger: true });
            }));
        } catch (error) { this.showToast(error.message, 'error'); }
    }

    // ================= Transactions =================
    async loadTransactions(page = 1, search = '') {
        const type = document.getElementById('transactionsTypeFilter')?.value || 'all';
        try {
            const data = await this.api('GET', `/transactions?type=${type}&page=${page}&search=${encodeURIComponent(search)}`);
            const c = document.getElementById('transactionsListContainer');
            if (!data.transactions.length) { c.innerHTML = '<div class="empty-state"><i class="fas fa-inbox fa-2x"></i><p>لا توجد معاملات بعد — ستظهر هنا نتائج المعارك والتعديلات اليدوية للرصيد</p></div>'; this.renderPagination('transactionsPagination', 0, 1, () => {}); return; }

            c.innerHTML = `<table class="table table-hover"><thead><tr><th>المستخدم</th><th>النوع</th><th>المبلغ</th><th>الحالة</th><th>الوصف</th><th>التاريخ</th></tr></thead><tbody>
                ${data.transactions.map(tx => `
                    <tr>
                        <td>${escapeHtml(tx.user?.username || '-')}</td>
                        <td>${this.txTypeText(tx.type)}</td>
                        <td class="${tx.amount < 0 ? 'text-danger' : 'text-success'}">${tx.amount > 0 ? '+' : ''}${tx.amount} ${tx.currency}</td>
                        <td>${this.statusText(tx.status)}</td>
                        <td>${escapeHtml(tx.description || '-')}</td>
                        <td>${formatDate(tx.createdAt)}</td>
                    </tr>
                `).join('')}
            </tbody></table>`;

            this.renderPagination('transactionsPagination', data.totalPages, data.currentPage, (p) => this.loadTransactions(p, search));
        } catch (error) { this.showToast(error.message, 'error'); }
    }

    // ================= Agents (feat/agents-v1) =================
    async loadAgents() {
        const c = document.getElementById('agentsPageContainer');
        c.innerHTML = `
            <div class="d-flex gap-2 mb-3">
                <button class="btn btn-sm ${this.agentsSubTab === 'list' ? 'btn-primary' : 'btn-outline-primary'}" id="ag-tab-list">الوكلاء</button>
                <button class="btn btn-sm ${this.agentsSubTab === 'transfers' ? 'btn-primary' : 'btn-outline-primary'}" id="ag-tab-transfers">التحويلات</button>
                <button class="btn btn-sm ${this.agentsSubTab === 'reports' ? 'btn-primary' : 'btn-outline-primary'}" id="ag-tab-reports">البلاغات</button>
                <button class="btn btn-sm btn-success ms-auto" id="ag-create-btn"><i class="fas fa-plus"></i> إضافة وكيل</button>
            </div>
            <div id="agentsSubContainer"></div>
        `;
        document.getElementById('ag-tab-list').addEventListener('click', () => { this.agentsSubTab = 'list'; this.loadAgents(); });
        document.getElementById('ag-tab-transfers').addEventListener('click', () => { this.agentsSubTab = 'transfers'; this.loadAgents(); });
        document.getElementById('ag-tab-reports').addEventListener('click', () => { this.agentsSubTab = 'reports'; this.loadAgents(); });
        document.getElementById('ag-create-btn').addEventListener('click', () => this.showCreateAgentModal());

        if (this.agentsSubTab === 'list') await this.loadAgentsList();
        else if (this.agentsSubTab === 'transfers') await this.loadAgentTransfersLog();
        else await this.loadAgentReports();
    }

    async loadAgentsList() {
        const TIER_LABEL = { bronze: 'برونزي', silver: 'فضي', gold: 'ذهبي' };
        try {
            const result = await this.api('GET', '/agents');
            const data = result.data;
            const c = document.getElementById('agentsSubContainer');
            if (!data.agents.length) { c.innerHTML = '<div class="empty-state"><i class="fas fa-handshake fa-2x"></i><p>لا يوجد وكلاء بعد</p></div>'; return; }
            c.innerHTML = `<div class="table-responsive"><table class="table table-hover"><thead><tr>
                <th>الوكيل</th><th>الحالة</th><th>الفئة</th><th>المخزون</th><th>التقييم</th><th>التحويلات</th><th></th>
            </tr></thead><tbody>
                ${data.agents.map(a => `
                    <tr>
                        <td>${escapeHtml(a.user?.username || '-')} <small class="text-muted">#${escapeHtml(a.user?.customId || '')}</small></td>
                        <td><span class="status-badge ${a.status === 'active' ? 'status-completed' : 'status-banned'}">${a.status === 'active' ? 'نشط' : 'موقوف'}</span></td>
                        <td>
                            <select class="form-control form-control-sm ag-tier-select" data-agent="${a._id}" style="width:auto">
                                <option value="" ${!a.tierOverride ? 'selected' : ''}>تلقائي (${TIER_LABEL[a.tier]})</option>
                                <option value="bronze" ${a.tierOverride === 'bronze' ? 'selected' : ''}>برونزي</option>
                                <option value="silver" ${a.tierOverride === 'silver' ? 'selected' : ''}>فضي</option>
                                <option value="gold" ${a.tierOverride === 'gold' ? 'selected' : ''}>ذهبي</option>
                            </select>
                        </td>
                        <td>${(a.user?.walletAgentInventory || 0).toLocaleString('en-US')}</td>
                        <td>★ ${a.ratingCount > 0 ? (a.ratingSum / a.ratingCount).toFixed(1) : '-'} (${a.ratingCount})</td>
                        <td>${a.totalTransfers}</td>
                        <td class="d-flex gap-1">
                            <button class="btn btn-sm btn-outline-success ag-topup-btn" data-agent="${a._id}" data-name="${escapeHtml(a.user?.username || '')}">شحن</button>
                            <button class="btn btn-sm ${a.status === 'active' ? 'btn-outline-danger' : 'btn-outline-success'} ag-status-btn" data-agent="${a._id}" data-status="${a.status === 'active' ? 'suspended' : 'active'}">${a.status === 'active' ? 'تعليق' : 'تفعيل'}</button>
                            <button class="btn btn-sm btn-outline-secondary ag-summary-btn" data-agent="${a._id}">تفاصيل</button>
                        </td>
                    </tr>
                `).join('')}
            </tbody></table></div>`;

            c.querySelectorAll('.ag-tier-select').forEach(sel => {
                sel.addEventListener('change', async () => {
                    try {
                        await this.api('POST', `/agents/${sel.dataset.agent}/tier-override`, { tier: sel.value || null });
                        this.showToast('تم تحديث الفئة', 'success');
                        this.loadAgentsList();
                    } catch (error) { this.showToast(error.message, 'error'); }
                });
            });
            c.querySelectorAll('.ag-status-btn').forEach(btn => {
                btn.addEventListener('click', () => this.confirmAction(`تغيير حالة الوكيل إلى "${btn.dataset.status === 'active' ? 'نشط' : 'موقوف'}"؟`, async () => {
                    try {
                        await this.api('POST', `/agents/${btn.dataset.agent}/status`, { status: btn.dataset.status });
                        this.showToast('تم التحديث', 'success');
                        this.loadAgentsList();
                    } catch (error) { this.showToast(error.message, 'error'); }
                }, btn.dataset.status === 'suspended'));
            });
            c.querySelectorAll('.ag-topup-btn').forEach(btn => btn.addEventListener('click', () => this.showAgentTopupModal(btn.dataset.agent, btn.dataset.name)));
            c.querySelectorAll('.ag-summary-btn').forEach(btn => btn.addEventListener('click', () => this.showAgentSummaryModal(btn.dataset.agent)));
        } catch (error) { this.showToast(error.message, 'error'); }
    }

    showCreateAgentModal() {
        const modal = this.openModal(`
            <div class="modal-overlay active"><div class="modal-content" style="max-width:420px;">
                <div class="modal-header"><h3><i class="fas fa-handshake"></i> إضافة وكيل</h3><button class="modal-close"><i class="fas fa-times"></i></button></div>
                <div class="modal-body">
                    <div class="form-group"><label>معرّف المستخدم (ID) *</label><input type="text" class="form-control" id="ag-new-customid"></div>
                    <div class="form-group"><label>اسم العرض (اختياري)</label><input type="text" class="form-control" id="ag-new-displayname"></div>
                </div>
                <div class="modal-footer"><button class="btn btn-secondary" data-dismiss>إلغاء</button><button class="btn btn-success" id="ag-new-submit">إضافة</button></div>
            </div></div>
        `);
        modal.querySelector('#ag-new-submit').addEventListener('click', async () => {
            const customId = modal.querySelector('#ag-new-customid').value.trim();
            const displayName = modal.querySelector('#ag-new-displayname').value.trim();
            if (!customId) { this.showToast('أدخل معرّف المستخدم', 'error'); return; }
            try {
                await this.api('POST', '/agents', { customId, displayName: displayName || undefined });
                this.showToast('تم تعيين الوكيل', 'success');
                modal.remove();
                this.loadAgentsList();
            } catch (error) { this.showToast(error.message, 'error'); }
        });
    }

    showAgentTopupModal(agentId, agentName) {
        const modal = this.openModal(`
            <div class="modal-overlay active"><div class="modal-content" style="max-width:420px;">
                <div class="modal-header"><h3><i class="fas fa-coins"></i> شحن مخزون ${escapeHtml(agentName)}</h3><button class="modal-close"><i class="fas fa-times"></i></button></div>
                <div class="modal-body">
                    <div class="form-group"><label>المبلغ ($) *</label><input type="number" min="0.01" step="0.01" class="form-control" id="ag-topup-usd"></div>
                    <div class="form-group"><label>رقم عملية الدفع (مرجع فريد) *</label><input type="text" class="form-control" id="ag-topup-txn"></div>
                    <div class="form-group"><label>ملاحظة</label><textarea class="form-control" id="ag-topup-note" rows="2"></textarea></div>
                </div>
                <div class="modal-footer"><button class="btn btn-secondary" data-dismiss>إلغاء</button><button class="btn btn-success" id="ag-topup-submit">شحن</button></div>
            </div></div>
        `);
        modal.querySelector('#ag-topup-submit').addEventListener('click', async () => {
            const usd = parseFloat(modal.querySelector('#ag-topup-usd').value);
            const txnNo = modal.querySelector('#ag-topup-txn').value.trim();
            const note = modal.querySelector('#ag-topup-note').value.trim();
            if (!usd || usd <= 0) { this.showToast('أدخل مبلغاً صالحاً', 'error'); return; }
            if (!txnNo) { this.showToast('أدخل رقم عملية الدفع', 'error'); return; }
            try {
                const result = await this.api('POST', `/agents/${agentId}/topup`, { usd, txnNo, note });
                this.showToast(`تم شحن ${result.data.purchase.coins.toLocaleString('en-US')} كوينز`, 'success');
                modal.remove();
                this.loadAgentsList();
            } catch (error) { this.showToast(error.message, 'error'); }
        });
    }

    async showAgentSummaryModal(agentId) {
        try {
            const result = await this.api('GET', `/agents/${agentId}/summary`);
            const data = result.data;
            const TIER_LABEL = { bronze: 'برونزي', silver: 'فضي', gold: 'ذهبي' };
            this.openModal(`
                <div class="modal-overlay active"><div class="modal-content" style="max-width:650px;">
                    <div class="modal-header"><h3><i class="fas fa-handshake"></i> ${escapeHtml(data.agent.user?.username || '')}</h3><button class="modal-close"><i class="fas fa-times"></i></button></div>
                    <div class="modal-body">
                        <div class="stats-grid" style="grid-template-columns:repeat(3,1fr);gap:10px;margin-bottom:15px;">
                            <div class="stat-card success" style="padding:12px;"><div class="stat-info"><h3 style="font-size:1.2rem;">${(data.inventoryCoins || 0).toLocaleString('en-US')}</h3><p>المخزون</p></div></div>
                            <div class="stat-card warning" style="padding:12px;"><div class="stat-info"><h3 style="font-size:1.2rem;">${TIER_LABEL[data.tier]}</h3><p>الفئة</p></div></div>
                            <div class="stat-card primary" style="padding:12px;"><div class="stat-info"><h3 style="font-size:1.2rem;">${data.openReports}</h3><p>بلاغات مفتوحة</p></div></div>
                        </div>
                        <h6>آخر شحنات المخزون</h6>
                        <div class="table-responsive mb-3" style="max-height:180px;overflow-y:auto;"><table class="table table-sm"><tbody>
                            ${data.purchases.map(p => `<tr><td>${formatDate(p.createdAt)}</td><td>$${p.usd}</td><td>${p.coins.toLocaleString('en-US')} كوينز</td><td>${escapeHtml(p.txnNo)}</td></tr>`).join('') || '<tr><td class="text-muted">لا توجد شحنات بعد</td></tr>'}
                        </tbody></table></div>
                        <h6>آخر التحويلات</h6>
                        <div class="table-responsive" style="max-height:180px;overflow-y:auto;"><table class="table table-sm"><tbody>
                            ${data.transfers.map(t => `<tr><td>${formatDate(t.createdAt)}</td><td>${escapeHtml(t.toUser?.username || '-')}</td><td>${t.coins.toLocaleString('en-US')} كوينز</td></tr>`).join('') || '<tr><td class="text-muted">لا توجد تحويلات بعد</td></tr>'}
                        </tbody></table></div>
                    </div>
                    <div class="modal-footer"><button class="btn btn-secondary" data-dismiss>إغلاق</button></div>
                </div></div>
            `);
        } catch (error) { this.showToast(error.message, 'error'); }
    }

    async loadAgentTransfersLog() {
        try {
            const result = await this.api('GET', '/agent-transfers');
            const data = result.data;
            const c = document.getElementById('agentsSubContainer');
            if (!data.transfers.length) { c.innerHTML = '<div class="empty-state"><i class="fas fa-exchange-alt fa-2x"></i><p>لا توجد تحويلات بعد</p></div>'; return; }
            c.innerHTML = `<div class="table-responsive"><table class="table table-hover"><thead><tr>
                <th>الوكيل</th><th>المستلم</th><th>الكوينز</th><th>التاريخ</th><th>بلاغ</th>
            </tr></thead><tbody>
                ${data.transfers.map(t => `
                    <tr>
                        <td>${escapeHtml(t.agentUser?.username || '-')}</td>
                        <td>${escapeHtml(t.toUser?.username || '-')}</td>
                        <td>${t.coins.toLocaleString('en-US')}</td>
                        <td>${formatDate(t.createdAt)}</td>
                        <td>${t.report?.status === 'open' ? '<span class="status-badge status-banned">مفتوح</span>' : (t.report?.status === 'resolved' ? '<span class="status-badge status-completed">محلول</span>' : '-')}</td>
                    </tr>
                `).join('')}
            </tbody></table></div>`;
        } catch (error) { this.showToast(error.message, 'error'); }
    }

    async loadAgentReports() {
        try {
            const result = await this.api('GET', '/agent-reports?status=open');
            const data = result.data;
            const c = document.getElementById('agentsSubContainer');
            if (!data.reports.length) { c.innerHTML = '<div class="empty-state"><i class="fas fa-check-circle fa-2x"></i><p>لا توجد بلاغات مفتوحة</p></div>'; return; }
            c.innerHTML = data.reports.map(r => `
                <div class="card mb-2" style="padding:12px;">
                    <p class="mb-1"><b>${escapeHtml(r.toUser?.username || '-')}</b> أبلغ عن تحويل من <b>${escapeHtml(r.agentUser?.username || '-')}</b> (${r.coins.toLocaleString('en-US')} كوينز)</p>
                    <p class="text-muted mb-2" style="font-size:0.85rem;">${escapeHtml(r.report?.reason || '')} — ${formatDate(r.report?.reportedAt)}</p>
                    <div class="d-flex gap-2">
                        <input type="text" class="form-control form-control-sm ag-resolve-note" data-transfer="${r._id}" placeholder="ملاحظة الحل (اختياري)">
                        <button class="btn btn-sm btn-success ag-resolve-btn" data-transfer="${r._id}">حل البلاغ</button>
                    </div>
                </div>
            `).join('');
            c.querySelectorAll('.ag-resolve-btn').forEach(btn => {
                btn.addEventListener('click', async () => {
                    const note = c.querySelector(`.ag-resolve-note[data-transfer="${btn.dataset.transfer}"]`).value.trim();
                    try {
                        await this.api('POST', `/agent-reports/${btn.dataset.transfer}/resolve`, { note });
                        this.showToast('تم حل البلاغ', 'success');
                        this.loadAgentReports();
                    } catch (error) { this.showToast(error.message, 'error'); }
                });
            });
        } catch (error) { this.showToast(error.message, 'error'); }
    }

    // ================= Host weekly pool (feat/live-hours-host-center) =================
    async loadHostPool() {
        const c = document.getElementById('hostPoolPageContainer');
        c.innerHTML = '<div class="text-center text-muted py-4"><i class="fas fa-spinner fa-spin"></i></div>';
        try {
            const result = await this.api('GET', '/host-pool-this-week');
            const { hosts, thresholds, weekEnd } = result;
            c.innerHTML = `
                <p class="text-muted mb-3">الحدّ الأدنى للتأهّل: ${thresholds.poolMinHours} ساعة مؤهّلة + ${thresholds.poolMinBeans.toLocaleString('en-US')} ألماسة هذا الأسبوع (ينتهي ${formatDate(weekEnd)}) — مراجعة فقط، لا توزيع فعلي بعد.</p>
                ${hosts.length === 0 ? '<div class="empty-state"><i class="fas fa-microphone-lines fa-2x"></i><p>لا بيانات بعد هذا الأسبوع</p></div>' : `
                <div class="table-responsive"><table class="table table-hover"><thead><tr>
                    <th>المضيف</th><th>الساعات المؤهّلة</th><th>ألماس (قابل للسحب)</th><th>ألماس (مجاني)</th><th>الإجمالي</th><th>مؤهَّل؟</th>
                </tr></thead><tbody>
                    ${hosts.map(h => `
                        <tr>
                            <td>${escapeHtml(h.host?.username || '-')} <small class="text-muted">#${escapeHtml(h.host?.customId || '')}</small></td>
                            <td>${h.qualifiedHours}</td>
                            <td>${h.beansW.toLocaleString('en-US')}</td>
                            <td>${h.beansP.toLocaleString('en-US')}</td>
                            <td>${h.beansTotal.toLocaleString('en-US')}</td>
                            <td><span class="status-badge ${h.qualified ? 'status-completed' : 'status-pending'}">${h.qualified ? 'نعم' : 'لا'}</span></td>
                        </tr>
                    `).join('')}
                </tbody></table></div>`}
            `;
        } catch (error) {
            c.innerHTML = `<div class="empty-state"><p class="text-danger">${escapeHtml(error.message)}</p></div>`;
        }
    }

    // ================= Gifts =================
    // ✅ عطل الكمية المالي ×66 (تعريف الإنجاز): قائمة كمية شريط الكومبو — SystemSettings.comboQuantities
    async loadGiftComboQuantities() {
        try {
            const data = await this.api('GET', '/settings');
            const input = document.getElementById('giftComboQuantitiesInput');
            if (input) input.value = (data.settings.comboQuantities || []).join(',');
        } catch (error) { this.showToast(error.message, 'error'); }
    }
    async saveGiftComboQuantities() {
        const input = document.getElementById('giftComboQuantitiesInput');
        if (!input) return;
        const quantities = input.value.split(',').map(s => s.trim()).filter(Boolean).map(Number);
        try {
            await this.api('POST', '/gift/combo-quantities', { quantities });
            this.showToast('تم تحديث قائمة الكمية بنجاح', 'success');
            this.loadGiftComboQuantities();
        } catch (error) { this.showToast(error.message, 'error'); }
    }

    async loadGifts() {
        try {
            const saveQtyBtn = document.getElementById('saveGiftComboQuantitiesBtn');
            if (saveQtyBtn && !saveQtyBtn.dataset.wired) {
                saveQtyBtn.dataset.wired = '1';
                saveQtyBtn.addEventListener('click', () => this.saveGiftComboQuantities());
            }
            this.loadGiftComboQuantities();
            const data = await this.api('GET', '/gifts');
            const c = document.getElementById('giftsGridContainer');
            if (!data.gifts || !data.gifts.length) { c.innerHTML = '<div class="empty-state"><i class="fas fa-gift fa-2x"></i><p>لا توجد هدايا بعد</p></div>'; return; }

            c.innerHTML = data.gifts.map(g => `
                <div class="stat-card ${g.isActive ? 'success' : 'danger'}" style="flex-direction:column;align-items:flex-start;">
                    <div style="display:flex;align-items:center;gap:12px;width:100%;">
                        <img src="${g.imageUrl}" style="width:50px;height:50px;object-fit:contain;">
                        <div style="flex:1;">
                            <strong>${escapeHtml(g.name)}</strong><br>
                            <span class="text-muted small">${g.category} — ${g.discountedPrice || g.price} كوينز</span>
                            ${g.lucky?.tier ? `<br><span class="status-badge status-pending"><i class="fas fa-dice"></i> هدية حظ (${{ normal: 'عادية', medium: 'متوسطة', premium: 'غالية' }[g.lucky.tier]})</span>` : ''}
                        </div>
                    </div>
                    <div style="display:flex;gap:6px;margin-top:12px;">
                        <button class="btn-action btn-edit" data-edit="${g._id}"><i class="fas fa-edit"></i></button>
                        <button class="btn-action btn-delete" data-delete="${g._id}" data-name="${escapeHtml(g.name)}"><i class="fas fa-trash"></i></button>
                    </div>
                </div>
            `).join('');

            c.querySelectorAll('[data-edit]').forEach(btn => btn.addEventListener('click', () => {
                const gift = data.gifts.find(g => g._id === btn.dataset.edit);
                this.showGiftFormModal(gift);
            }));
            c.querySelectorAll('[data-delete]').forEach(btn => btn.addEventListener('click', () =>
                this.confirmAction(`حذف هدية "${btn.dataset.name}" نهائياً؟`, async () => {
                    await this.api('DELETE', `/gifts/${btn.dataset.delete}`);
                    this.showToast('تم حذف الهدية', 'success'); this.loadGifts();
                })
            ));
        } catch (error) { this.showToast(error.message, 'error'); }
    }

    showGiftFormModal(gift = null) {
        const isEdit = !!gift;
        const modal = this.openModal(`
            <div class="modal-overlay active">
                <div class="modal-content" style="max-width:500px;">
                    <div class="modal-header"><h3>${isEdit ? 'تعديل هدية' : 'إضافة هدية جديدة'}</h3><button class="modal-close"><i class="fas fa-times"></i></button></div>
                    <div class="modal-body">
                        <div class="form-group"><label>الاسم *</label><input type="text" class="form-control" id="giftName" value="${escapeHtml(gift?.name || '')}"></div>
                        <div class="form-group"><label>الوصف</label><input type="text" class="form-control" id="giftDesc" value="${escapeHtml(gift?.description || '')}"></div>
                        <div class="form-group"><label>رابط الصورة *</label><input type="text" class="form-control" id="giftImage" value="${escapeHtml(gift?.imageUrl || '')}"></div>
                        <div class="form-group"><label>السعر (كوينز) *</label><input type="number" class="form-control" id="giftPrice" value="${gift?.price || 10}" min="10"></div>
                        <div class="form-group"><label>الفئة</label>
                            <select class="form-control" id="giftCategory">
                                ${['common', 'rare', 'epic', 'legendary'].map(c => `<option value="${c}" ${gift?.category === c ? 'selected' : ''}>${c}</option>`).join('')}
                            </select>
                        </div>
                        <div class="form-group"><label>نسبة الخصم %</label><input type="number" class="form-control" id="giftDiscount" value="${gift?.discount || 0}" min="0" max="100"></div>
                        <div class="form-group"><label>ترتيب العرض</label><input type="number" class="form-control" id="giftSortOrder" value="${gift?.sortOrder || 0}"></div>
                        <div class="form-group"><label><input type="checkbox" id="giftIsActive" ${gift?.isActive !== false ? 'checked' : ''}> نشطة (تظهر بالمتجر)</label></div>
                        <div class="form-group"><label><input type="checkbox" id="giftIsFanClubExclusive" ${gift?.isFanClubExclusive ? 'checked' : ''}> حصرية نادي المعجبين (تظهر فقط بتبويب "النادي" داخل غرفة المضيف)</label></div>
                        <div class="form-group"><label>هدية حظ (راجع صفحة هدايا الحظ للنسب)</label>
                            <select class="form-control" id="giftLuckyTier">
                                <option value="" ${!gift?.lucky?.tier ? 'selected' : ''}>لا</option>
                                <option value="normal" ${gift?.lucky?.tier === 'normal' ? 'selected' : ''}>عادية</option>
                                <option value="medium" ${gift?.lucky?.tier === 'medium' ? 'selected' : ''}>متوسطة</option>
                                <option value="premium" ${gift?.lucky?.tier === 'premium' ? 'selected' : ''}>غالية</option>
                            </select>
                        </div>
                        <div class="form-group"><label>تأثير المقعد (اختياري — تراكب على صورة المستلم ~10 ثوانٍ)</label>
                            <select class="form-control" id="giftSeatEffect">
                                <option value="" ${!gift?.seatEffect ? 'selected' : ''}>بلا تأثير</option>
                                <option value="👑" ${gift?.seatEffect === '👑' ? 'selected' : ''}>👑 تاج</option>
                            </select>
                        </div>
                        <div class="form-group">
                            <label>فيديو مؤثر الهدية (mp4، حتى 2MB، اختياري)</label>
                            ${gift?.videoUrl ? `<p class="text-muted small">فيديو حالي موجود — اختر ملفاً جديداً لاستبداله، أو اتركه فارغاً لإبقائه كما هو.</p>` : ''}
                            <input type="file" class="form-control" id="giftVideoFile" accept="video/mp4">
                            <label style="margin-top:6px;"><input type="checkbox" id="giftVideoAlpha" ${gift?.videoAlpha === 'stacked' ? 'checked' : ''}> فيديو بقناة شفافية (مكدّس)</label>
                            <label style="margin-top:6px;display:block;">حجم العرض % (80-200، افتراضي 150)</label>
                            <input type="number" class="form-control" id="giftVideoScale" value="${gift?.videoScale || 150}" min="80" max="200">
                        </div>
                    </div>
                    <div class="modal-footer">
                        <button class="btn btn-secondary" data-dismiss>إلغاء</button>
                        <button class="btn btn-primary" id="saveGiftBtn">${isEdit ? 'حفظ التعديلات' : 'إضافة الهدية'}</button>
                    </div>
                </div>
            </div>
        `);
        modal.querySelector('#saveGiftBtn').addEventListener('click', async () => {
            const name = modal.querySelector('#giftName').value.trim();
            const imageUrl = modal.querySelector('#giftImage').value.trim();
            const price = parseFloat(modal.querySelector('#giftPrice').value);
            if (!name || !imageUrl || !price) { this.showToast('يرجى تعبئة الحقول الإلزامية', 'error'); return; }
            const videoFile = modal.querySelector('#giftVideoFile').files[0];
            // 🛡️ feat/gift-fx-and-cosmetics-base: multipart فقط عند اختيار فيديو فعلياً (طلب صريح:
            // "تحديث الطريق، لا شحن أسرار Cloudinary لأي حاوية") — الرفع يمر دوماً عبر مسار الخادم
            // نفسه (apiUpload -> giftVideoUpload middleware -> assertRealType -> Cloudinary)، نفس
            // نمط استوديو الإطارات بالضبط. بلا فيديو مُختار: JSON عادي كما كان (أبسط وأسرع)
            try {
                if (videoFile) {
                    const formData = new FormData();
                    formData.append('giftVideo', videoFile);
                    formData.append('name', name);
                    formData.append('description', modal.querySelector('#giftDesc').value.trim());
                    formData.append('imageUrl', imageUrl);
                    formData.append('price', String(price));
                    formData.append('category', modal.querySelector('#giftCategory').value);
                    formData.append('discount', String(parseFloat(modal.querySelector('#giftDiscount').value) || 0));
                    formData.append('sortOrder', String(parseInt(modal.querySelector('#giftSortOrder').value) || 0));
                    formData.append('isActive', modal.querySelector('#giftIsActive').checked ? 'true' : 'false');
                    formData.append('isFanClubExclusive', modal.querySelector('#giftIsFanClubExclusive').checked ? 'true' : 'false');
                    formData.append('seatEffect', modal.querySelector('#giftSeatEffect').value || '');
                    formData.append('luckyTier', modal.querySelector('#giftLuckyTier').value || '');
                    formData.append('videoAlpha', modal.querySelector('#giftVideoAlpha').checked ? 'stacked' : 'luma');
                    formData.append('videoScale', String(parseInt(modal.querySelector('#giftVideoScale').value) || 150));
                    if (isEdit) await this.apiUpload('PUT', `/gifts/${gift._id}`, formData);
                    else await this.apiUpload('POST', '/gifts', formData);
                } else {
                    const payload = {
                        name, imageUrl, price,
                        description: modal.querySelector('#giftDesc').value.trim(),
                        category: modal.querySelector('#giftCategory').value,
                        discount: parseFloat(modal.querySelector('#giftDiscount').value) || 0,
                        sortOrder: parseInt(modal.querySelector('#giftSortOrder').value) || 0,
                        isActive: modal.querySelector('#giftIsActive').checked,
                        isFanClubExclusive: modal.querySelector('#giftIsFanClubExclusive').checked,
                        seatEffect: modal.querySelector('#giftSeatEffect').value || null,
                        luckyTier: modal.querySelector('#giftLuckyTier').value || '',
                        videoAlpha: modal.querySelector('#giftVideoAlpha').checked ? 'stacked' : 'luma',
                        videoScale: parseInt(modal.querySelector('#giftVideoScale').value) || 150
                    };
                    if (isEdit) await this.api('PUT', `/gifts/${gift._id}`, payload);
                    else await this.api('POST', '/gifts', payload);
                }
                this.showToast('تم الحفظ بنجاح', 'success');
                modal.remove();
                this.loadGifts();
            } catch (error) { this.showToast(error.message, 'error'); }
        });
    }

    // ================= هدايا الحظ =================
    // 🛡️ feat/lucky-integrity-jackpot: جداول ppm بنسخ غير قابلة للتعديل بدل SystemSettings.luckyGiftTiers
    // القديمة — كل حفظ ينشئ نسخة جديدة بسبب إلزامي (راجع LuckyOddsVersion/updateLuckyGiftTiers)
    LUCKY_TIER_LABELS = { normal: 'عادية', medium: 'متوسطة', premium: 'غالية' };

    async loadLuckyGifts() {
        const c = document.getElementById('luckyGiftsContainer');
        try {
            const data = await this.api('GET', '/lucky-gift/overview');
            const tiers = ['normal', 'medium', 'premium'];
            c.innerHTML = `
                ${tiers.map(t => this.renderLuckyGiftTierCard(
                    t, data.activeTables.find(a => a && a.tier === t), data.pools.find(p => p.tier === t),
                    data.monitoring.find(m => m.tier === t), data.today?.find(x => x.tier === t),
                    data.platformLedgers?.find(x => x.tier === t)
                )).join('')}
                <div class="card p-3" style="margin-bottom:16px;">
                    <h3><i class="fas fa-history"></i> سجلّ نسخ الاحتمالات</h3>
                    <button type="button" class="btn btn-secondary btn-sm" id="loadLuckyOddsHistoryBtn"><i class="fas fa-list"></i> عرض السجلّ الكامل</button>
                    <div id="luckyOddsHistoryBody" style="margin-top:10px;"></div>
                </div>
                <div class="card p-3">
                    <h3><i class="fas fa-trophy"></i> أحدث المكاسب الكبيرة (×10 فأعلى)</h3>
                    ${!data.recentBigWins.length ? '<p class="text-muted">لا توجد مكاسب كبيرة بعد</p>' : `
                    <div class="table-responsive"><table class="table"><thead><tr>
                        <th>المستخدم</th><th>الهدية</th><th>المضاعف</th><th>المبلغ</th><th>الفئة</th><th>الوقت</th>
                    </tr></thead><tbody>
                        ${data.recentBigWins.map(w => `
                            <tr>
                                <td>${escapeHtml(w.user)}</td>
                                <td>${escapeHtml(w.gift)}</td>
                                <td>×${w.multiplier}</td>
                                <td>${w.amount.toLocaleString('en-US')}</td>
                                <td>${this.LUCKY_TIER_LABELS[w.tier] || w.tier}</td>
                                <td>${new Date(w.createdAt).toLocaleString('ar-SA')}</td>
                            </tr>
                        `).join('')}
                    </tbody></table></div>`}
                </div>
            `;

            tiers.forEach((t) => this.wireLuckyTierCard(t));
            c.querySelectorAll('[data-topup-tier]').forEach((btn) =>
                btn.addEventListener('click', () => this.submitLuckyPoolTopup(btn.dataset.topupTier)));
            c.querySelectorAll('[data-save-lucky-tier]').forEach((btn) =>
                btn.addEventListener('click', () => this.saveLuckyGiftTier(btn.dataset.saveLuckyTier)));
            c.querySelectorAll('[data-resume-lucky-tier]').forEach((btn) =>
                btn.addEventListener('click', () => this.resumeLuckyGiftTier(btn.dataset.resumeLuckyTier)));
            document.getElementById('loadLuckyOddsHistoryBtn').addEventListener('click', () => this.loadLuckyOddsHistory());
        } catch (error) {
            c.innerHTML = `<div class="empty-state"><p class="text-danger">${escapeHtml(error.message)}</p></div>`;
        }
    }

    // 🛡️ fix/lucky-core (بند 6 — لوحة إدارة مبسّطة): ضوء حالة + رصيد الصندوق + إحصائية اليوم
    // (المُرسَل/المدفوع للاعبين/حصّة المضيف/إيراد المنصّة/RTP الفعلي) أعلى البطاقة دوماً ظاهرة؛
    // كل ما عدا ذلك (جداول ppm، النِّسَب، الحفظ كنسخة، التاريخ) أصبح تحت "متقدّم" قابل للطيّ
    STATUS_LIGHT_LABELS = { green: '🟢 سليم', yellow: '🟡 دون المُوصى به', red: '🔴 دون الحد الأدنى', gray: '⚪ لا هدايا في هذه الفئة' };

    renderLuckyGiftTierCard(tierKey, table, pool, monitoring, todayStats, platformLedger) {
        const odds = table?.odds || [];
        const dayStats = monitoring?.windows?.day;
        const monitoringAlertAny = monitoring && Object.values(monitoring.windows).some(w => w.alert);
        const light = pool?.hasGifts === false ? 'gray' : (pool?.statusLight || 'green');
        const rtpPct = todayStats && todayStats.actualRtp !== null ? (todayStats.actualRtp * 100).toFixed(1) + '%' : '—';
        return `
        <div class="card p-3" data-lucky-tier="${tierKey}" style="margin-bottom:16px;">
            <h3>فئة: ${this.LUCKY_TIER_LABELS[tierKey]} <span class="badge" style="font-weight:normal;">${this.STATUS_LIGHT_LABELS[light]}</span></h3>
            ${pool?.paused ? `<div class="alert alert-danger" style="margin:8px 0;">⏸️ موقوفة يدوياً: ${escapeHtml(pool.pausedReason || '')} — <button type="button" class="btn btn-sm btn-primary" data-resume-lucky-tier="${tierKey}">استئناف الفئة</button></div>` : ''}
            <div class="row" style="margin-bottom:8px;">
                <div class="form-group"><label>رصيد الصندوق</label><div style="font-size:18px;font-weight:bold;" data-pool-balance>${(pool?.poolBalance || 0).toLocaleString('en-US')} كوينز</div></div>
                <div class="form-group"><label>اليوم: المُرسَل</label><div>${(todayStats?.totalSent || 0).toLocaleString('en-US')}</div></div>
                <div class="form-group"><label>اليوم: المدفوع للاعبين</label><div>${(todayStats?.paidToPlayers || 0).toLocaleString('en-US')}</div></div>
                <div class="form-group"><label>اليوم: حصّة المضيف</label><div>${(todayStats?.hostShare || 0).toLocaleString('en-US')}</div></div>
                <div class="form-group"><label>اليوم: إيراد المنصّة</label><div>${(todayStats?.platformRevenue || 0).toLocaleString('en-US')}</div></div>
                <div class="form-group"><label>اليوم: RTP الفعلي</label><div>${rtpPct}</div></div>
            </div>
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px;">
                <span style="font-size:13px;color:${(platformLedger?.platformBalance || 0) < 0 ? '#f87171' : '#9ca3af'};">${(platformLedger?.platformBalance || 0) < 0 ? '⚠️ ' : ''}رصيد المنصة (يُستخدَم تلقائياً لتغطية أي عجز بالصندوق، وقد يصبح سالباً إذا تجاوز العجز الرصيد): <strong>${(platformLedger?.platformBalance || 0).toLocaleString('en-US')}</strong> كوينز</span>
                <input type="number" class="form-control" style="width:140px;" placeholder="المبلغ" data-topup-amount="${tierKey}" min="1">
                <button type="button" class="btn btn-primary btn-sm" data-topup-tier="${tierKey}"><i class="fas fa-plus"></i> إضافة رصيد للصندوق يدوياً</button>
            </div>
            <details>
                <summary style="cursor:pointer;color:#9ca3af;margin-bottom:10px;">متقدّم (جداول الاحتمالات، النِّسَب، المراقبة)</summary>
                <div class="alert alert-info" style="margin-bottom:16px;">مجموع الاحتمالات بكل فئة بوحدة ppm (جزء من مليون) يجب أن يساوي 1,000,000 تماماً. كل حفظ ينشئ نسخة جديدة غير قابلة للتعديل ويتطلب سبباً. RTP يُحسَب من الخادم ويظهر هنا وبصفحة قواعد المستخدم.</div>
                <h4 style="margin-top:10px;">${table ? `نسخة الجدول النشِطة v${table.version}` : ''} ${!table ? '<span class="text-danger">لا جدول نشِط</span>' : ''}</h4>
                ${monitoringAlertAny ? `<div class="alert alert-warning" style="margin:8px 0;">⚠️ انحراف إحصائي ملحوظ (|z|>3) بإحدى النوافذ — راجع المراقبة أدناه</div>` : ''}
                <div class="table-responsive"><table class="table">
                    <thead><tr><th>المضاعف ×</th><th>الاحتمال ppm (من مليون)</th><th></th></tr></thead>
                    <tbody>
                        ${odds.map((row) => `
                            <tr data-odds-row>
                                <td><input type="number" class="form-control" data-odds-multiplier value="${row.multiplier}" step="1" min="0"></td>
                                <td><input type="number" class="form-control" data-odds-ppm value="${row.ppm}" step="1" min="0"></td>
                                <td><button type="button" class="btn-action btn-delete" data-remove-odds-row><i class="fas fa-trash"></i></button></td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table></div>
                <button type="button" class="btn btn-secondary btn-sm" data-add-odds-row style="margin-bottom:10px;"><i class="fas fa-plus"></i> إضافة صف</button>
                <div class="row">
                    <div class="form-group"><label>حصة المضيف % (hostPct)</label><input type="number" class="form-control" data-host-pct value="${((table?.hostPct || 0) * 100).toFixed(3)}" step="any" min="0"></div>
                    <div class="form-group"><label>حصة الغرفة % (roomPct)</label><input type="number" class="form-control" data-room-pct value="${((table?.roomPct || 0) * 100).toFixed(3)}" step="any" min="0"></div>
                    <div class="form-group"><label>حصة الصندوق % (poolPct)</label><input type="number" class="form-control" data-pool-pct value="${((table?.poolPct || 0) * 100).toFixed(3)}" step="any" min="0"></div>
                </div>
                <div style="margin:6px 0 10px;font-size:12px;color:#9ca3af;">ملاحظة: حصة الغرفة (roomPct) تُدفَع فعلياً فقط لو كانت الهدية داخل غرفة مملوكة لطرف ثالث (لا المُرسِل ولا المستلِم). لو أُرسلت الهدية بلا غرفة، أو بغرفة يملكها المُرسِل أو المستلِم نفسه، فحصّة الغرفة الاسمية لا تُدفَع لأحد — تذهب كاملة لإيراد المنصّة بدل أن "تضيع" بلا أي قيد.</div>
                <div class="form-group"><label>سبب الحفظ (إلزامي، يُسجَّل بالنسخة)</label><input type="text" class="form-control" data-save-reason placeholder="مثال: تخفيض RTP لرمضان"></div>
                <div data-lucky-summary style="margin:10px 0;font-weight:bold;"></div>
                <div style="margin-bottom:10px;"><button type="button" class="btn btn-primary btn-sm" data-save-lucky-tier="${tierKey}"><i class="fas fa-save"></i> حفظ كنسخة جديدة</button></div>
                ${dayStats ? `<div style="margin:10px 0;font-size:13px;color:#9ca3af;">مراقبة RTP (24 ساعة): سحوبات ${dayStats.draws} · RTP الفعلي ${dayStats.actualRtp !== null ? (dayStats.actualRtp * 100).toFixed(2) + '%' : '—'} · z-score ${dayStats.zScore !== null ? dayStats.zScore.toFixed(2) : '—'} ${dayStats.alert ? '<span class="text-danger">⚠️ تنبيه</span>' : ''}</div>` : ''}
                ${pool?.minSafeReserve != null ? `
                <div style="margin-top:8px;font-size:13px;color:${pool.belowMinSafeReserve ? '#f87171' : '#9ca3af'};">
                    ${pool.belowMinSafeReserve ? '⚠️ ' : ''}الحد الأدنى للاحتياطي: ${pool.minSafeReserve.toLocaleString('en-US')} كوينز
                    · الاحتياطي المُوصى به (يغطي أي طلب مفرد): ${(pool.recommendedReserve || 0).toLocaleString('en-US')} كوينز
                </div>` : ''}
            </details>
        </div>`;
    }

    wireLuckyTierCard(tierKey) {
        const card = document.querySelector(`[data-lucky-tier="${tierKey}"]`);
        const recalc = () => this.recalcLuckyTierSummary(tierKey);
        card.addEventListener('input', recalc);
        card.querySelector('[data-add-odds-row]').addEventListener('click', () => {
            const tbody = card.querySelector('tbody');
            const tr = document.createElement('tr');
            tr.dataset.oddsRow = '';
            tr.innerHTML = `<td><input type="number" class="form-control" data-odds-multiplier value="0" step="1" min="0"></td><td><input type="number" class="form-control" data-odds-ppm value="0" step="1" min="0"></td><td><button type="button" class="btn-action btn-delete" data-remove-odds-row><i class="fas fa-trash"></i></button></td>`;
            tbody.appendChild(tr);
            tr.querySelector('[data-remove-odds-row]').addEventListener('click', () => { tr.remove(); recalc(); });
            recalc();
        });
        card.querySelectorAll('[data-remove-odds-row]').forEach((btn) =>
            btn.addEventListener('click', () => { btn.closest('tr').remove(); recalc(); }));
        recalc();
    }

    // ✅ نسخة عرض فقط من validateOddsTable (server/utils/luckyOddsValidation.js) — تحذير فوري
    // بالواجهة، الخادم يبقى المصدر الحقيقي للتحقق قبل أي حفظ فعلي
    recalcLuckyTierSummary(tierKey) {
        const card = document.querySelector(`[data-lucky-tier="${tierKey}"]`);
        let sumPpm = 0, rtp = 0;
        card.querySelectorAll('[data-odds-row]').forEach((row) => {
            const m = parseInt(row.querySelector('[data-odds-multiplier]').value) || 0;
            const ppm = parseInt(row.querySelector('[data-odds-ppm]').value) || 0;
            sumPpm += ppm;
            rtp += (m * ppm) / 1_000_000;
        });
        const hostPct = (parseFloat(card.querySelector('[data-host-pct]').value) || 0) / 100;
        const roomPct = (parseFloat(card.querySelector('[data-room-pct]').value) || 0) / 100;
        const poolPct = (parseFloat(card.querySelector('[data-pool-pct]').value) || 0) / 100;
        const sumOk = sumPpm === 1_000_000;
        const rtpOk = rtp < poolPct;
        const goldenOk = (hostPct + rtp * 0.70) <= 0.80;
        // 🛡️ PR #200 review (بند 3): الحد 97% بالخادم يستخدم poolPct الفعلي (حصة الصندوق المُعلَنة)
        // لا RTP (العائد الفعلي المحسوب من الاحتمالات) — كانا يتطابقان غالباً لكنهما مفهومان مختلفان
        // (poolPct ≥ RTP دوماً بالتصميم)، فاستخدام RTP هنا كان يعرض نتيجة أكثر تساهلاً من الخادم
        const floorOk = (hostPct + roomPct + poolPct) <= 0.97;
        card.querySelector('[data-lucky-summary]').innerHTML = `
            <span style="color:${sumOk ? '#22c55e' : '#ef4444'}">مجموع ppm: ${sumPpm.toLocaleString('en-US')} ${sumOk ? '✓' : '✗ يجب أن يساوي 1,000,000'}</span>
            &nbsp;|&nbsp; <span>RTP: ${(rtp * 100).toFixed(3)}%</span>
            &nbsp;|&nbsp; <span style="color:${rtpOk ? '#22c55e' : '#ef4444'}">${rtpOk ? '✓' : '✗ يجب أن يكون أقل من poolPct'}</span>
            &nbsp;|&nbsp; <span style="color:${goldenOk ? '#22c55e' : '#ef4444'}">hostPct+RTP×0.70 ≤ 80% ${goldenOk ? '✓' : '✗'}</span>
            &nbsp;|&nbsp; <span style="color:${floorOk ? '#22c55e' : '#ef4444'}">host+room+pool ≤ 97% ${floorOk ? '✓' : '✗'}</span>
        `;
    }

    collectLuckyTierPayload(tierKey) {
        const card = document.querySelector(`[data-lucky-tier="${tierKey}"]`);
        const odds = [...card.querySelectorAll('[data-odds-row]')].map((row) => ({
            multiplier: parseInt(row.querySelector('[data-odds-multiplier]').value) || 0,
            ppm: parseInt(row.querySelector('[data-odds-ppm]').value) || 0
        }));
        return {
            tier: tierKey,
            odds,
            hostPct: (parseFloat(card.querySelector('[data-host-pct]').value) || 0) / 100,
            roomPct: (parseFloat(card.querySelector('[data-room-pct]').value) || 0) / 100,
            poolPct: (parseFloat(card.querySelector('[data-pool-pct]').value) || 0) / 100,
            reason: card.querySelector('[data-save-reason]').value.trim()
        };
    }

    async saveLuckyGiftTier(tierKey) {
        const payload = this.collectLuckyTierPayload(tierKey);
        if (!payload.reason) { this.showToast('سبب الحفظ إلزامي', 'error'); return; }
        try {
            await this.api('POST', '/lucky-gift/tiers', payload);
            this.showToast('تم إنشاء نسخة جديدة لجدول الاحتمالات', 'success');
            this.loadLuckyGifts();
        } catch (error) { this.showToast(error.message, 'error'); }
    }

    async resumeLuckyGiftTier(tierKey) {
        try {
            await this.api('POST', `/lucky-gift/pool/${tierKey}/resume`);
            this.showToast('تم استئناف الفئة', 'success');
            this.loadLuckyGifts();
        } catch (error) { this.showToast(error.message, 'error'); }
    }

    async loadLuckyOddsHistory() {
        const body = document.getElementById('luckyOddsHistoryBody');
        body.innerHTML = '<p class="text-muted">جارٍ التحميل...</p>';
        try {
            const data = await this.api('GET', '/lucky-gift/odds-history');
            if (!data.versions.length) { body.innerHTML = '<p class="text-muted">لا يوجد سجلّ بعد</p>'; return; }
            body.innerHTML = `<div class="table-responsive"><table class="table"><thead><tr>
                <th>الفئة</th><th>النوع</th><th>نسخة</th><th>RTP</th><th>بواسطة</th><th>السبب</th><th>الوقت</th><th>sha256</th>
            </tr></thead><tbody>
                ${data.versions.map(v => `
                    <tr>
                        <td>${this.LUCKY_TIER_LABELS[v.tier] || v.tier}</td>
                        <td>${v.kind === 'luckyHour' ? 'الساعة المحظوظة' : 'أساسي'}</td>
                        <td>v${v.version} ${v.active ? '<span class="badge badge-success">نشِطة</span>' : ''}</td>
                        <td>${(v.rtpPpm / 10000).toFixed(2)}%</td>
                        <td>${v.createdBy ? escapeHtml(v.createdBy.username || v.createdBy.customId || '-') : 'نظام (ترحيل)'}</td>
                        <td>${escapeHtml(v.reason || '')}</td>
                        <td>${new Date(v.createdAt).toLocaleString('ar-SA')}</td>
                        <td style="font-family:monospace;font-size:11px;">${v.sha256.slice(0, 12)}…</td>
                    </tr>
                `).join('')}
            </tbody></table></div>`;
        } catch (error) {
            body.innerHTML = `<p class="text-danger">${escapeHtml(error.message)}</p>`;
        }
    }

    async submitLuckyPoolTopup(tierKey) {
        const card = document.querySelector(`[data-lucky-tier="${tierKey}"]`);
        const input = card.querySelector(`[data-topup-amount="${tierKey}"]`);
        const amount = parseInt(input.value);
        if (!Number.isFinite(amount) || amount <= 0) { this.showToast('أدخل قيمة صالحة أكبر من صفر', 'error'); return; }
        try {
            await this.api('POST', `/lucky-gift/pool/${tierKey}/seed`, { amount });
            this.showToast('تم إضافة الرصيد للصندوق', 'success');
            this.loadLuckyGifts();
        } catch (error) { this.showToast(error.message, 'error'); }
    }

    // ================= الفقاعات وإعلانات الدخول (CosmeticItem) =================
    // 🛡️ feat/gift-fx-and-cosmetics-base: نفس نمط إدارة الهدايا أعلاه بالضبط. source تحدد
    // المدد الظاهرة بالنموذج: shop فقط تملك حقلي سعر 7/30 يوماً (تُشترى فعلياً)؛ welcome/
    // fanclub/couple لا تُشترى أبداً (يُمنحن تلقائياً أو يُحسَبن حياً من مستوى النادي)
    async loadCosmetics() {
        try {
            const data = await this.api('GET', '/cosmetics');
            const c = document.getElementById('cosmeticsGridContainer');
            if (!data.items || !data.items.length) { c.innerHTML = '<div class="empty-state"><i class="fas fa-comment-dots fa-2x"></i><p>لا توجد عناصر بعد</p></div>'; return; }

            const sourceLabel = { shop: 'المتجر', welcome: 'ترحيب', fanclub: 'نادي المعجبين', couple: 'الثنائي' };
            const typeLabel = { bubble: 'فقاعة دردشة', entrance: 'إعلان دخول' };
            const styleLabel = { basic: 'عادي', bronze: 'برونزي', silver: 'فضي', gold: 'ذهبي', club: 'نادي', cp: 'كابل', royal: 'ملكي' };
            c.innerHTML = data.items.map(it => `
                <div class="stat-card ${it.isActive ? 'success' : 'danger'}" style="flex-direction:column;align-items:flex-start;">
                    <div style="width:100%;">
                        <span class="${escapeHtml(it.cssClass)}" data-cosmetic-preview-id="${it._id}" style="display:inline-block;padding:4px 10px;border-radius:12px;font-size:12px;font-weight:900;">${escapeHtml(it.name)}</span>
                        <div class="text-muted small" style="margin-top:6px;">${typeLabel[it.type] || it.type} — ${sourceLabel[it.source] || it.source}${it.fanClubTierLevel ? ` (مستوى ${it.fanClubTierLevel}+)` : ''}${it.style ? ` · نمط: ${styleLabel[it.style] || it.style}` : ''}</div>
                        ${it.durations && it.durations.length ? `<div class="text-muted small">${it.durations.map(d => `${d.days} يوم: ${d.price} كوينز`).join(' · ')}</div>` : ''}
                    </div>
                    <div style="display:flex;gap:6px;margin-top:12px;">
                        <button class="btn-action btn-edit" data-edit="${it._id}"><i class="fas fa-edit"></i></button>
                        <button class="btn-action btn-delete" data-delete="${it._id}" data-name="${escapeHtml(it.name)}"><i class="fas fa-trash"></i></button>
                    </div>
                </div>
            `).join('');

            // 🛡️ fix/shop-bubble-frame-preview: نفس applyBubbleFrameStyle التي يستخدمها app.js
            // (bubble-frame-render.js) — لا نسخة ثانية؛ عنصر بلا frame.url فعلي (الغالبية) يبقى
            // بصنفه CSS فقط كما كان
            data.items.forEach((it) => {
                if (!it.frame?.url) return;
                const previewEl = c.querySelector(`[data-cosmetic-preview-id="${it._id}"]`);
                if (previewEl) applyBubbleFrameStyle(previewEl, it);
            });

            c.querySelectorAll('[data-edit]').forEach(btn => btn.addEventListener('click', () => {
                const item = data.items.find(it => it._id === btn.dataset.edit);
                this.showCosmeticFormModal(item);
            }));
            c.querySelectorAll('[data-delete]').forEach(btn => btn.addEventListener('click', () =>
                this.confirmAction(`حذف عنصر "${btn.dataset.name}" نهائياً؟`, async () => {
                    await this.api('DELETE', `/cosmetics/${btn.dataset.delete}`);
                    this.showToast('تم الحذف', 'success'); this.loadCosmetics();
                })
            ));
        } catch (error) { this.showToast(error.message, 'error'); }
    }

    // =====================================================
    // ✅ fix/checkin-admin-simple: شاشة واحدة — معاينة حيّة + الأسبوع العادي (7 بطاقات) +
    // المناسبات (حملات/أيام خاصة مُدمَجة بمفهوم واحد) + متقدم. نفس قواعد الخادم (السقوف،
    // الأولوية، الاستلام الذري) بلا أي تعديل — هذا إعادة تصميم لواجهة الأدمن فقط
    // (راجع server/controllers/adminController.js saveCheckinConfig، غير مُعدَّلة هنا)
    // =====================================================

    CHECKIN_THEME_PRESETS = {
        normal: { label: 'عادي', primary: '#3b1d68', secondary: '#1c1233' },
        ramadan: { label: 'رمضان', primary: '#0f3d2e', secondary: '#fbbf24' },
        eid: { label: 'عيد', primary: '#7c2d12', secondary: '#fde68a' }
    };

    checkinThemeKeyFromColors(colors) {
        const hit = Object.entries(this.CHECKIN_THEME_PRESETS)
            .find(([, p]) => p.primary === colors?.primary && p.secondary === colors?.secondary);
        return hit ? hit[0] : 'normal';
    }

    // ✅ يُدمِج campaigns (مدى تاريخين) + specialDays (يوم واحد) بمفهوم "مناسبة" واحد بالواجهة
    // فقط — الخادم يبقى بنفس مخطَّطيه المنفصلين (راجع DailyCheckinConfig.js)
    buildCheckinOccasions(config) {
        const fromCampaign = (c) => ({ kind: 'range', _id: c._id, name: c.name, from: c.from, to: c.to, themeKey: this.checkinThemeKeyFromColors(c.themeColors), rewards: c.rewards });
        const fromSpecial = (d) => ({ kind: 'single', _id: d._id, name: d.label, from: d.date, to: d.date, reward: d.reward });
        return [...(config.campaigns || []).map(fromCampaign), ...(config.specialDays || []).map(fromSpecial)]
            .sort((a, b) => new Date(a.from) - new Date(b.from));
    }

    // ✅ طلب صريح: "لا IDs" — رفوف/إطارات اختيارية بصور مصغّرة + أسماء فقط، لا معرّف Mongo خام
    async ensureCheckinPickerData() {
        if (this._checkinPickerData) return this._checkinPickerData;
        const [cosRes, frameRes] = await Promise.all([this.api('GET', '/cosmetics'), this.api('GET', '/frames')]);
        this._checkinPickerData = {
            bubble: (cosRes.items || []).filter((i) => i.type === 'bubble'),
            entrance: (cosRes.items || []).filter((i) => i.type === 'entrance'),
            frame: frameRes.frames || []
        };
        return this._checkinPickerData;
    }

    renderCosmeticPickerChips(container, cosmeticType, onPick) {
        const selectedId = container.dataset.selectedId || '';
        const iconClass = cosmeticType === 'frame' ? 'fa-crown' : 'fa-comment-dots';
        this.ensureCheckinPickerData().then((data) => {
            const items = data[cosmeticType] || [];
            container.innerHTML = items.length ? items.map((it) => {
                const thumb = it.imageUrl || it.previewImage || it.staticUrl || it.assetUrl || '';
                return `
                    <button type="button" class="btn-action" data-pick-id="${it._id}"
                        style="display:flex;flex-direction:column;align-items:center;gap:4px;width:64px;height:auto;padding:6px;border-radius:8px;border:2px solid ${it._id === selectedId ? '#fbbf24' : '#2a2f45'};background:#11131d;">
                        ${thumb
                            ? `<img src="${escapeHtml(thumb)}" data-pick-thumb loading="lazy" decoding="async" style="width:36px;height:36px;object-fit:contain;border-radius:6px;">`
                            : `<i class="fas ${iconClass}" style="font-size:20px;color:#7c6ba3;"></i>`}
                        <span style="font-size:10px;color:#cbd5e1;max-width:60px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(it.name)}</span>
                    </button>
                `;
            }).join('') : '<p class="text-muted small">لا توجد عناصر — أضف من صفحة الفقاعات/الإطارات أولاً</p>';
            container.querySelectorAll('img[data-pick-thumb]').forEach((img) => img.addEventListener('error', () => {
                img.replaceWith(Object.assign(document.createElement('i'), { className: `fas ${iconClass}` , style: 'font-size:20px;color:#7c6ba3;' }));
            }, { once: true }));
            container.querySelectorAll('[data-pick-id]').forEach((chip) => chip.addEventListener('click', () => {
                container.dataset.selectedId = chip.dataset.pickId;
                container.querySelectorAll('[data-pick-id]').forEach((c) => { c.style.border = '2px solid #2a2f45'; });
                chip.style.border = '2px solid #fbbf24';
                onPick();
            }));
        });
    }

    rewardEditorHTML(reward, idPrefix) {
        const r = reward || { type: 'xp' };
        const selVal = r.type === 'cosmetic' ? (r.cosmeticType || 'bubble') : (r.type || 'xp');
        const isCosmetic = selVal !== 'xp' && selVal !== 'coins';
        const opts = [['xp', 'XP'], ['coins', 'كوينز'], ['bubble', 'فقاعة'], ['frame', 'إطار'], ['entrance', 'دخولية']];
        return `
            <div class="form" data-reward-editor="${idPrefix}" style="border:1px solid #2a2f45;border-radius:8px;padding:8px;">
                <label>النوع
                    <select class="form-control" data-rw="type">
                        ${opts.map(([v, l]) => `<option value="${v}" ${selVal === v ? 'selected' : ''}>${l}</option>`).join('')}
                    </select>
                </label>
                <label data-rw-field="xp" style="display:${selVal === 'xp' ? 'block' : 'none'};">XP<input type="text" inputmode="numeric" class="form-control" data-rw="xp" value="${r.xpAmount ?? ''}"></label>
                <label data-rw-field="coins" style="display:${selVal === 'coins' ? 'block' : 'none'};">كوينز<input type="text" inputmode="numeric" class="form-control" data-rw="coins" value="${r.coinsAmount ?? ''}"></label>
                <p data-rw="coinsError" class="text-danger small" style="display:none;margin:2px 0 0;">تجاوز الحد الأقصى — 200 كوينز للهدية الواحدة</p>
                <div data-rw-field="cosmetic" style="display:${isCosmetic ? 'block' : 'none'};margin-top:4px;">
                    <label style="display:block;margin-bottom:4px;">العنصر</label>
                    <div data-rw="cosmeticPicker" data-selected-id="${r.cosmeticItem || ''}" style="display:flex;flex-wrap:wrap;gap:6px;max-height:130px;overflow:auto;"></div>
                    <label style="margin-top:6px;display:block;">عدد الأيام<input type="text" inputmode="numeric" class="form-control" data-rw="cosDays" value="${r.cosmeticDays ?? 1}" style="max-width:100px;"></label>
                </div>
            </div>
        `;
    }

    wireRewardEditor(idPrefix, onChange) {
        const root = document.querySelector(`[data-reward-editor="${idPrefix}"]`);
        if (!root) return;
        const typeSel = root.querySelector('[data-rw="type"]');
        const coinsInput = root.querySelector('[data-rw="coins"]');
        const coinsError = root.querySelector('[data-rw="coinsError"]');
        const checkCoinsCap = () => { coinsError.style.display = (parseInt(coinsInput.value) || 0) > 200 ? 'block' : 'none'; };
        const refreshVisibility = () => {
            const v = typeSel.value;
            root.querySelector('[data-rw-field="xp"]').style.display = v === 'xp' ? 'block' : 'none';
            root.querySelector('[data-rw-field="coins"]').style.display = v === 'coins' ? 'block' : 'none';
            const isCos = v !== 'xp' && v !== 'coins';
            root.querySelector('[data-rw-field="cosmetic"]').style.display = isCos ? 'block' : 'none';
            if (isCos) this.renderCosmeticPickerChips(root.querySelector('[data-rw="cosmeticPicker"]'), v, onChange);
        };
        typeSel.addEventListener('change', () => { refreshVisibility(); onChange(); });
        root.querySelectorAll('input').forEach((inp) => inp.addEventListener('input', () => { checkCoinsCap(); onChange(); }));
        refreshVisibility();
        checkCoinsCap();
    }

    readRewardEditor(idPrefix) {
        const root = document.querySelector(`[data-reward-editor="${idPrefix}"]`);
        const type = root.querySelector('[data-rw="type"]').value;
        if (type === 'xp') return { type: 'xp', xpAmount: parseInt(root.querySelector('[data-rw="xp"]').value) || 0 };
        if (type === 'coins') return { type: 'coins', coinsAmount: parseInt(root.querySelector('[data-rw="coins"]').value) || 0 };
        const picker = root.querySelector('[data-rw="cosmeticPicker"]');
        const selectedId = picker.dataset.selectedId || null;
        // ✅ feat/checkin-popup-design: صورة التجميلي الحقيقية بمعاينة الأدمن أيضاً — نفس قائمة
        // الكتالوج المحمَّلة أصلاً لشرائح الاختيار (ensureCheckinPickerData)، لا نداء شبكة إضافي
        const catalog = (this._checkinPickerData && this._checkinPickerData[type]) || [];
        const picked = catalog.find((it) => it._id === selectedId);
        const cosmeticThumbUrl = picked ? (picked.imageUrl || picked.previewImage || picked.staticUrl || picked.assetUrl || null) : null;
        return { type: 'cosmetic', cosmeticType: type, cosmeticItem: selectedId, cosmeticDays: parseInt(root.querySelector('[data-rw="cosDays"]').value) || 1, cosmeticThumbUrl };
    }

    // ✅ طلب صريح — بند 1: المعاينة تعكس آخر قسم عدَّله الأدمن (الأسبوع أو مناسبة مفتوحة) بنفس
    // العنصر المشترك الذي يستخدمه العميل الحقيقي (DailyCheckinPopupRender)
    updateCheckinPreview(rewards, theme) {
        const mount = document.getElementById('checkinLivePreviewMount');
        if (!mount || !window.DailyCheckinPopupRender) return;
        const previewData = {
            alreadyClaimedToday: false,
            currentDay: 3,
            cycle: rewards.map((reward, i) => ({ day: i + 1, reward, source: theme ? 'campaign' : 'default', claimed: i < 2, isToday: i === 2 })),
            theme: theme ? { title: theme.label, name: theme.label, themeColors: { primary: theme.primary, secondary: theme.secondary } } : null,
            popupReappearMinutes: this._checkinConfig?.popupReappearMinutes || 60
        };
        mount.innerHTML = '';
        mount.appendChild(window.DailyCheckinPopupRender.buildCard(previewData, { closable: false, claimable: false }));
    }

    updateWeekCapNoteAndPreview() {
        const rewards = [0, 1, 2, 3, 4, 5, 6].map((i) => this.readRewardEditor(`wk-${i}`));
        const total = rewards.reduce((s, r) => s + (r.type === 'coins' ? (r.coinsAmount || 0) : 0), 0);
        const note = document.querySelector('[data-week-cap-note]');
        if (note) {
            note.textContent = `إجمالي كوينز الأسبوع: ${total} / 1000`;
            note.style.color = total > 1000 ? '#f87171' : '#9ca3af';
        }
        this.updateCheckinPreview(rewards, null);
        return rewards;
    }

    async loadCheckinConfig() {
        const container = document.getElementById('checkinConfigContainer');
        container.innerHTML = '<p class="text-muted">جارِ التحميل...</p>';
        try {
            const { config } = await this.api('GET', '/checkin-config');
            this._checkinConfig = config;
            if (this._checkinOccasionEditing === undefined) this._checkinOccasionEditing = null;
            container.innerHTML = `
                <div class="panel" style="margin-bottom:16px;display:flex;justify-content:center;">
                    <div id="checkinLivePreviewMount"></div>
                </div>
                <div class="panel" style="margin-bottom:16px;">
                    <h2>الأسبوع العادي</h2>
                    <div id="checkinWeekGrid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:8px;">
                        ${config.defaultCycle.map((r, i) => this.rewardEditorHTML(r, `wk-${i}`)).join('')}
                    </div>
                    <p data-week-cap-note class="text-muted small" style="margin-top:8px;"></p>
                    <button class="btn btn-primary" id="saveWeekBtn" style="margin-top:4px;">حفظ الأسبوع العادي</button>
                </div>
                <div class="panel" style="margin-bottom:16px;">
                    <div class="page-header" style="margin-bottom:10px;"><h2 style="margin:0;">المناسبات</h2><button class="btn btn-primary" id="addOccasionBtn"><i class="fas fa-plus"></i> مناسبة</button></div>
                    <div id="checkinOccasionsList"></div>
                </div>
                <div class="panel">
                    <button type="button" class="btn btn-secondary" id="toggleCheckinAdvancedBtn">متقدم ▾</button>
                    <div id="checkinAdvancedBox" style="display:none;margin-top:10px;">
                        <label>مدة الصمت بعد الإغلاق بـ× قبل إعادة الظهور (دقائق)<input type="text" inputmode="numeric" class="form-control" id="popupReappearMinutes" value="${config.popupReappearMinutes}" style="max-width:160px;"></label>
                        <button class="btn btn-primary" id="savePopupSettingBtn" style="margin-top:8px;">حفظ</button>
                    </div>
                </div>
            `;

            config.defaultCycle.forEach((_, i) => this.wireRewardEditor(`wk-${i}`, () => this.updateWeekCapNoteAndPreview()));
            this.updateWeekCapNoteAndPreview();

            document.getElementById('saveWeekBtn').addEventListener('click', async () => {
                const defaultCycle = this.updateWeekCapNoteAndPreview();
                try {
                    await this.api('PUT', '/checkin-config', { defaultCycle });
                    this.showToast('تم حفظ الجدول الافتراضي', 'success');
                    this.loadCheckinConfig();
                } catch (error) { this.showToast(error.message, 'error'); }
            });

            document.getElementById('toggleCheckinAdvancedBtn').addEventListener('click', () => {
                const box = document.getElementById('checkinAdvancedBox');
                box.style.display = box.style.display === 'none' ? 'block' : 'none';
            });
            document.getElementById('savePopupSettingBtn').addEventListener('click', async () => {
                const popupReappearMinutes = parseInt(document.getElementById('popupReappearMinutes').value) || 60;
                try {
                    await this.api('PUT', '/checkin-config', { popupReappearMinutes });
                    this.showToast('تم الحفظ', 'success');
                } catch (error) { this.showToast(error.message, 'error'); }
            });

            document.getElementById('addOccasionBtn').addEventListener('click', () => {
                this._checkinOccasionEditing = 'new';
                this.renderCheckinOccasionsList();
            });
            this.renderCheckinOccasionsList();
        } catch (error) {
            container.innerHTML = `<p class="text-muted">تعذّر التحميل: ${escapeHtml(error.message)}</p>`;
        }
    }

    occasionSummaryHTML(o) {
        const fmt = (d) => new Date(d).toLocaleDateString('ar');
        const rangeLabel = o.kind === 'single' ? fmt(o.from) : `${fmt(o.from)} — ${fmt(o.to)}`;
        const kindBadge = o.kind === 'single' ? 'يوم واحد' : (this.CHECKIN_THEME_PRESETS[o.themeKey]?.label || 'عادي');
        return `
            <div class="form" style="display:flex;align-items:center;justify-content:space-between;gap:8px;border:1px solid #2a2f45;border-radius:8px;padding:10px;margin-bottom:6px;">
                <div>
                    <strong>${escapeHtml(o.name || '')}</strong>
                    <div class="text-muted small">${rangeLabel} · ${escapeHtml(kindBadge)}</div>
                </div>
                <div style="display:flex;gap:6px;">
                    <button class="btn-action btn-edit" data-edit-occasion="${o._id}"><i class="fas fa-edit"></i></button>
                    <button class="btn-action btn-delete" data-delete-occasion="${o._id}" data-kind="${o.kind}" data-name="${escapeHtml(o.name || '')}"><i class="fas fa-trash"></i></button>
                </div>
            </div>
        `;
    }

    // ✅ طلب صريح — بند 3: from===to فتصير "يوم خاص" بهدية واحدة؛ from<to فحملة 7 بطاقات
    // (مُعبَّأة مسبقاً من الأسبوع العادي عند الإنشاء) + ثيم من 3 قوالب جاهزة فقط
    occasionFormHTML(existing) {
        const isEdit = !!existing;
        const defaultRewards = this._checkinConfig?.defaultCycle || Array(7).fill({ type: 'xp' });
        const fromVal = existing ? new Date(existing.from).toISOString().slice(0, 10) : '';
        const toVal = existing ? new Date(existing.to).toISOString().slice(0, 10) : '';
        const isRange = existing ? existing.kind === 'range' : false;
        const rewards = existing?.kind === 'range' ? existing.rewards : defaultRewards;
        const singleReward = existing?.kind === 'single' ? existing.reward : { type: 'xp' };
        return `
            <div class="form" data-occasion-form style="border:1px solid #2a2f45;border-radius:8px;padding:10px;margin-bottom:10px;background:#0f1120;">
                <label>اسم المناسبة<input type="text" class="form-control" data-of="name" value="${escapeHtml(existing?.name || '')}" placeholder="مثال: عيد الفطر"></label>
                <label>من<input type="date" class="form-control" data-of="from" value="${fromVal}"></label>
                <label>إلى<input type="date" class="form-control" data-of="to" value="${toVal}"></label>
                <div data-of="themeWrap" style="display:${isRange ? 'block' : 'none'};">
                    <label>الثيم
                        <select class="form-control" data-of="theme">
                            ${Object.entries(this.CHECKIN_THEME_PRESETS).map(([k, p]) => `<option value="${k}" ${(existing?.themeKey || 'normal') === k ? 'selected' : ''}>${p.label}</option>`).join('')}
                        </select>
                    </label>
                </div>
                <div data-of="singleWrap" style="display:${!isRange ? 'block' : 'none'};">
                    <h4 style="margin:10px 0 6px;font-size:13px;color:#9ca3af;">الهدية</h4>
                    ${this.rewardEditorHTML(singleReward, 'of-single')}
                </div>
                <div data-of="rangeWrap" style="display:${isRange ? 'block' : 'none'};">
                    <h4 style="margin:10px 0 6px;font-size:13px;color:#9ca3af;">هدايا الأيام السبعة</h4>
                    <div data-of="rangeRewards" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:8px;">
                        ${rewards.map((r, i) => this.rewardEditorHTML(r, `of-range-${i}`)).join('')}
                    </div>
                    <p data-occasion-cap-note class="text-muted small" style="margin-top:6px;"></p>
                </div>
                <div style="display:flex;gap:8px;margin-top:10px;">
                    <button type="button" class="btn btn-primary" data-of-save>${isEdit ? 'حفظ' : 'إضافة'}</button>
                    <button type="button" class="btn btn-secondary" data-of-cancel>إلغاء</button>
                </div>
            </div>
        `;
    }

    wireOccasionForm(root, existing) {
        const isRangeNow = () => {
            const from = root.querySelector('[data-of="from"]').value;
            const to = root.querySelector('[data-of="to"]').value;
            return !!(from && to && from !== to);
        };
        const rangeRewardIds = () => [0, 1, 2, 3, 4, 5, 6].map((i) => `of-range-${i}`);
        const updateRangeCapNote = () => {
            const rewards = rangeRewardIds().map((id) => this.readRewardEditor(id));
            const total = rewards.reduce((s, r) => s + (r.type === 'coins' ? (r.coinsAmount || 0) : 0), 0);
            const note = root.querySelector('[data-occasion-cap-note]');
            if (note) {
                note.textContent = `إجمالي كوينز المناسبة: ${total} / 1000`;
                note.style.color = total > 1000 ? '#f87171' : '#9ca3af';
            }
            const theme = this.CHECKIN_THEME_PRESETS[root.querySelector('[data-of="theme"]').value];
            this.updateCheckinPreview(rewards, theme);
        };
        const updateSinglePreview = () => {
            const reward = this.readRewardEditor('of-single');
            this.updateCheckinPreview(Array(7).fill(reward), null);
        };
        const refreshKindUI = () => {
            const range = isRangeNow();
            root.querySelector('[data-of="themeWrap"]').style.display = range ? 'block' : 'none';
            root.querySelector('[data-of="singleWrap"]').style.display = range ? 'none' : 'block';
            root.querySelector('[data-of="rangeWrap"]').style.display = range ? 'block' : 'none';
            if (range) updateRangeCapNote(); else updateSinglePreview();
        };

        root.querySelector('[data-of="from"]').addEventListener('input', refreshKindUI);
        root.querySelector('[data-of="to"]').addEventListener('input', refreshKindUI);
        root.querySelector('[data-of="theme"]').addEventListener('change', updateRangeCapNote);
        this.wireRewardEditor('of-single', updateSinglePreview);
        rangeRewardIds().forEach((id) => this.wireRewardEditor(id, updateRangeCapNote));
        refreshKindUI();

        root.querySelector('[data-of-cancel]').addEventListener('click', () => {
            this._checkinOccasionEditing = null;
            this.renderCheckinOccasionsList();
        });
        root.querySelector('[data-of-save]').addEventListener('click', async () => {
            const name = root.querySelector('[data-of="name"]').value.trim();
            const from = root.querySelector('[data-of="from"]').value;
            const to = root.querySelector('[data-of="to"]').value;
            if (!name || !from || !to) { this.showToast('يلزم اسم وتاريخان', 'error'); return; }
            const range = isRangeNow();
            const cfg = this._checkinConfig;
            let campaigns = cfg.campaigns;
            let specialDays = cfg.specialDays;
            if (existing?.kind === 'range') campaigns = campaigns.filter((c) => c._id !== existing._id);
            if (existing?.kind === 'single') specialDays = specialDays.filter((d) => d._id !== existing._id);
            if (range) {
                const theme = this.CHECKIN_THEME_PRESETS[root.querySelector('[data-of="theme"]').value];
                const rewards = rangeRewardIds().map((id) => this.readRewardEditor(id));
                const payloadItem = { _id: existing?.kind === 'range' ? existing._id : undefined, name, title: name, from, to, themeColors: { primary: theme.primary, secondary: theme.secondary }, rewards };
                campaigns = [...campaigns, payloadItem];
            } else {
                const reward = this.readRewardEditor('of-single');
                const payloadItem = { _id: existing?.kind === 'single' ? existing._id : undefined, date: from, label: name, reward };
                specialDays = [...specialDays, payloadItem];
            }
            try {
                await this.api('PUT', '/checkin-config', { campaigns, specialDays });
                this.showToast('تم الحفظ', 'success');
                this._checkinOccasionEditing = null;
                this.loadCheckinConfig();
            } catch (error) { this.showToast(error.message, 'error'); }
        });
    }

    renderCheckinOccasionsList() {
        const container = document.getElementById('checkinOccasionsList');
        if (!container) return;
        const occasions = this.buildCheckinOccasions(this._checkinConfig);
        const editingNew = this._checkinOccasionEditing === 'new';
        const editingExisting = occasions.find((o) => o._id === this._checkinOccasionEditing);
        container.innerHTML = `
            ${editingNew ? this.occasionFormHTML(null) : ''}
            ${occasions.map((o) => (editingExisting && editingExisting._id === o._id) ? this.occasionFormHTML(o) : this.occasionSummaryHTML(o)).join('') || (editingNew ? '' : '<p class="text-muted">لا توجد مناسبات بعد</p>')}
        `;
        const formRoot = container.querySelector('[data-occasion-form]');
        if (formRoot) this.wireOccasionForm(formRoot, editingExisting || null);
        container.querySelectorAll('[data-edit-occasion]').forEach((btn) => btn.addEventListener('click', () => {
            this._checkinOccasionEditing = btn.dataset.editOccasion;
            this.renderCheckinOccasionsList();
        }));
        container.querySelectorAll('[data-delete-occasion]').forEach((btn) => btn.addEventListener('click', () => {
            this.confirmAction(`حذف مناسبة "${btn.dataset.name}" نهائياً؟`, async () => {
                const cfg = this._checkinConfig;
                const payload = btn.dataset.kind === 'range'
                    ? { campaigns: cfg.campaigns.filter((c) => c._id !== btn.dataset.deleteOccasion) }
                    : { specialDays: cfg.specialDays.filter((d) => d._id !== btn.dataset.deleteOccasion) };
                await this.api('PUT', '/checkin-config', payload);
                this.showToast('تم الحذف', 'success');
                this.loadCheckinConfig();
            });
        }));
    }

    showCosmeticFormModal(item = null) {
        const isEdit = !!item;
        const d7 = item?.durations?.find(d => d.days === 7)?.price ?? '';
        const d30 = item?.durations?.find(d => d.days === 30)?.price ?? '';
        // 🛡️ feat/bubble-frames: نفس القيم المطلوبة صراحة لأول أصل فقاعة مؤطَّرة — تُستخدَم
        // كافتراضي معقول لعنصر جديد كلياً، أو كقيم العنصر المحفوظة فعلاً عند التعديل
        const fr = item?.frame || {};
        const fs = fr.slice || {};
        const orn = item?.ornament || {};
        const fpad = fr.pad || {};
        const fOutset = fr.outset || {};
        const frameDefaults = {
            sliceTop: fs.top ?? 50, sliceRight: fs.right ?? 50, sliceBottom: fs.bottom ?? 50, sliceLeft: fs.left ?? 50,
            borderWidth: fr.borderWidth ?? 18, padY: fr.padY ?? 9, padX: fr.padX ?? 16, textColor: fr.textColor || '#fde68a',
            // ✅ feat/bubble-frames-v2: فارغة افتراضياً (لا رقماً) — غيابها التام هو مفتاح إبقاء
            // المسار الكلاسيكي (borderWidth/padY/padX أعلاه) للفقاعات التي لم تحتَج تصميماً غير
            // متماثل (تنين/قطة/جليد...)؛ تُملأ فقط من عنصر مُعدَّل سبق أن ضُبطت له هذي القيم
            scale: fr.scale ?? '', padTop: fpad.top ?? '', padRight: fpad.right ?? '', padBottom: fpad.bottom ?? '', padLeft: fpad.left ?? '',
            minWidth: fr.minWidth ?? '',
            // ✅ feat/chat-bubble-layout: نفس منطق pad أعلاه (فارغ = غياب تام، لا صفر)
            outsetTop: fOutset.top ?? '', outsetRight: fOutset.right ?? '', outsetBottom: fOutset.bottom ?? '', outsetLeft: fOutset.left ?? ''
        };
        const ornamentDefaults = {
            anchor: orn.anchor || 'top-start', width: orn.width ?? 38, height: orn.height ?? 26,
            offsetX: orn.offsetX ?? -2, offsetY: orn.offsetY ?? -17
        };
        const reserveTopDefault = item?.reserveTop ?? 12;
        const frAvatar = fr.avatar || {};
        const ringDefaults = {
            heightPx: fr.heightPx ?? '', centerRightPx: frAvatar.centerRightPx ?? '', centerTopPx: frAvatar.centerTopPx ?? '',
            sizePx: frAvatar.sizePx ?? '', textPadRight: fr.textPadRight ?? '', textPadLeft: fr.textPadLeft ?? ''
        };
        const modal = this.openModal(`
            <div class="modal-overlay active">
                <div class="modal-content" style="max-width:560px;">
                    <div class="modal-header"><h3>${isEdit ? 'تعديل عنصر' : 'عنصر جديد'}</h3><button class="modal-close"><i class="fas fa-times"></i></button></div>
                    <div class="modal-body">
                        <div class="form-group"><label>النوع *</label>
                            <select class="form-control" id="csType">
                                <option value="bubble" ${!item || item?.type === 'bubble' ? 'selected' : ''}>فقاعة دردشة</option>
                                <option value="entrance" ${item?.type === 'entrance' ? 'selected' : ''}>إعلان دخول</option>
                            </select>
                        </div>
                        <div class="form-group"><label>الاسم *</label><input type="text" class="form-control" id="csName" value="${escapeHtml(item?.name || '')}"></div>
                        <div class="form-group"><label>صنف CSS *</label><input type="text" class="form-control" id="csCssClass" value="${escapeHtml(item?.cssClass || '')}" placeholder="مثال: bubble-gold"></div>
                        <div class="form-group" id="csStyleGroup">
                            <label>نمط الدخولية</label>
                            <select class="form-control" id="csStyle">
                                <option value="">— بلا نمط —</option>
                                <option value="basic" ${item?.style === 'basic' ? 'selected' : ''}>عادي</option>
                                <option value="bronze" ${item?.style === 'bronze' ? 'selected' : ''}>برونزي · ترحيب/يومي</option>
                                <option value="silver" ${item?.style === 'silver' ? 'selected' : ''}>فضي · متجر</option>
                                <option value="gold" ${item?.style === 'gold' ? 'selected' : ''}>ذهبي · متجر</option>
                                <option value="club" ${item?.style === 'club' ? 'selected' : ''}>نادي المعجبين</option>
                                <option value="cp" ${item?.style === 'cp' ? 'selected' : ''}>الكابل</option>
                                <option value="royal" ${item?.style === 'royal' ? 'selected' : ''}>ملكي · أجنحة وتاج</option>
                            </select>
                        </div>
                        <div id="csEntrancePreviewSection">
                            <iframe src="/admin/entrance-style-preview.html" id="csEntrancePreviewFrame" style="width:100%;height:160px;border:0;border-radius:10px;background:#0b0614;margin-bottom:10px;" title="معاينة حيّة لإعلان الدخول"></iframe>
                            <button type="button" class="btn btn-secondary" id="csEntrancePreviewPlay" style="margin-bottom:10px;">شغّل المعاينة</button>
                            <p class="text-muted small" id="csEntranceAdvancedToggle" style="cursor:pointer;text-decoration:underline;">متقدم: فيديو شفاف (لاحقاً)</p>
                            <div id="csEntranceAdvancedSection" style="display:none;">
                                <div class="form-group"><label>رابط الفيديو الشفاف (Cloudinary، اختياري — غير مُستخدَم بالعرض الفعلي بعد)</label>
                                    <input type="text" class="form-control" id="csVideoUrl" value="${escapeHtml(item?.videoUrl || '')}" placeholder="https://res.cloudinary.com/...">
                                </div>
                                <div class="form-group"><label><input type="checkbox" id="csVideoAlpha" ${item?.videoAlpha ? 'checked' : ''}> الفيديو يحمل قناة شفافية (alpha)</label></div>
                            </div>
                        </div>
                        <div class="form-group"><label>المصدر *</label>
                            <select class="form-control" id="csSource">
                                <option value="shop" ${!item || item?.source === 'shop' ? 'selected' : ''}>المتجر (يُشترى)</option>
                                <option value="welcome" ${item?.source === 'welcome' ? 'selected' : ''}>ترحيب (تلقائي)</option>
                                <option value="fanclub" ${item?.source === 'fanclub' ? 'selected' : ''}>نادي المعجبين (حسب المستوى)</option>
                                <option value="couple" ${item?.source === 'couple' ? 'selected' : ''}>الثنائي (معطَّل حالياً)</option>
                            </select>
                        </div>
                        <div class="form-group" id="csFanClubLevelGroup"><label>مستوى نادي المعجبين الأدنى</label><input type="text" inputmode="numeric" class="form-control" id="csFanClubTierLevel" value="${item?.fanClubTierLevel || ''}"></div>
                        <div class="form-group" id="csDurationsGroup">
                            <label>أسعار المتجر (كوينز)</label>
                            <div style="display:flex;gap:8px;">
                                <input type="text" inputmode="numeric" class="form-control" id="csPrice7" placeholder="7 أيام" value="${d7}">
                                <input type="text" inputmode="numeric" class="form-control" id="csPrice30" placeholder="30 يوماً" value="${d30}">
                            </div>
                        </div>
                        <div class="form-group"><label>ترتيب العرض</label><input type="text" inputmode="numeric" class="form-control" id="csSortOrder" value="${item?.sortOrder || 0}"></div>
                        <div class="form-group"><label><input type="checkbox" id="csIsActive" ${item?.isActive !== false ? 'checked' : ''}> نشط</label></div>

                        <div id="csBubbleFrameSection">
                            <hr style="border-color:#2a2f45;">
                            <h4 style="margin:0 0 8px;font-size:13px;color:#9ca3af;" id="csFrameSectionTitle">إطار صورة (اختياري — فوق العنصر أعلاه)</h4>
                            <!-- ✅ مراجعة الأدمن: الدخوليات صورة قابلة للتمديد كالفقاعات بالضبط الآن (لا
                                 تدرّج CSS مسطَّح) — حقول الإطار أسفله مشتركة لكلا النوعين، فقط معاينة
                                 الفقاعة (محاكاة سطر دردشة) تظهر لفقاعة فقط؛ معاينة الدخول الحيّة أعلاه
                                 (csEntrancePreviewFrame) تستقبل نفس الحقول حين النوع إعلان دخول -->
                            <iframe src="/admin/bubble-frame-preview.html" id="csBubblePreviewFrame" style="width:100%;height:220px;border:0;border-radius:10px;background:#0e0918;margin-bottom:10px;" title="معاينة حيّة لفقاعة مؤطَّرة"></iframe>

                            <div class="form-group"><label>صورة الإطار (png/gif/webp، حتى 4MB)</label>
                                ${fr.url ? `<p class="text-muted small">صورة إطار حالية موجودة — اختر ملفاً جديداً لاستبدالها، أو اتركه فارغاً لإبقائها كما هي.</p>` : ''}
                                <input type="file" class="form-control" id="csFrameFile" accept="image/png,image/gif,image/webp">
                            </div>
                            <div style="display:flex;gap:8px;">
                                <div class="form-group" style="flex:1;"><label>تقطيع أعلى</label><input type="text" inputmode="numeric" class="form-control" id="csFrameSliceTop" value="${frameDefaults.sliceTop}"></div>
                                <div class="form-group" style="flex:1;"><label>تقطيع يمين</label><input type="text" inputmode="numeric" class="form-control" id="csFrameSliceRight" value="${frameDefaults.sliceRight}"></div>
                                <div class="form-group" style="flex:1;"><label>تقطيع أسفل</label><input type="text" inputmode="numeric" class="form-control" id="csFrameSliceBottom" value="${frameDefaults.sliceBottom}"></div>
                                <div class="form-group" style="flex:1;"><label>تقطيع يسار</label><input type="text" inputmode="numeric" class="form-control" id="csFrameSliceLeft" value="${frameDefaults.sliceLeft}"></div>
                            </div>
                            <div style="display:flex;gap:8px;">
                                <div class="form-group" style="flex:1;"><label>عرض الحد (px)</label><input type="text" inputmode="numeric" class="form-control" id="csFrameBorderWidth" value="${frameDefaults.borderWidth}"></div>
                                <div class="form-group" style="flex:1;"><label>حشو رأسي (px)</label><input type="text" inputmode="numeric" class="form-control" id="csFramePadY" value="${frameDefaults.padY}"></div>
                                <div class="form-group" style="flex:1;"><label>حشو أفقي (px)</label><input type="text" inputmode="numeric" class="form-control" id="csFramePadX" value="${frameDefaults.padX}"></div>
                                <div class="form-group" style="flex:1;"><label>لون النص</label><input type="color" class="form-control" id="csFrameTextColor" value="${frameDefaults.textColor}" style="height:38px;padding:2px;"></div>
                            </div>

                            <p class="text-muted small" style="margin:6px 0;">مقاس لكل جهة مستقل (اختياري — لتصاميم غير متماثلة). اتركها فارغة لإبقاء "عرض الحد" الموحَّد أعلاه كما هو.</p>
                            <div style="display:flex;gap:8px;">
                                <div class="form-group" style="flex:1;"><label>مقياس (scale، 0.1-2)</label><input type="text" inputmode="decimal" class="form-control" id="csFrameScale" value="${frameDefaults.scale}" placeholder="مثال: 0.5"></div>
                                <div class="form-group" style="flex:1;"><label>أدنى عرض (minWidth، px)</label><input type="text" inputmode="numeric" class="form-control" id="csFrameMinWidth" value="${frameDefaults.minWidth}"></div>
                            </div>
                            <div style="display:flex;gap:8px;">
                                <div class="form-group" style="flex:1;"><label>حشو أعلى (pad.top)</label><input type="text" inputmode="numeric" class="form-control" id="csFramePadTop" value="${frameDefaults.padTop}"></div>
                                <div class="form-group" style="flex:1;"><label>حشو يمين (pad.right)</label><input type="text" inputmode="numeric" class="form-control" id="csFramePadRight" value="${frameDefaults.padRight}"></div>
                                <div class="form-group" style="flex:1;"><label>حشو أسفل (pad.bottom)</label><input type="text" inputmode="numeric" class="form-control" id="csFramePadBottom" value="${frameDefaults.padBottom}"></div>
                                <div class="form-group" style="flex:1;"><label>حشو يسار (pad.left)</label><input type="text" inputmode="numeric" class="form-control" id="csFramePadLeft" value="${frameDefaults.padLeft}"></div>
                            </div>
                            <p class="text-muted small" style="margin:6px 0;">بروز الإطار خارج حدود الصندوق لكل جهة (outset، px 0-20) — اختياري، لتصاميم فيها زخارف تتجاوز حافة الفقاعة عمداً. اتركها فارغة لإبقاء الإطار داخل حدوده كما هو.</p>
                            <div style="display:flex;gap:8px;">
                                <div class="form-group" style="flex:1;"><label>بروز أعلى (outset.top)</label><input type="text" inputmode="numeric" class="form-control" id="csFrameOutsetTop" value="${frameDefaults.outsetTop}"></div>
                                <div class="form-group" style="flex:1;"><label>بروز يمين (outset.right)</label><input type="text" inputmode="numeric" class="form-control" id="csFrameOutsetRight" value="${frameDefaults.outsetRight}"></div>
                                <div class="form-group" style="flex:1;"><label>بروز أسفل (outset.bottom)</label><input type="text" inputmode="numeric" class="form-control" id="csFrameOutsetBottom" value="${frameDefaults.outsetBottom}"></div>
                                <div class="form-group" style="flex:1;"><label>بروز يسار (outset.left)</label><input type="text" inputmode="numeric" class="form-control" id="csFrameOutsetLeft" value="${frameDefaults.outsetLeft}"></div>
                            </div>

                            <h4 style="margin:14px 0 8px;font-size:13px;color:#9ca3af;">زخرفة زاوية (اختياري)</h4>
                            <div class="form-group"><label>صورة الزخرفة (png/gif/webp، حتى 4MB)</label>
                                ${orn.url ? `<p class="text-muted small">صورة زخرفة حالية موجودة — اختر ملفاً جديداً لاستبدالها، أو اتركه فارغاً لإبقائها كما هي.</p>` : ''}
                                <input type="file" class="form-control" id="csOrnamentFile" accept="image/png,image/gif,image/webp">
                            </div>
                            <div style="display:flex;gap:8px;">
                                <div class="form-group" style="flex:1;"><label>الجهة</label>
                                    <select class="form-control" id="csOrnamentAnchor">
                                        <option value="top-start" ${ornamentDefaults.anchor === 'top-start' ? 'selected' : ''}>بداية (يمين بـRTL)</option>
                                        <option value="top-end" ${ornamentDefaults.anchor === 'top-end' ? 'selected' : ''}>نهاية (يسار بـRTL)</option>
                                    </select>
                                </div>
                                <div class="form-group" style="flex:1;"><label>العرض (px)</label><input type="text" inputmode="numeric" class="form-control" id="csOrnamentWidth" value="${ornamentDefaults.width}"></div>
                                <div class="form-group" style="flex:1;"><label>الارتفاع (px)</label><input type="text" inputmode="numeric" class="form-control" id="csOrnamentHeight" value="${ornamentDefaults.height}"></div>
                            </div>
                            <div style="display:flex;gap:8px;">
                                <div class="form-group" style="flex:1;"><label>إزاحة X (px)</label><input type="text" inputmode="numeric" class="form-control" id="csOrnamentOffsetX" value="${ornamentDefaults.offsetX}"></div>
                                <div class="form-group" style="flex:1;"><label>إزاحة Y (px)</label><input type="text" inputmode="numeric" class="form-control" id="csOrnamentOffsetY" value="${ornamentDefaults.offsetY}"></div>
                                <div class="form-group" style="flex:1;"><label>حجز علوي (reserveTop، px)</label><input type="text" inputmode="numeric" class="form-control" id="csReserveTop" value="${reserveTopDefault}"></div>
                            </div>

                            <div id="csEntranceRingSection">
                                <hr style="border-color:#2a2f45;">
                                <h4 style="margin:0 0 8px;font-size:13px;color:#9ca3af;">حلقة الصورة الرمزية + ارتفاع ثابت (إعلان الدخول فقط — اتركها فارغة لمسار الإطار العام أعلاه بلا تمدّد رأسي)</h4>
                                <div style="display:flex;gap:8px;">
                                    <div class="form-group" style="flex:1;"><label>ارتفاع الشريط الثابت (heightPx)</label><input type="text" inputmode="numeric" class="form-control" id="csFrameHeightPx" value="${ringDefaults.heightPx}"></div>
                                    <div class="form-group" style="flex:1;"><label>مركز الصورة الرمزية — من اليمين (px)</label><input type="text" inputmode="decimal" class="form-control" id="csAvatarCenterRight" value="${ringDefaults.centerRightPx}"></div>
                                    <div class="form-group" style="flex:1;"><label>مركز الصورة الرمزية — من الأعلى (px)</label><input type="text" inputmode="decimal" class="form-control" id="csAvatarCenterTop" value="${ringDefaults.centerTopPx}"></div>
                                    <div class="form-group" style="flex:1;"><label>قطر الصورة الرمزية (px)</label><input type="text" inputmode="decimal" class="form-control" id="csAvatarSize" value="${ringDefaults.sizePx}"></div>
                                </div>
                                <div style="display:flex;gap:8px;">
                                    <div class="form-group" style="flex:1;"><label>حشو النص — يمين (px)</label><input type="text" inputmode="decimal" class="form-control" id="csTextPadRight" value="${ringDefaults.textPadRight}"></div>
                                    <div class="form-group" style="flex:1;"><label>حشو النص — يسار (px)</label><input type="text" inputmode="decimal" class="form-control" id="csTextPadLeft" value="${ringDefaults.textPadLeft}"></div>
                                </div>
                            </div>
                        </div>
                    </div>
                    <div class="modal-footer">
                        <button class="btn btn-secondary" data-dismiss>إلغاء</button>
                        <button class="btn btn-primary" id="saveCosmeticBtn">${isEdit ? 'حفظ التعديلات' : 'إضافة'}</button>
                    </div>
                </div>
            </div>
        `);

        // 🛡️ مراجعة الأدمن ("الدخوليات صورة لا CSS مسطَّح"): حقول الإطار (bubbleSection) مشتركة
        // الآن لكلا النوعين — فقط معاينة الفقاعة (محاكاة سطر دردشة) خاصة بالفقاعة؛ معاينة الدخول
        // الحيّة (entrancePreviewSection) تستقبل نفس حقول الإطار حين النوع إعلان دخول
        const bubbleSection = modal.querySelector('#csBubbleFrameSection');
        const bubblePreviewOnly = modal.querySelector('#csBubblePreviewFrame');
        const frameSectionTitle = modal.querySelector('#csFrameSectionTitle');
        const styleGroup = modal.querySelector('#csStyleGroup');
        const entrancePreviewSection = modal.querySelector('#csEntrancePreviewSection');
        const typeSelect = modal.querySelector('#csType');
        const ringSection = modal.querySelector('#csEntranceRingSection');
        const toggleByType = () => {
            const isEntrance = typeSelect.value === 'entrance';
            bubbleSection.style.display = '';
            bubblePreviewOnly.style.display = isEntrance ? 'none' : '';
            frameSectionTitle.textContent = isEntrance ? 'إطار صورة لإعلان الدخول (اختياري — بديل التدرّج أعلاه)' : 'إطار صورة للفقاعة (اختياري — فوق العنصر أعلاه)';
            styleGroup.style.display = isEntrance ? '' : 'none';
            entrancePreviewSection.style.display = isEntrance ? '' : 'none';
            ringSection.style.display = isEntrance ? '' : 'none';
        };
        toggleByType();
        typeSelect.addEventListener('change', toggleByType);

        // ✅ feat/entrance-styles: "متقدم" مطوي افتراضياً — حقول الفيديو الشفاف غير مُستخدَمة
        // بالعرض الفعلي بعد (جاهزية فقط)، فلا داعي لإظهارها دوماً وتشتيت الأدمن
        const advancedToggle = modal.querySelector('#csEntranceAdvancedToggle');
        const advancedSection = modal.querySelector('#csEntranceAdvancedSection');
        advancedToggle.addEventListener('click', () => {
            advancedSection.style.display = advancedSection.style.display === 'none' ? '' : 'none';
        });

        // ✅ نفس نمط pushLivePreview بإطارات الفقاعة أسفله — iframe من نفس الأصل، نداء
        // window.epApplyLive مباشرة بلا postMessage (راجع entrance-style-preview.html/.js).
        // buildLiveFrameConfig (مُعرَّفة أسفله، بعد readBubbleFrameFields) تُستدعى هنا بالإغلاق
        // (closure) فقط عند إطلاق الحدث فعلياً — بعد أن ينتهي تنفيذ هذي الدالة بالكامل أصلاً
        const entrancePreviewFrame = modal.querySelector('#csEntrancePreviewFrame');
        let entrancePreviewReady = false;
        const pushEntrancePreview = () => {
            if (!entrancePreviewReady || !entrancePreviewFrame.contentWindow?.epApplyLive) return;
            const liveFrame = buildLiveFrameConfig();
            entrancePreviewFrame.contentWindow.epApplyLive({
                style: modal.querySelector('#csStyle').value || 'basic',
                frame: liveFrame?.frame || null,
                ornament: liveFrame?.ornament || null
            });
        };
        entrancePreviewFrame.addEventListener('load', () => { entrancePreviewReady = true; pushEntrancePreview(); });
        modal.querySelector('#csStyle').addEventListener('change', pushEntrancePreview);
        modal.querySelector('#csEntrancePreviewPlay').addEventListener('click', pushEntrancePreview);

        // 🛡️ hotfix/fix-cosmetic-admin-multipart: الحقول الرقمية قد تعرض أرقاماً هندية/فارسية
        // (١٨،۱۸) بإعدادات عربية — parseInt/parseFloat الإنجليزية تُعيدها NaN صامتاً فتختزل
        // لـ0 بالاحتياط || 0 بدل القيمة المكتوبة فعلاً. csVal تُطبِّع قبل أي تحليل؛
        // readBubbleFrameFields مصدر واحد تستخدمه المعاينة الحيّة والحفظ الفعلي معاً، فلا تطبيع
        // مكرَّر ولا احتمال انحراف بين النسختين
        const csVal = (id) => {
            const v = modal.querySelector(id).value;
            return typeof v === 'string'
                ? v.replace(/[٠-٩]/g, (d) => '٠١٢٣٤٥٦٧٨٩'.indexOf(d)).replace(/[۰-۹]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'.indexOf(d)).replace(/[٫٬]/g, '.').replace(/−/g, '-').trim()
                : v;
        };
        const csNum = (id) => parseFloat(csVal(id)) || 0;
        // ✅ feat/bubble-frames-v2: على عكس csNum أعلاه (يسقط الفارغ/غير الصالح لـ0 — مناسب
        // لحقول لها افتراضي منطقي كـborderWidth)، هذي تُعيد undefined للفارغ — ضروري لـscale/
        // minWidth/pad.*: حقل فارغ يجب أن يختفي كلياً من الكائن الناتج لا أن يتحوّل لـ0 حرفي
        // (0 قيمة صالحة فعلياً لـpad مثلاً، فلا يصح استخدامها علامة "غير مُحدَّد")
        const csNumOrUndef = (id) => {
            const raw = csVal(id);
            if (raw === '' || raw === null || raw === undefined) return undefined;
            const n = parseFloat(raw);
            return Number.isFinite(n) ? n : undefined;
        };
        const readBubbleFrameFields = () => {
            const padTop = csNumOrUndef('#csFramePadTop'), padRight = csNumOrUndef('#csFramePadRight'),
                padBottom = csNumOrUndef('#csFramePadBottom'), padLeft = csNumOrUndef('#csFramePadLeft');
            const hasPad = [padTop, padRight, padBottom, padLeft].some((v) => v !== undefined);
            const outsetTop = csNumOrUndef('#csFrameOutsetTop'), outsetRight = csNumOrUndef('#csFrameOutsetRight'),
                outsetBottom = csNumOrUndef('#csFrameOutsetBottom'), outsetLeft = csNumOrUndef('#csFrameOutsetLeft');
            const hasOutset = [outsetTop, outsetRight, outsetBottom, outsetLeft].some((v) => v !== undefined);
            // ✅ feat/entrance-styles (ring-avatar): نفس منطق hasPad/hasOutset — avatar يختفي
            // كلياً لو لم يُملأ شيء، فيبقى مسار الإطار العام (9-slice) يعمل كما هو بلا heightPx
            const centerRightPx = csNumOrUndef('#csAvatarCenterRight'), centerTopPx = csNumOrUndef('#csAvatarCenterTop'), sizePx = csNumOrUndef('#csAvatarSize');
            const hasAvatar = [centerRightPx, centerTopPx, sizePx].some((v) => v !== undefined);
            return {
                slice: { top: csNum('#csFrameSliceTop'), right: csNum('#csFrameSliceRight'), bottom: csNum('#csFrameSliceBottom'), left: csNum('#csFrameSliceLeft') },
                borderWidth: csNum('#csFrameBorderWidth'), padY: csNum('#csFramePadY'), padX: csNum('#csFramePadX'),
                textColor: modal.querySelector('#csFrameTextColor').value || null,
                scale: csNumOrUndef('#csFrameScale'),
                minWidth: csNumOrUndef('#csFrameMinWidth'),
                pad: hasPad ? { top: padTop ?? 0, right: padRight ?? 0, bottom: padBottom ?? 0, left: padLeft ?? 0 } : undefined,
                outset: hasOutset ? { top: outsetTop ?? 0, right: outsetRight ?? 0, bottom: outsetBottom ?? 0, left: outsetLeft ?? 0 } : undefined,
                ornamentAnchor: modal.querySelector('#csOrnamentAnchor').value,
                ornamentWidth: csNum('#csOrnamentWidth'), ornamentHeight: csNum('#csOrnamentHeight'),
                ornamentOffsetX: csNum('#csOrnamentOffsetX'), ornamentOffsetY: csNum('#csOrnamentOffsetY'),
                reserveTop: csNum('#csReserveTop'),
                heightPx: csNumOrUndef('#csFrameHeightPx'),
                avatar: hasAvatar ? { centerRightPx: centerRightPx ?? 0, centerTopPx: centerTopPx ?? 0, sizePx: sizePx ?? 0 } : undefined,
                textPadRight: csNumOrUndef('#csTextPadRight'),
                textPadLeft: csNumOrUndef('#csTextPadLeft')
            };
        };

        // ✅ نفس نمط pushLiveToRealRoom باستوديو الإطارات بالضبط — iframe من نفس الأصل، نداء
        // window.bfApplyLive مباشرة بلا postMessage، في كل تغيير حقل/ملف
        let liveFrameObjectUrl = null, liveOrnamentObjectUrl = null;
        const previewFrame = modal.querySelector('#csBubblePreviewFrame');
        let previewReady = false;
        // ✅ مراجعة الأدمن: مصدر واحد لبناء {frame,ornament} الحيّ تستخدمه معاينتا الفقاعة والدخول
        // معاً (pushLivePreview/pushEntrancePreview) — لا نسخة ثانية ولا احتمال انحراف بينهما
        const buildLiveFrameConfig = () => {
            const frameUrl = liveFrameObjectUrl || fr.url || '';
            if (!frameUrl) return null;
            const f = readBubbleFrameFields();
            return {
                frame: { url: frameUrl, slice: f.slice, borderWidth: f.borderWidth, padY: f.padY, padX: f.padX, textColor: f.textColor, scale: f.scale, minWidth: f.minWidth, pad: f.pad, outset: f.outset, heightPx: f.heightPx, avatar: f.avatar, textPadRight: f.textPadRight, textPadLeft: f.textPadLeft },
                ornament: (liveOrnamentObjectUrl || orn.url) ? {
                    url: liveOrnamentObjectUrl || orn.url,
                    anchor: f.ornamentAnchor, width: f.ornamentWidth, height: f.ornamentHeight, offsetX: f.ornamentOffsetX, offsetY: f.ornamentOffsetY
                } : null,
                reserveTop: f.reserveTop
            };
        };
        const pushLivePreview = () => {
            if (!previewReady || !previewFrame.contentWindow?.bfApplyLive) return;
            const live = buildLiveFrameConfig();
            previewFrame.contentWindow.bfApplyLive(live || {});
        };
        const pushActivePreview = () => { pushLivePreview(); pushEntrancePreview(); };
        previewFrame.addEventListener('load', () => { previewReady = true; pushLivePreview(); });
        bubbleSection.querySelectorAll('input:not([type=file]), select').forEach(inp => inp.addEventListener('input', pushActivePreview));

        let frameFile = null, ornamentFile = null;
        modal.querySelector('#csFrameFile').addEventListener('change', (e) => {
            frameFile = e.target.files[0] || null;
            liveFrameObjectUrl = frameFile ? URL.createObjectURL(frameFile) : null;
            pushActivePreview();
        });
        modal.querySelector('#csOrnamentFile').addEventListener('change', (e) => {
            ornamentFile = e.target.files[0] || null;
            liveOrnamentObjectUrl = ornamentFile ? URL.createObjectURL(ornamentFile) : null;
            pushActivePreview();
        });

        modal.querySelector('#saveCosmeticBtn').addEventListener('click', async () => {
            const name = modal.querySelector('#csName').value.trim();
            const cssClass = modal.querySelector('#csCssClass').value.trim();
            if (!name || !cssClass) { this.showToast('يرجى تعبئة الحقول الإلزامية', 'error'); return; }
            const type = modal.querySelector('#csType').value;
            const source = modal.querySelector('#csSource').value;
            const durations = [];
            const p7 = parseFloat(csVal('#csPrice7'));
            const p30 = parseFloat(csVal('#csPrice30'));
            if (source === 'shop') {
                if (p7 > 0) durations.push({ days: 7, price: p7 });
                if (p30 > 0) durations.push({ days: 30, price: p30 });
            }
            const basePayload = {
                type, name, cssClass, source, durations,
                fanClubTierLevel: source === 'fanclub' ? (parseInt(csVal('#csFanClubTierLevel')) || null) : null,
                sortOrder: parseInt(csVal('#csSortOrder')) || 0,
                isActive: modal.querySelector('#csIsActive').checked,
                // ✅ feat/entrance-styles: فقط لإعلان الدخول — فقاعة لا تملك هذي الحقول إطلاقاً
                style: type === 'entrance' ? (modal.querySelector('#csStyle').value || null) : null,
                videoUrl: type === 'entrance' ? (modal.querySelector('#csVideoUrl').value.trim() || null) : null,
                videoAlpha: type === 'entrance' ? modal.querySelector('#csVideoAlpha').checked : false
            };
            // 🛡️ مراجعة الأدمن: frame/ornament تُرسَلان الآن لكلا النوعين (الدخوليات صورة قابلة
            // للتمديد كالفقاعات بالضبط) — url الحالي (لو وُجد ولا ملف جديد مُختار) يُعاد كما هو
            // كي لا يضيع عند تعديل حقول أخرى فقط؛ الخادم يستبدله بالرابط الجديد تلقائياً لو
            // frameFile/ornamentFile مرفوعان فعلياً (راجع adminController.saveCosmetic)
            if (type === 'bubble' || type === 'entrance') {
                const f = readBubbleFrameFields();
                // ✅ JSON.stringify يُسقِط مفاتيح undefined تلقائياً — scale/minWidth/pad الفارغة
                // (لم تُملأ بالنموذج) لا تصل الخادم إطلاقاً، فيبقى مخطط Mongoose (default:undefined)
                // يُطبَّق كما هو بدل تخزين قيمة فارغة فعلية
                basePayload.frame = JSON.stringify({ url: fr.url || null, slice: f.slice, borderWidth: f.borderWidth, padY: f.padY, padX: f.padX, textColor: f.textColor, scale: f.scale, minWidth: f.minWidth, pad: f.pad, outset: f.outset, heightPx: f.heightPx, avatar: f.avatar, textPadRight: f.textPadRight, textPadLeft: f.textPadLeft });
                basePayload.ornament = JSON.stringify({ url: orn.url || null, anchor: f.ornamentAnchor, width: f.ornamentWidth, height: f.ornamentHeight, offsetX: f.ornamentOffsetX, offsetY: f.ornamentOffsetY });
                basePayload.reserveTop = f.reserveTop;
            }

            try {
                if (frameFile || ornamentFile) {
                    const formData = new FormData();
                    if (frameFile) formData.append('frameFile', frameFile);
                    if (ornamentFile) formData.append('ornamentFile', ornamentFile);
                    Object.entries(basePayload).forEach(([k, v]) => {
                        if (v === null || v === undefined) return; // ✅ يُترَك غائباً بدل "" (قد يُسبِّب CastError على حقل رقمي nullable كـfanClubTierLevel)
                        if (k === 'durations') formData.append(k, JSON.stringify(v));
                        else formData.append(k, typeof v === 'boolean' ? String(v) : v);
                    });
                    if (isEdit) await this.apiUpload('PUT', `/cosmetics/${item._id}`, formData);
                    else await this.apiUpload('POST', '/cosmetics', formData);
                } else {
                    const payload = { ...basePayload };
                    if (payload.frame) payload.frame = JSON.parse(payload.frame);
                    if (payload.ornament) payload.ornament = JSON.parse(payload.ornament);
                    if (isEdit) await this.api('PUT', `/cosmetics/${item._id}`, payload);
                    else await this.api('POST', '/cosmetics', payload);
                }
                this.showToast('تم الحفظ بنجاح', 'success');
                modal.remove();
                this.loadCosmetics();
            } catch (error) { this.showToast(error.message, 'error'); }
        });
    }

    // =====================================================
    // ✅ feat/announcement-popups: نوافذ الإعلانات المنبثقة — قائمة + نموذج إنشاء/تعديل (صورة
    // اختيارية بالتعديل، إلزامية بالإنشاء — نفس ازدواجية apiUpload/api بـshowCosmeticFormModal)
    // =====================================================
    async loadAnnouncementPopups() {
        try {
            const data = await this.api('GET', '/announcement-popups');
            const c = document.getElementById('announcementPopupsContainer');
            if (!data.popups || !data.popups.length) { c.innerHTML = '<div class="empty-state"><i class="fas fa-bullhorn fa-2x"></i><p>لا توجد نوافذ إعلانات بعد</p></div>'; return; }

            const audienceLabel = { all: 'الجميع', new_accounts: 'حسابات جديدة (<7 أيام)', female: 'إناث', male: 'ذكور' };
            const frequencyLabel = { once_per_user: 'مرة واحدة لكل مستخدم', once_per_day: 'مرة واحدة باليوم' };
            const actionLabel = { none: 'بلا إجراء', room: 'فتح غرفة', profile: 'فتح ملف شخصي', shop: 'المتجر', recharge: 'الشحن', fanclub: 'نادي المعجبين' };
            // 🛡️ طلب صريح (مراجعة PR #175 — بند 4): لا أيقونة صورة مكسورة إطلاقاً — أيقونة
            // احتياطية ثابتة تحت الصورة دوماً؛ <img> فوقها فقط لو هناك imageUrl أصلاً. لا سمة
            // onerror= مضمَّنة (تحظرها CSP script-src-attr 'none' بلوحة التحكم أيضاً، تماماً
            // كما CSP الصفحة الرئيسية — avatarHTML أعلاه بهذا الملف يحمل نفس العلة فعلياً؛ خارج
            // نطاق هذي المراجعة) — مستمع 'error' يُضاف برمجياً بعد الإدراج بالـDOM بدل ذلك
            const thumbHTML = (url) => `
                <div class="ap-thumb" style="width:56px;height:56px;border-radius:10px;flex-shrink:0;position:relative;overflow:hidden;background:#241a3d;display:flex;align-items:center;justify-content:center;">
                    <i class="fas fa-image" style="color:#6b5a94;"></i>
                    ${url ? `<img src="${escapeHtml(url)}" class="ap-thumb-img" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;" loading="lazy">` : ''}
                </div>
            `;
            c.innerHTML = data.popups.map((p) => `
                <div class="stat-card ${p.enabled ? 'success' : 'danger'}" style="flex-direction:column;align-items:flex-start;">
                    <div style="display:flex;gap:10px;width:100%;">
                        ${thumbHTML(p.imageUrl)}
                        <div style="min-width:0;">
                            <div style="font-weight:800;">${escapeHtml(p.title) || '(بلا عنوان)'}</div>
                            <div class="text-muted small">${audienceLabel[p.audience] || p.audience} — ${frequencyLabel[p.frequency] || p.frequency} — أولوية ${p.priority}</div>
                            <div class="text-muted small">${actionLabel[p.action?.type] || 'none'} · ${new Date(p.from).toLocaleDateString('ar')} → ${new Date(p.to).toLocaleDateString('ar')}</div>
                        </div>
                    </div>
                    <div style="display:flex;gap:6px;margin-top:12px;">
                        <button class="btn-action btn-edit" data-edit="${p._id}"><i class="fas fa-edit"></i></button>
                        <button class="btn-action btn-delete" data-delete="${p._id}" data-title="${escapeHtml(p.title) || 'بلا عنوان'}"><i class="fas fa-trash"></i></button>
                    </div>
                </div>
            `).join('');

            c.querySelectorAll('.ap-thumb-img').forEach((img) => img.addEventListener('error', () => img.remove(), { once: true }));
            c.querySelectorAll('[data-edit]').forEach((btn) => btn.addEventListener('click', () => {
                this.showAnnouncementPopupFormModal(data.popups.find((p) => p._id === btn.dataset.edit));
            }));
            c.querySelectorAll('[data-delete]').forEach((btn) => btn.addEventListener('click', () =>
                this.confirmAction(`حذف نافذة "${btn.dataset.title}" نهائياً؟`, async () => {
                    await this.api('DELETE', `/announcement-popups/${btn.dataset.delete}`);
                    this.showToast('تم الحذف', 'success'); this.loadAnnouncementPopups();
                })
            ));
        } catch (error) { this.showToast(error.message, 'error'); }
    }

    // ✅ datetime-local محلي (لا UTC) — قيمة الحقل input[type=datetime-local] ليست ISO صالحة
    // مباشرة (لا "Z")، يُرسَل كما هو للخادم الذي يبنيه بـ`new Date(...)` (يُفسَّر بتوقيت الخادم
    // محلياً؛ نفس القيود المقبولة بحملات الدخول اليومي أعلاه التي تستخدم granularity يومية فقط)
    toDatetimeLocalValue(date) {
        if (!date) return '';
        const d = new Date(date);
        const pad = (n) => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    // 🛡️ fix/popup-admin-room-dates: toDatetimeLocalValue أعلاه تقرأ المنطقة الزمنية المحلية
    // لمتصفح الأدمن نفسه (getHours/getMonth محلية) — لو كان متصفحه بمنطقة غير دمشق فالقيمة
    // المعروضة تختلف عمّا اختاره فعلياً (نفس العلّة بالضبط لو كان خادم Node بمنطقة غير دمشق
    // يُفسِّر القيمة المُرسَلة إليه). نوافذ الإعلانات صراحةً توقيت دمشق دوماً (راجع
    // damascusTime.js بالخادم، نفس المعادلة +3 ساعات ثابتة هنا بالعميل لضمان جولة ذهاب-إياب
    // متطابقة بصرف النظر عن منطقة متصفح الأدمن)
    toDamascusDatetimeLocalValue(date) {
        if (!date) return '';
        const DAMASCUS_OFFSET_MS = 3 * 60 * 60 * 1000;
        const d = new Date(date);
        if (Number.isNaN(d.getTime())) return '';
        const damascus = new Date(d.getTime() + DAMASCUS_OFFSET_MS);
        const pad = (n) => String(n).padStart(2, '0');
        return `${damascus.getUTCFullYear()}-${pad(damascus.getUTCMonth() + 1)}-${pad(damascus.getUTCDate())}T${pad(damascus.getUTCHours())}:${pad(damascus.getUTCMinutes())}`;
    }

    showAnnouncementPopupFormModal(popup = null) {
        const isEdit = !!popup;
        const action = popup?.action || { type: 'none', targetId: '' };
        const modal = this.openModal(`
            <div class="modal-overlay active">
                <div class="modal-content" style="max-width:520px;">
                    <div class="modal-header"><h3>${isEdit ? 'تعديل نافذة إعلان' : 'نافذة إعلان جديدة'}</h3><button class="modal-close"><i class="fas fa-times"></i></button></div>
                    <div class="modal-body">
                        <div class="form-group"><label>الشكل</label>
                            <select class="form-control" id="apShape">
                                <option value="card" ${(!popup || popup.shape !== 'transparent') ? 'selected' : ''}>بطاقة</option>
                                <option value="transparent" ${popup?.shape === 'transparent' ? 'selected' : ''}>بلا خلفية</option>
                            </select>
                        </div>
                        <div class="form-group"><label>الصورة (اختياري — بلا صورة تُعرض بطاقة نصية مدمجة. بشكل "بلا خلفية": PNG/WebP شفافة تطفو، JPG معتم يُعرض بزوايا دائرية)</label>
                            ${isEdit && popup.imageUrl ? `<img src="${escapeHtml(popup.imageUrl)}" style="width:72px;height:72px;border-radius:10px;object-fit:cover;display:block;margin-bottom:6px;">` : ''}
                            <input type="file" class="form-control" id="apImage" accept="image/jpeg,image/png,image/gif,image/webp">
                            <small class="form-text">حجم أقصى 1.5 ميجابايت</small>
                        </div>
                        <div class="form-group" id="apVideoGroup" style="${popup?.shape === 'transparent' ? '' : 'display:none;'}">
                            <label>فيديو شفاف قصير (اختياري — بديل الصورة، بشكل "بلا خلفية" فقط. mp4، نفس تنسيق فيديو الهدايا المكدَّس)</label>
                            ${isEdit && popup.videoUrl ? `<video src="${escapeHtml(popup.videoUrl)}" muted loop style="width:96px;border-radius:10px;display:block;margin-bottom:6px;"></video>` : ''}
                            <input type="file" class="form-control" id="apVideo" accept="video/mp4">
                            <small class="form-text">حجم أقصى 3 ميجابايت، حتى 8 ثوانٍ</small>
                        </div>
                        <div class="form-group"><label>العنوان (اختياري)</label><input type="text" class="form-control" id="apTitle" maxlength="80" value="${escapeHtml(popup?.title || '')}"></div>
                        <div class="form-group"><label>النص (اختياري)</label><textarea class="form-control" id="apText" maxlength="300">${escapeHtml(popup?.text || '')}</textarea></div>
                        <div class="form-group"><label>الإجراء عند النقر</label>
                            <select class="form-control" id="apActionType">
                                <option value="none" ${action.type === 'none' ? 'selected' : ''}>بلا إجراء</option>
                                <option value="room" ${action.type === 'room' ? 'selected' : ''}>فتح غرفة</option>
                                <option value="profile" ${action.type === 'profile' ? 'selected' : ''}>فتح ملف شخصي</option>
                                <option value="shop" ${action.type === 'shop' ? 'selected' : ''}>المتجر</option>
                                <option value="recharge" ${action.type === 'recharge' ? 'selected' : ''}>الشحن</option>
                                <option value="fanclub" ${action.type === 'fanclub' ? 'selected' : ''}>نادي المعجبين</option>
                            </select>
                        </div>
                        <div class="form-group" id="apTargetGroup" style="${['room', 'profile'].includes(action.type) ? '' : 'display:none;'}">
                            <label>معرّف الهدف (رقم الغرفة الظاهر بالتطبيق أو معرّفها الكامل، أو معرّف/رقم الملف الشخصي)</label>
                            <input type="text" class="form-control" id="apTargetId" value="${escapeHtml(action.targetId || '')}">
                        </div>
                        <div class="form-group" id="apButtonLabelGroup" style="${action.type === 'none' ? 'display:none;' : ''}">
                            <label>نص زر الإجراء</label>
                            <input type="text" class="form-control" id="apButtonLabel" maxlength="30" value="${escapeHtml(popup?.buttonLabel || 'اذهب')}">
                        </div>
                        <div class="form-group"><label>الجمهور</label>
                            <select class="form-control" id="apAudience">
                                <option value="all" ${(!popup || popup.audience === 'all') ? 'selected' : ''}>الجميع</option>
                                <option value="new_accounts" ${popup?.audience === 'new_accounts' ? 'selected' : ''}>حسابات جديدة (أقل من 7 أيام)</option>
                                <option value="female" ${popup?.audience === 'female' ? 'selected' : ''}>إناث</option>
                                <option value="male" ${popup?.audience === 'male' ? 'selected' : ''}>ذكور</option>
                            </select>
                        </div>
                        <div style="display:flex;gap:8px;">
                            <div class="form-group" style="flex:1;"><label>من (بتوقيت دمشق)</label><input type="datetime-local" class="form-control" id="apFrom" value="${this.toDamascusDatetimeLocalValue(popup?.from) || this.toDamascusDatetimeLocalValue(new Date())}"></div>
                            <div class="form-group" style="flex:1;"><label>إلى (بتوقيت دمشق)</label><input type="datetime-local" class="form-control" id="apTo" value="${this.toDamascusDatetimeLocalValue(popup?.to)}"></div>
                        </div>
                        <div class="form-group"><label>تكرار الظهور</label>
                            <select class="form-control" id="apFrequency">
                                <option value="once_per_day" ${(!popup || popup.frequency === 'once_per_day') ? 'selected' : ''}>مرة واحدة باليوم</option>
                                <option value="once_per_user" ${popup?.frequency === 'once_per_user' ? 'selected' : ''}>مرة واحدة لكل مستخدم (للأبد)</option>
                            </select>
                        </div>
                        <div style="display:flex;gap:8px;">
                            <div class="form-group" style="flex:1;"><label>الأولوية (0-1000)</label><input type="text" inputmode="numeric" class="form-control" id="apPriority" value="${popup?.priority ?? 0}"></div>
                            <div class="form-group" style="flex:1;align-self:flex-end;"><label><input type="checkbox" id="apEnabled" ${popup?.enabled !== false ? 'checked' : ''}> مفعَّلة</label></div>
                        </div>
                        <div class="form-group">
                            <label>معاينة مباشرة (كما يراها المستخدم)</label>
                            <div style="background:#0f0820;border-radius:12px;padding:20px;display:flex;justify-content:center;">
                                <div id="apPreviewCard"></div>
                            </div>
                        </div>
                    </div>
                    <div class="modal-footer">
                        <button class="btn btn-secondary" data-dismiss>إلغاء</button>
                        <button class="btn btn-primary" id="saveAnnouncementPopupBtn">${isEdit ? 'حفظ التعديلات' : 'إضافة'}</button>
                    </div>
                </div>
            </div>
        `);

        const actionTypeSelect = modal.querySelector('#apActionType');
        const targetGroup = modal.querySelector('#apTargetGroup');
        const buttonLabelGroup = modal.querySelector('#apButtonLabelGroup');
        const shapeSelect = modal.querySelector('#apShape');
        const videoGroup = modal.querySelector('#apVideoGroup');
        actionTypeSelect.addEventListener('change', () => {
            targetGroup.style.display = ['room', 'profile'].includes(actionTypeSelect.value) ? '' : 'none';
            buttonLabelGroup.style.display = actionTypeSelect.value === 'none' ? 'none' : '';
            updatePreview();
        });
        shapeSelect.addEventListener('change', () => {
            videoGroup.style.display = shapeSelect.value === 'transparent' ? '' : 'none';
            updatePreview();
        });

        // 🛡️ طلب صريح (مراجعة PR #175 — بند 3): المعاينة تستخدم بالضبط نفس دالة البناء التي
        // يستخدمها showAnnouncementPopupModal بالعميل الحقيقي (راجع announcementPopupRender.js) —
        // لا نسخة ثانية من الشكل/الأنماط، فتطابق الحقيقة بكسل واحد رغم أن لوحة التحكم لا تُحمِّل
        // dist/style.css إطلاقاً (الأنماط كلها inline بالدالة المشتركة)
        let imageFile = null;
        let videoFile = null;
        let previewImageUrl = popup?.imageUrl || '';
        let previewVideoUrl = popup?.videoUrl || '';
        const updatePreview = () => {
            const slot = modal.querySelector('#apPreviewCard');
            const previewPopup = {
                imageUrl: previewVideoUrl ? '' : previewImageUrl,
                // ✅ معاينة الأدمن لا ترفع فيديو مرشَّح فعلياً (blob: محلي) — stackedAlphaVideoRenderer
                // يحتاج رابط Cloudinary حقيقي (crossOrigin='anonymous' يرفض blob: محلياً)؛ المعاينة
                // بفيديو جديد غير محفوظ تعرض بديل poster فقط (أو النص المدمج بلا أي معاينة فيديو)
                videoUrl: previewVideoUrl && !previewVideoUrl.startsWith('blob:') ? previewVideoUrl : '',
                imageIsOpaque: popup?.imageIsOpaque || false,
                shape: shapeSelect.value,
                title: modal.querySelector('#apTitle').value,
                text: modal.querySelector('#apText').value,
                buttonLabel: modal.querySelector('#apButtonLabel').value || 'اذهب',
                action: { type: actionTypeSelect.value }
            };
            const card = window.AnnouncementPopupRender.buildCard(previewPopup, { closable: false });
            slot.replaceChildren(card);
        };
        ['apTitle', 'apText', 'apButtonLabel'].forEach((id) => modal.querySelector(`#${id}`).addEventListener('input', updatePreview));
        modal.querySelector('#apImage').addEventListener('change', (e) => {
            imageFile = e.target.files[0] || null;
            if (previewImageUrl && previewImageUrl.startsWith('blob:')) URL.revokeObjectURL(previewImageUrl);
            previewImageUrl = imageFile ? URL.createObjectURL(imageFile) : (popup?.imageUrl || '');
            updatePreview();
        });
        modal.querySelector('#apVideo').addEventListener('change', (e) => {
            videoFile = e.target.files[0] || null;
            if (previewVideoUrl && previewVideoUrl.startsWith('blob:')) URL.revokeObjectURL(previewVideoUrl);
            previewVideoUrl = videoFile ? URL.createObjectURL(videoFile) : (popup?.videoUrl || '');
            updatePreview();
        });
        updatePreview();

        modal.querySelector('#saveAnnouncementPopupBtn').addEventListener('click', async () => {
            const from = modal.querySelector('#apFrom').value;
            const to = modal.querySelector('#apTo').value;
            if (!from || !to) { this.showToast('تاريخا البداية والنهاية مطلوبان', 'error'); return; }
            const actionType = actionTypeSelect.value;
            const targetId = modal.querySelector('#apTargetId').value.trim();
            if (['room', 'profile'].includes(actionType) && !targetId) {
                this.showToast('معرّف الهدف مطلوب لهذا النوع من الإجراءات', 'error'); return;
            }
            const basePayload = {
                shape: shapeSelect.value,
                title: modal.querySelector('#apTitle').value,
                text: modal.querySelector('#apText').value,
                buttonLabel: modal.querySelector('#apButtonLabel').value,
                audience: modal.querySelector('#apAudience').value,
                from, to,
                frequency: modal.querySelector('#apFrequency').value,
                priority: parseInt(modal.querySelector('#apPriority').value, 10) || 0,
                enabled: modal.querySelector('#apEnabled').checked
            };

            try {
                if (imageFile || videoFile) {
                    const formData = new FormData();
                    if (imageFile) formData.append('image', imageFile);
                    if (videoFile) formData.append('video', videoFile);
                    formData.append('action', JSON.stringify({ type: actionType, targetId: ['room', 'profile'].includes(actionType) ? targetId : '' }));
                    Object.entries(basePayload).forEach(([k, v]) => formData.append(k, typeof v === 'boolean' ? String(v) : v));
                    if (isEdit) await this.apiUpload('PUT', `/announcement-popups/${popup._id}`, formData);
                    else await this.apiUpload('POST', '/announcement-popups', formData);
                } else {
                    const payload = { ...basePayload, action: { type: actionType, targetId: ['room', 'profile'].includes(actionType) ? targetId : '' } };
                    if (isEdit) await this.api('PUT', `/announcement-popups/${popup._id}`, payload);
                    else await this.api('POST', '/announcement-popups', payload);
                }
                this.showToast('تم الحفظ بنجاح', 'success');
                modal.remove();
                this.loadAnnouncementPopups();
            } catch (error) { this.showToast(error.message, 'error'); }
        });
    }

    // ================= استوديو الإطارات =================
    // ✅ this.api() أعلاه JSON فقط (Content-Type: application/json ثابت) — رفع الملفات يحتاج
    // multipart/form-data (المتصفح يضبط الحد الفاصل boundary بنفسه، فلا Content-Type صريح هنا)
    async apiUpload(method, path, formData) {
        const response = await fetch(`/api/admin${path}`, {
            method, headers: { 'Authorization': `Bearer ${this.token}` }, body: formData
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            if (response.status === 401 || response.status === 403) {
                this.showToast('انتهت صلاحية الجلسة، يرجى تسجيل الدخول من جديد', 'error');
                setTimeout(() => this.logout(), 1500);
            }
            throw new Error(data.message || `خطأ (${response.status})`);
        }
        return data;
    }

    async loadFrames() {
        try {
            const data = await this.api('GET', '/frames');
            const c = document.getElementById('framesGridContainer');
            if (!data.frames || !data.frames.length) { c.innerHTML = '<div class="empty-state"><i class="fas fa-crown fa-2x"></i><p>لا توجد إطارات بعد</p></div>'; return; }

            // ✅ طلب صريح: staticUrl ثم assetUrl ثم احتياطي محايد — بطاقة بلا أي منهما من البداية
            // تُظهر شارة "بلا ملف" فوراً بلا انتظار فشل تحميل؛ بطاقة لها رابط لكن يفشل تحميله
            // فعلياً (ملف مفقود فعلاً رغم وجود رابط بالقاعدة) تُحرِّك نفس الشارة عبر معالج
            // 'error' العام أعلى الملف بعد استنفاد كل المحاولات
            c.innerHTML = data.frames.map(f => {
                const candidates = [f.staticUrl, f.assetUrl].filter(Boolean);
                const primaryUrl = candidates.shift();
                const chainAttr = candidates.length ? ` data-frame-thumb-chain="${escapeHtml(candidates.join('|'))}"` : '';
                return `
                <div class="stat-card ${f.isActive ? 'success' : 'danger'}" style="flex-direction:column;align-items:flex-start;" data-frame-card="${f._id}">
                    <div style="display:flex;align-items:center;gap:12px;width:100%;">
                        <img src="${escapeHtml(primaryUrl || FRAME_THUMB_PLACEHOLDER)}" data-frame-thumb="1"${chainAttr} style="width:50px;height:50px;object-fit:contain;background:#11131d;border-radius:8px;">
                        <div style="flex:1;min-width:0;">
                            <strong data-frame-name="1">${escapeHtml(f.name)}${!primaryUrl ? ' <span class="frame-no-asset-badge">بلا ملف</span>' : ''}</strong><br>
                            <span class="text-muted small">${f.prices.day1}/${f.prices.day3}/${f.prices.day7} كوينز (1/3/7 يوم)${f.adminOnly ? ' — أدمن فقط' : ''}</span>
                        </div>
                    </div>
                    <div style="display:flex;gap:6px;margin-top:12px;">
                        <button class="btn-action btn-edit" data-edit="${f._id}"><i class="fas fa-edit"></i></button>
                        <button class="btn-action btn-delete" data-delete="${f._id}" data-name="${escapeHtml(f.name)}"><i class="fas fa-trash"></i></button>
                    </div>
                </div>`;
            }).join('');

            c.querySelectorAll('[data-edit]').forEach(btn => btn.addEventListener('click', () => {
                const frame = data.frames.find(f => f._id === btn.dataset.edit);
                this.showFrameStudioModal(frame);
            }));
            c.querySelectorAll('[data-delete]').forEach(btn => btn.addEventListener('click', () =>
                this.confirmAction(`إلغاء تفعيل إطار "${btn.dataset.name}"؟ (حذف ناعم — يبقى سارياً لمن يرتديه حالياً)`, async () => {
                    await this.api('DELETE', `/frames/${btn.dataset.delete}`);
                    this.showToast('تم إلغاء تفعيل الإطار', 'success'); this.loadFrames();
                })
            ));
        } catch (error) { this.showToast(error.message, 'error'); }
    }

    async showFrameStudioModal(frame = null) {
        const isEdit = !!frame;
        const d = frame?.display || { frameScale: 1.45, avatarScale: 0.8, offsetX: 0, offsetY: 0, crownTop: 0.45 };
        const PLACEHOLDER_AVATAR = '/images/default-avatar.webp';
        // ✅ بكسل شفاف 1×1 — بديل src="" (قد يُفسَّره بعض المتصفحات كإعادة جلب الصفحة الحالية
        // كصورة) لإطار جديد بلا ملف مختار بعد/إطار قائم بلا assetUrl بعد (نادر)
        const TRANSPARENT_PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
        const previewFrameUrl = escapeHtml(frame?.assetUrl || TRANSPARENT_PIXEL);
        // ✅ طلب صريح: نفس المدى تماماً المفروض بـDISPLAY_BOUNDS بـframeController.js —
        // المنزلقات لا يمكنها إطلاقاً إرسال قيمة سيرفضها الخادم
        const sliders = [
            { key: 'frameScale', label: 'مقاس الإطار', min: 0.8, max: 2.4, step: 0.01, value: d.frameScale },
            { key: 'avatarScale', label: 'مقاس الصورة', min: 0.4, max: 1, step: 0.01, value: d.avatarScale },
            { key: 'offsetX', label: 'إزاحة X', min: -0.3, max: 0.3, step: 0.005, value: d.offsetX },
            { key: 'offsetY', label: 'إزاحة Y', min: -0.3, max: 0.3, step: 0.005, value: d.offsetY },
            { key: 'crownTop', label: 'ارتفاع التاج', min: 0.2, max: 1, step: 0.01, value: d.crownTop }
        ];
        const pct = (v) => `${Math.round(v * 100)}%`;

        // ✅ طلب صريح — صف "كل الإطارات": يحتاج قائمة كل الإطارات النشطة بقيمها المحفوظة قبل
        // رسم النافذة (كل عنصر يحمل قيمه الخاصة عبر متغيرات CSS على مستوى <figure> نفسه، لا
        // الحاوية المشتركة — فيبقى ثابتاً بصرياً بصرف النظر عن تحريك منزلقات الإطار قيد التعديل)
        let otherActiveFrames = [];
        try {
            const listRes = await this.api('GET', '/frames');
            otherActiveFrames = (listRes.frames || []).filter(f => f.isActive && (!isEdit || f._id !== frame._id));
        } catch { /* فشل الجلب غير قاتل — الصف يُعرض فارغاً بدل تعطيل الاستوديو كله */ }

        const modal = this.openModal(`
            <div class="modal-overlay active">
                <div class="modal-content" style="max-width:680px;">
                    <div class="modal-header"><h3>${isEdit ? 'تعديل إطار' : 'إطار جديد'}</h3><button class="modal-close"><i class="fas fa-times"></i></button></div>
                    <div class="modal-body">
                        <div class="frame-studio-row" id="frameStudioPreviewRow">
                            <div class="fs-preview-group fs-preview-group--realroom">
                                <!-- ✅ طلب صريح — "مضلِّلة سابقاً": هذا القسم الآن <iframe> حقيقية تحمّل
                                     صفحة منفصلة (frame-studio-preview.html) بورقة الأنماط الحقيقية
                                     للموقع (dist/style.css) وبنفس أصناف المقعد الحقيقية بالضبط
                                     (.voice-seats-flex/.voice-seat/.voice-seat-host-badge/.avatar) —
                                     لا رياضيات مُقلَّدة يدوياً هنا بعد اليوم. حاوية 375px ثابتة
                                     بداخلها (محاكاة هاتف حقيقي) تُحجَّم بصرياً (transform:scale) عبر
                                     fitFramePreviewFrame أدناه كي تلائم عرض النافذة المتاح -->
                                <div class="fs-realroom-scale-wrap" id="fsRealRoomWrap">
                                    <iframe src="/admin/frame-studio-preview.html" id="fsRealRoomFrame" class="fs-realroom-iframe" title="معاينة حقيقية للمقعد" scrolling="no"></iframe>
                                </div>
                            </div>
                            <div class="fs-preview-group">
                                <span class="fs-preview-group-label">كل الإطارات</span>
                                <div class="fs-allframes-row">
                                    <figure class="fs-allframes-item fs-allframes-item--live">
                                        <span class="avatar" style="--size:44px;">
                                            <img class="avatar__photo" src="${PLACEHOLDER_AVATAR}">
                                            <img class="avatar__frame fs-live-frame-img" src="${previewFrameUrl}">
                                        </span>
                                        <figcaption>قيد التعديل</figcaption>
                                    </figure>
                                    ${otherActiveFrames.map(f => `
                                        <figure class="fs-allframes-item" style="--frame-scale:${f.display.frameScale};--avatar-scale:${f.display.avatarScale};--frame-x:${f.display.offsetX};--frame-y:${f.display.offsetY};">
                                            <span class="avatar" style="--size:44px;">
                                                <img class="avatar__photo" src="${PLACEHOLDER_AVATAR}">
                                                <img class="avatar__frame" src="${escapeHtml(f.assetUrl || '')}">
                                            </span>
                                            <figcaption>${escapeHtml(f.name)}</figcaption>
                                        </figure>
                                    `).join('')}
                                </div>
                            </div>
                        </div>

                        <div class="frame-studio-dropzone" id="fsDropzone" style="margin:14px 0;">
                            <i class="fas fa-cloud-upload-alt fa-2x"></i>
                            <p style="margin:6px 0 0;">${isEdit ? 'اختر ملفاً لاستبدال أصل الإطار (اختياري)' : 'اختر ملف الإطار (webp/gif/png، ≤8MB)'}</p>
                            <input type="file" id="fsFileInput" accept="image/webp,image/gif,image/png" style="display:none;">
                        </div>

                        <div class="form-group"><label>الاسم *</label><input type="text" class="form-control" id="fsName" value="${escapeHtml(frame?.name || '')}"></div>
                        <div style="display:flex;gap:10px;">
                            <div class="form-group" style="flex:1;"><label>سعر يوم</label><input type="number" class="form-control" id="fsDay1" value="${frame?.prices?.day1 ?? 100}" min="0" max="10000000" step="1"></div>
                            <div class="form-group" style="flex:1;"><label>سعر 3 أيام</label><input type="number" class="form-control" id="fsDay3" value="${frame?.prices?.day3 ?? 250}" min="0" max="10000000" step="1"></div>
                            <div class="form-group" style="flex:1;"><label>سعر 7 أيام</label><input type="number" class="form-control" id="fsDay7" value="${frame?.prices?.day7 ?? 500}" min="0" max="10000000" step="1"></div>
                        </div>
                        <div class="form-group"><label><input type="checkbox" id="fsAdminOnly" ${frame?.adminOnly ? 'checked' : ''}> خاص بالأدمن فقط</label></div>
                        <div class="form-group"><label><input type="checkbox" id="fsIsActive" ${frame?.isActive !== false ? 'checked' : ''}> نشط (يظهر بالمتجر)</label></div>

                        <hr style="border-color:#2a2f45;">
                        ${sliders.map(s => `
                            <div class="frame-studio-slider-row">
                                <label>${s.label}</label>
                                <input type="range" id="fsSlider_${s.key}" min="${s.min}" max="${s.max}" step="${s.step}" value="${s.value}">
                                <output id="fsOutput_${s.key}">${s.value}</output>
                                <span class="frame-studio-slider-pct" id="fsPct_${s.key}">${pct(s.value)}</span>
                            </div>
                        `).join('')}
                    </div>
                    <div class="modal-footer frame-studio-footer">
                        <button class="btn btn-primary" id="saveFrameBtn">${isEdit ? 'حفظ التعديلات' : 'إنشاء الإطار'}</button>
                        <button class="btn btn-secondary" data-dismiss>إلغاء</button>
                    </div>
                </div>
            </div>
        `);

        const previewFrames = Array.from(modal.querySelectorAll('.fs-live-frame-img'));
        const applyPreviewVar = (prop, value) => {
            modal.querySelector('#frameStudioPreviewRow').style.setProperty(prop, value);
        };
        let liveObjectUrl = null; // ✅ object URL للملف الجديد المختار (لو وُجد) — يتجاوز previewFrameUrl الأصلي
        const realRoomFrame = modal.querySelector('#fsRealRoomFrame');
        let realRoomReady = false;
        // ✅ يدفع القيم الحيّة الخمس + رابط الإطار الحالي لصفحة المعاينة الحقيقية (iframe من
        // نفس الأصل — بلا postMessage، نداء دالتها المعروضة على window مباشرة)
        const pushLiveToRealRoom = () => {
            if (!realRoomReady || !realRoomFrame.contentWindow?.fsApplyLive) return;
            const liveUrl = liveObjectUrl || frame?.assetUrl || '';
            realRoomFrame.contentWindow.fsApplyLive({
                frameUrl: liveUrl,
                staticFrameUrl: liveObjectUrl || frame?.staticUrl || liveUrl,
                display: {
                    frameScale: parseFloat(modal.querySelector('#fsSlider_frameScale').value),
                    avatarScale: parseFloat(modal.querySelector('#fsSlider_avatarScale').value),
                    offsetX: parseFloat(modal.querySelector('#fsSlider_offsetX').value),
                    offsetY: parseFloat(modal.querySelector('#fsSlider_offsetY').value),
                    crownTop: parseFloat(modal.querySelector('#fsSlider_crownTop').value)
                }
            });
        };
        realRoomFrame.addEventListener('load', () => { realRoomReady = true; pushLiveToRealRoom(); });

        // ✅ طلب صريح: حاوية 375px الثابتة تُحجَّم بصرياً (transform:scale) كي تلائم عرض النافذة
        // المتاح فعلياً — لا تغيير بأي رياضيات حجم داخلياً، فقط تصغير/تكبير العرض النهائي على
        // الشاشة. يُعاد حسابه أيضاً عند تغيّر حجم النافذة (نادر بنافذة منبثقة، لكن رخيص ومأمون)
        const REALROOM_W = 375, REALROOM_H = 480;
        const realRoomWrap = modal.querySelector('#fsRealRoomWrap');
        const fitRealRoomFrame = () => {
            const available = realRoomWrap.parentElement.clientWidth;
            const scale = Math.min(1, available / REALROOM_W);
            realRoomFrame.style.transform = `scale(${scale})`;
            realRoomWrap.style.width = `${REALROOM_W * scale}px`;
            realRoomWrap.style.height = `${REALROOM_H * scale}px`;
        };
        fitRealRoomFrame();
        window.addEventListener('resize', fitRealRoomFrame);
        // ✅ تنظيف المستمع عند إغلاق النافذة — بلا هذا يبقى مُسجَّلاً على window حتى بعد إزالة
        // النافذة من DOM (modal.remove() لا يُزيل مستمعي window تلقائياً)، يتراكم مع كل فتح لاحق
        new MutationObserver((_, obs) => {
            if (!document.body.contains(modal)) { window.removeEventListener('resize', fitRealRoomFrame); obs.disconnect(); }
        }).observe(document.body, { childList: true });

        sliders.forEach(s => applyPreviewVar(`--${s.key === 'frameScale' ? 'frame-scale' : s.key === 'avatarScale' ? 'avatar-scale' : s.key === 'offsetX' ? 'frame-x' : s.key === 'offsetY' ? 'frame-y' : 'crown-top'}`, s.value));
        sliders.forEach(s => {
            const input = modal.querySelector(`#fsSlider_${s.key}`);
            const output = modal.querySelector(`#fsOutput_${s.key}`);
            const pctOutput = modal.querySelector(`#fsPct_${s.key}`);
            const cssVar = { frameScale: '--frame-scale', avatarScale: '--avatar-scale', offsetX: '--frame-x', offsetY: '--frame-y', crownTop: '--crown-top' }[s.key];
            input.addEventListener('input', () => {
                output.textContent = input.value;
                pctOutput.textContent = pct(parseFloat(input.value));
                applyPreviewVar(cssVar, input.value);
                pushLiveToRealRoom();
            });
        });

        const dropzone = modal.querySelector('#fsDropzone');
        const fileInput = modal.querySelector('#fsFileInput');
        let selectedFile = null;
        dropzone.addEventListener('click', () => fileInput.click());
        fileInput.addEventListener('change', () => {
            selectedFile = fileInput.files[0] || null;
            if (selectedFile) {
                dropzone.classList.add('has-file');
                dropzone.querySelector('p').textContent = `✅ ${selectedFile.name}`;
                liveObjectUrl = URL.createObjectURL(selectedFile);
                previewFrames.forEach(img => { img.src = liveObjectUrl; });
                pushLiveToRealRoom();
            }
        });

        modal.querySelector('#saveFrameBtn').addEventListener('click', async () => {
            const name = modal.querySelector('#fsName').value.trim();
            if (!name) { this.showToast('يرجى إدخال اسم الإطار', 'error'); return; }
            if (!isEdit && !selectedFile) { this.showToast('يرجى اختيار ملف الإطار', 'error'); return; }

            const formData = new FormData();
            if (selectedFile) formData.append('frameFile', selectedFile);
            formData.append('name', name);
            formData.append('day1', modal.querySelector('#fsDay1').value);
            formData.append('day3', modal.querySelector('#fsDay3').value);
            formData.append('day7', modal.querySelector('#fsDay7').value);
            formData.append('adminOnly', modal.querySelector('#fsAdminOnly').checked ? 'true' : 'false');
            formData.append('isActive', modal.querySelector('#fsIsActive').checked ? 'true' : 'false');
            sliders.forEach(s => formData.append(s.key, modal.querySelector(`#fsSlider_${s.key}`).value));

            try {
                if (isEdit) await this.apiUpload('PUT', `/frames/${frame._id}`, formData);
                else await this.apiUpload('POST', '/frames', formData);
                this.showToast('تم الحفظ بنجاح', 'success');
                modal.remove();
                this.loadFrames();
            } catch (error) { this.showToast(error.message, 'error'); }
        });
    }

    // ================= Music Library =================
    async loadMusicTracks(page = 1, q = '') {
        try {
            const query = q ? `&q=${encodeURIComponent(q)}` : '';
            const data = await this.api('GET', `/music-tracks?page=${page}${query}`);
            const c = document.getElementById('musicTracksListContainer');
            if (!data.tracks || !data.tracks.length) {
                c.innerHTML = '<div class="empty-state"><i class="fas fa-music fa-2x"></i><p>لا توجد أغاني بعد — راجع صفحة الاقتراحات لاقتراحات المضيفين</p></div>';
                this.renderPagination('musicTracksPagination', 0, 1, () => {});
                return;
            }
            c.innerHTML = `
                <table class="table table-hover">
                    <thead><tr><th>العنوان</th><th>الفنان</th><th>التصنيف</th><th>أُضيفت</th><th>الإجراءات</th></tr></thead>
                    <tbody>
                        ${data.tracks.map(t => `
                            <tr>
                                <td><strong>${escapeHtml(t.title)}</strong></td>
                                <td>${escapeHtml(t.artist || '-')}</td>
                                <td><span class="status-badge status-online">${escapeHtml(t.category || 'عام')}</span></td>
                                <td>${formatDate(t.createdAt)}</td>
                                <td>
                                    <button class="btn-action btn-view" data-preview="${t._id}" data-url="${escapeHtml(t.url)}" title="استماع"><i class="fas fa-play"></i></button>
                                    <button class="btn-action btn-delete" data-delete="${t._id}" data-title="${escapeHtml(t.title)}" title="حذف"><i class="fas fa-trash"></i></button>
                                </td>
                            </tr>
                        `).join('')}
                    </tbody>
                </table>
            `;
            c.querySelectorAll('[data-preview]').forEach(btn => btn.addEventListener('click', () => {
                window.open(btn.dataset.url, '_blank', 'noopener');
            }));
            c.querySelectorAll('[data-delete]').forEach(btn => btn.addEventListener('click', () =>
                this.confirmAction(`حذف أغنية "${btn.dataset.title}" من المكتبة المشتركة؟`, async () => {
                    await this.api('DELETE', `/music-tracks/${btn.dataset.delete}`);
                    this.showToast('تم حذف الأغنية', 'success'); this.loadMusicTracks(page, q);
                })
            ));
            this.renderPagination('musicTracksPagination', data.totalPages, data.currentPage, (p) => this.loadMusicTracks(p, q));
        } catch (error) { this.showToast(error.message, 'error'); }
    }

    showMusicTrackFormModal() {
        const modal = this.openModal(`
            <div class="modal-overlay active">
                <div class="modal-content" style="max-width:480px;">
                    <div class="modal-header"><h3>إضافة أغنية للمكتبة المشتركة</h3><button class="modal-close"><i class="fas fa-times"></i></button></div>
                    <div class="modal-body">
                        <div class="form-group"><label>العنوان *</label><input type="text" class="form-control" id="trackTitle"></div>
                        <div class="form-group"><label>الفنان</label><input type="text" class="form-control" id="trackArtist"></div>
                        <div class="form-group"><label>رابط ملف صوتي مباشر (mp3/…) *</label><input type="text" class="form-control" id="trackUrl" placeholder="https://..."></div>
                        <div class="form-group"><label>صورة الغلاف (اختياري)</label><input type="text" class="form-control" id="trackCover" placeholder="https://..."></div>
                        <div class="form-group"><label>التصنيف</label><input type="text" class="form-control" id="trackCategory" placeholder="عام" value="عام"></div>
                    </div>
                    <div class="modal-footer">
                        <button class="btn btn-secondary" data-dismiss>إلغاء</button>
                        <button class="btn btn-primary" id="saveTrackBtn">إضافة</button>
                    </div>
                </div>
            </div>
        `);
        modal.querySelector('#saveTrackBtn').addEventListener('click', async () => {
            const payload = {
                title: modal.querySelector('#trackTitle').value.trim(),
                artist: modal.querySelector('#trackArtist').value.trim(),
                url: modal.querySelector('#trackUrl').value.trim(),
                coverImage: modal.querySelector('#trackCover').value.trim() || null,
                category: modal.querySelector('#trackCategory').value.trim() || 'عام'
            };
            if (!payload.title || !payload.url) { this.showToast('العنوان والرابط مطلوبان', 'error'); return; }
            try {
                await this.api('POST', '/music-tracks', payload);
                this.showToast('تمت إضافة الأغنية', 'success');
                modal.remove();
                this.loadMusicTracks(1);
            } catch (error) { this.showToast(error.message, 'error'); }
        });
    }

    // ================= Suggestions =================
    async loadSuggestions() {
        const status = document.getElementById('suggestionsStatusFilter')?.value || 'pending';
        const type = document.getElementById('suggestionsTypeFilter')?.value || 'all';
        try {
            const data = await this.api('GET', `/suggestions?status=${status}&type=${type}`);
            const c = document.getElementById('suggestionsListContainer');
            if (!data.suggestions.length) { c.innerHTML = '<div class="empty-state"><i class="fas fa-lightbulb fa-2x"></i><p>لا توجد اقتراحات حالياً</p></div>'; return; }

            c.innerHTML = data.suggestions.map(s => `
                <div class="activity-item ${s.status === 'pending' ? 'warning' : 'info'}">
                    <div class="activity-icon"><i class="fas ${s.type === 'song' ? 'fa-music' : 'fa-comment-dots'}"></i></div>
                    <div class="activity-content">
                        <div class="title">${escapeHtml(s.submittedBy?.username || 'محذوف')} —
                            <span class="status-badge ${s.type === 'song' ? 'status-pending' : 'status-online'}">${s.type === 'song' ? 'اقتراح أغنية' : 'ملاحظة عامة'}</span>
                            ${s.status !== 'pending' ? `<span class="status-badge ${s.status === 'dismissed' ? 'status-banned' : 'status-completed'}">${s.status === 'dismissed' ? 'مرفوض' : 'تمت المراجعة'}</span>` : ''}
                        </div>
                        <div class="description">
                            ${s.type === 'song'
                                ? `<strong>${escapeHtml(s.songTitle)}</strong>${s.songArtist ? ` — ${escapeHtml(s.songArtist)}` : ''}${s.songUrl ? ` — <a href="${escapeHtml(s.songUrl)}" target="_blank" rel="noopener">رابط مرجعي</a>` : ''}`
                                : escapeHtml(s.message)}
                        </div>
                        ${s.adminNote ? `<div class="description small text-muted">ملاحظتك: ${escapeHtml(s.adminNote)}</div>` : ''}
                        <div class="activity-time">${formatDate(s.createdAt)}</div>
                    </div>
                    ${s.status === 'pending' ? `
                        <div style="display:flex;gap:6px;">
                            ${s.type === 'song' ? `<button class="btn-action btn-view" data-add-track="${s._id}" data-title="${escapeHtml(s.songTitle)}" data-artist="${escapeHtml(s.songArtist || '')}" title="إضافة للمكتبة"><i class="fas fa-plus"></i></button>` : ''}
                            <button class="btn-action btn-edit" data-review="${s._id}" title="تمت المراجعة"><i class="fas fa-check"></i></button>
                            <button class="btn-action btn-delete" data-dismiss-sug="${s._id}" title="رفض"><i class="fas fa-times"></i></button>
                        </div>
                    ` : ''}
                </div>
            `).join('');

            c.querySelectorAll('[data-add-track]').forEach(btn => btn.addEventListener('click', () => {
                this.showMusicTrackFormModal();
                // ✅ تعبئة مسبقة من الاقتراح لتوفير وقت النسخ اليدوي
                setTimeout(() => {
                    const titleInput = document.getElementById('trackTitle');
                    const artistInput = document.getElementById('trackArtist');
                    if (titleInput) titleInput.value = btn.dataset.title;
                    if (artistInput) artistInput.value = btn.dataset.artist;
                }, 0);
            }));
            c.querySelectorAll('[data-review]').forEach(btn => btn.addEventListener('click', () => this.resolveSuggestion(btn.dataset.review, 'reviewed')));
            c.querySelectorAll('[data-dismiss-sug]').forEach(btn => btn.addEventListener('click', () =>
                this.confirmAction('رفض هذا الاقتراح؟', () => this.resolveSuggestion(btn.dataset.dismissSug, 'dismissed'), false)
            ));
        } catch (error) { this.showToast(error.message, 'error'); }
    }

    async resolveSuggestion(suggestionId, status) {
        try {
            await this.api('POST', `/suggestions/${suggestionId}/resolve`, { status });
            this.showToast('تم تحديث الاقتراح', 'success');
            this.loadSuggestions();
        } catch (error) { this.showToast(error.message, 'error'); }
    }

    // ================= Reports =================
        async loadReports() {
        const status = document.getElementById('reportsStatusFilter')?.value || 'pending';
        try {
            const data = await this.api('GET', `/reports?status=${status}`);
            const c = document.getElementById('reportsListContainer');
            if (!data.reports.length) { c.innerHTML = '<div class="empty-state"><i class="fas fa-flag fa-2x"></i><p>لا توجد بلاغات حالياً — تصل تلقائياً عند ضغط المستخدمين على زر الإبلاغ (⚠️) في الدردشة أو الملف الشخصي</p></div>'; return; }

            const priorityBadge = { low: 'status-online', medium: 'status-pending', high: 'status-banned', critical: 'status-banned' };

            c.innerHTML = data.reports.map(r => `
                <div class="activity-item ${r.priority === 'high' || r.priority === 'critical' ? 'danger' : 'warning'}">
                    <div class="activity-icon"><i class="fas fa-flag"></i></div>
                    <div class="activity-content">
                        <div class="title">${escapeHtml(r.reporter?.username || 'محذوف')} أبلغ عن ${escapeHtml(r.reportedUser?.username || 'محذوف')}
                            <span class="status-badge ${priorityBadge[r.priority] || 'status-pending'}">${r.priority}</span>
                            ${r.reportedUser?.isBanned ? '<span class="status-badge status-banned">محظور بالفعل</span>' : ''}
                        </div>
                        <div class="description">${this.reasonText(r.reason)} ${r.details ? '— ' + escapeHtml(r.details) : ''}</div>
                        <div class="activity-time">${formatDate(r.createdAt)}</div>
                    </div>
                    <div style="display:flex;gap:6px;">
                        <button class="btn-action btn-view" data-investigate="${r._id}" title="تحقيق ومراجعة كاملة"><i class="fas fa-search"></i></button>
                    </div>
                </div>
            `).join('');

            c.querySelectorAll('[data-investigate]').forEach(btn => btn.addEventListener('click', () => {
                const report = data.reports.find(r => r._id === btn.dataset.investigate);
                this.showInvestigationModal(report);
            }));
        } catch (error) { this.showToast(error.message, 'error'); }
    }

    reasonText(reason) {
        const m = { harassment: 'مضايقة/تحرش', spam: 'رسائل مزعجة', inappropriate_content: 'محتوى غير لائق', fraud: 'احتيال', fake_account: 'حساب مزيف', cheating: 'غش/تلاعب', payment_issue: 'مشكلة دفع', other: 'أخرى' };
        return m[reason] || reason;
    }

    async showInvestigationModal(report) {
        try {
            const data = await this.api('GET', `/investigate/${report.reportedUser._id}`);
            const { targetUser, chats, relatedReports } = data;

            const modal = this.openModal(`
                <div class="modal-overlay active">
                    <div class="modal-content" style="max-width:1100px;">
                        <div class="modal-header">
                            <h3><i class="fas fa-user-secret"></i> تحقيق ومراجعة: ${escapeHtml(targetUser.username)}</h3>
                            <button class="modal-close"><i class="fas fa-times"></i></button>
                        </div>
                        <div class="modal-body" style="padding:0;">
                            <div style="display:grid; grid-template-columns: 280px 1fr;">
                                <div style="border-left:1px solid #eee; padding:16px; overflow-y:auto; max-height:600px;">
                                    <div class="mb-3" style="padding:10px;background:#fff3cd;border-radius:8px;">
                                        <strong>البلاغ الحالي</strong>
                                        <p class="small mb-1">السبب: ${this.reasonText(report.reason)}</p>
                                        <p class="small mb-1">${escapeHtml(report.details || '')}</p>
                                        ${report.evidence && report.evidence.length ? `<a href="${report.evidence[0]}" target="_blank"><img src="${report.evidence[0]}" style="max-width:100%;border-radius:6px;margin-top:6px;"></a>` : ''}
                                    </div>
                                    ${relatedReports.length > 1 ? `<p class="small text-muted mb-2"><i class="fas fa-history"></i> بلاغات سابقة عن هذا المستخدم: ${relatedReports.length}</p>` : ''}
                                    <hr>
                                    <p class="small text-muted mb-2">محادثاته الخاصة (${chats.length})</p>
                                    <div id="investigation-chat-tabs"></div>
                                </div>
                                <div id="investigation-chat-viewer" style="padding:16px; overflow-y:auto; max-height:600px; background:#f9fafb;">
                                    <p class="text-center text-muted py-5">اختر محادثة من القائمة لعرضها</p>
                                </div>
                            </div>
                        </div>
                        <div class="modal-footer">
                            <button class="btn btn-secondary" data-dismiss>إغلاق</button>
                            <button class="btn btn-outline-warning" id="inv-warn-btn">تحذير</button>
                            <button class="btn btn-outline-danger" id="inv-tempban-btn">حظر 3 أيام</button>
                            <button class="btn btn-danger" id="inv-permban-btn">حظر دائم</button>
                            <button class="btn btn-outline-secondary" id="inv-dismiss-btn">رفض البلاغ</button>
                        </div>
                    </div>
                </div>
            `);

                        const tabsContainer = modal.querySelector('#investigation-chat-tabs');
            const viewer = modal.querySelector('#investigation-chat-viewer');

            const renderMsgBubble = (m, isTarget) => {
                let contentHtml = '';
                if (m.type === 'image') contentHtml = `<a href="${m.content}" target="_blank"><img src="${m.content}" style="max-width:200px;border-radius:8px;"></a>`;
                else if (!m.type || m.type === 'text') contentHtml = escapeHtml(m.content);
                else contentHtml = `<em>[${m.type}]</em>`;
                return `
                    <div class="mb-2" style="display:flex; ${isTarget ? 'justify-content:flex-end' : ''};">
                        <div style="max-width:70%; background:${isTarget ? '#fee2e2' : '#e0f2fe'}; padding:8px 12px; border-radius:10px;">
                            <div class="small fw-bold">${escapeHtml(m.sender?.username || '-')}</div>
                            <div class="small">${contentHtml}</div>
                            <div class="small text-muted">${formatDate(m.createdAt)}</div>
                        </div>
                    </div>
                `;
            };

            let tabsHTML = '';
            // ✅ تبويب الشات العام (يظهر أولاً إن وُجدت رسائل عامة)
            if (data.publicMessages && data.publicMessages.length) {
                tabsHTML += `<button class="btn btn-sm w-100 mb-1 text-start inv-chat-tab" data-public="1" style="background:#fef3c7;border:1px solid #fbbf24;">
                    <i class="fas fa-globe"></i> آخر ${data.publicMessages.length} رسائل بالشات العام
                </button>`;
            }
            if (chats.length === 0 && (!data.publicMessages || !data.publicMessages.length)) {
                tabsContainer.innerHTML = '<p class="small text-muted">لا توجد أي محادثات لهذا المستخدم</p>';
            } else {
                tabsHTML += chats.map((c, i) => `
                    <button class="btn btn-sm w-100 mb-1 text-start inv-chat-tab" data-index="${i}" style="background:#f1f5f9;border:1px solid #e2e8f0;">
                        <i class="fas fa-comment-dots"></i> ${escapeHtml(c.otherParticipant?.username || 'مستخدم محذوف')}
                    </button>
                `).join('');
                tabsContainer.innerHTML = tabsHTML;

                tabsContainer.querySelectorAll('.inv-chat-tab[data-public]').forEach(btn => {
                    btn.addEventListener('click', () => {
                        viewer.innerHTML = data.publicMessages.map(m => renderMsgBubble(m, m.sender?._id === targetUser._id)).join('')
                            || '<p class="text-center text-muted">لا توجد رسائل</p>';
                    });
                });
                tabsContainer.querySelectorAll('.inv-chat-tab[data-index]').forEach(btn => {
                    btn.addEventListener('click', () => {
                        const chat = chats[btn.dataset.index];
                        viewer.innerHTML = chat.messages.map(m => renderMsgBubble(m, m.sender?._id === targetUser._id)).join('')
                            || '<p class="text-center text-muted">لا توجد رسائل</p>';
                    });
                });
                tabsContainer.querySelector('.inv-chat-tab')?.click();
            }

            const resolveAndClose = async (action, notes, duration) => {
                try {
                    await this.api('POST', `/reports/${report._id}/resolve`, { status: 'resolved', action, notes, duration });
                    this.showToast('تم اتخاذ الإجراء بنجاح', 'success');
                    modal.remove();
                    this.loadReports();
                } catch (error) { this.showToast(error.message, 'error'); }
            };

            modal.querySelector('#inv-warn-btn').addEventListener('click', () => {
                this.promptModal('تحذير المستخدم', 'نص التحذير...', (notes) => resolveAndClose('warning', notes), { confirmText: 'إرسال تحذير' });
            });
            modal.querySelector('#inv-tempban-btn').addEventListener('click', () => {
                this.promptModal('حظر مؤقت 3 أيام', 'سبب الحظر...', (notes) => { if (notes) resolveAndClose('ban', notes, 3); }, { confirmText: 'حظر 3 أيام', danger: true });
            });
            modal.querySelector('#inv-permban-btn').addEventListener('click', () => {
                this.promptModal('حظر دائم', 'سبب الحظر...', (notes) => { if (notes) resolveAndClose('ban', notes, null); }, { confirmText: 'حظر دائم', danger: true });
            });
            modal.querySelector('#inv-dismiss-btn').addEventListener('click', () => {
                this.confirmAction('رفض هذا البلاغ (اعتباره غير صحيح)؟', () => resolveAndClose('no_action', 'تم رفض البلاغ بعد المراجعة'), false);
            });
        } catch (error) { this.showToast(error.message, 'error'); }
    }

        async loadSupportTickets() {
        const status = document.getElementById('supportStatusFilter')?.value || 'pending';
        const type = document.getElementById('supportTypeFilter')?.value || 'all';
        try {
            const data = await this.api('GET', `/support-tickets?status=${status}&type=${type}`);
            const c = document.getElementById('supportTicketsContainer');
            if (!data.tickets.length) { c.innerHTML = '<div class="empty-state"><i class="fas fa-inbox fa-2x"></i><p>لا توجد تذاكر</p></div>'; return; }

            const typeText = { ban_appeal: 'استئناف حظر', payment_issue: 'مشكلة دفع', gift_issue: 'مشكلة هدايا', redemption_issue: 'مشكلة استبدال', frame_issue: 'مشكلة إطارات', general: 'عام' };

            c.innerHTML = data.tickets.map(t => `
                <div class="activity-item ${t.type === 'ban_appeal' ? 'danger' : 'info'}">
                    <div class="activity-icon"><i class="fas ${t.type === 'ban_appeal' ? 'fa-user-lock' : 'fa-life-ring'}"></i></div>
                    <div class="activity-content">
                        <div class="title">${escapeHtml(t.user?.username || 'محذوف')} — <span class="status-badge status-pending">${typeText[t.type] || t.type}</span></div>
                        <div class="description"><strong>${escapeHtml(t.subject)}</strong>: ${escapeHtml(t.message)}</div>
                        <div class="activity-time">${formatDate(t.createdAt)}</div>
                    </div>
                    ${t.status !== 'resolved' ? `<button class="btn-action btn-view" data-reply="${t._id}" title="رد وحل"><i class="fas fa-reply"></i></button>` : '<span class="status-badge status-completed">تم الحل</span>'}
                </div>
            `).join('');

            c.querySelectorAll('[data-reply]').forEach(btn => btn.addEventListener('click', () => {
                const ticket = data.tickets.find(t => t._id === btn.dataset.reply);
                this.showTicketReplyModal(ticket);
            }));
        } catch (error) { this.showToast(error.message, 'error'); }
    }

    showTicketReplyModal(ticket) {
        const isBanAppeal = ticket.type === 'ban_appeal';
        const modal = this.openModal(`
            <div class="modal-overlay active">
                <div class="modal-content" style="max-width:500px;">
                    <div class="modal-header"><h3>الرد على: ${escapeHtml(ticket.subject)}</h3><button class="modal-close"><i class="fas fa-times"></i></button></div>
                    <div class="modal-body">
                        <p class="small text-muted mb-2">${escapeHtml(ticket.message)}</p>
                        ${ticket.contextData?.banReason ? `<p class="small">سبب الحظر الأصلي: ${escapeHtml(ticket.contextData.banReason)}</p>` : ''}
                        <div class="form-group"><label>ردك</label><textarea class="form-control" id="ticketReplyInput" rows="3"></textarea></div>
                        ${isBanAppeal ? `<div class="form-group"><label><input type="checkbox" id="ticketUnbanCheck"> فك الحظر عن هذا المستخدم فوراً</label></div>` : ''}
                    </div>
                    <div class="modal-footer">
                        <button class="btn btn-secondary" data-dismiss>إلغاء</button>
                        <button class="btn btn-primary" id="sendTicketReplyBtn">إرسال وحل التذكرة</button>
                    </div>
                </div>
            </div>
        `);
        modal.querySelector('#sendTicketReplyBtn').addEventListener('click', async () => {
            try {
                await this.api('POST', `/support-tickets/${ticket._id}/resolve`, {
                    status: 'resolved',
                    adminReply: modal.querySelector('#ticketReplyInput').value.trim(),
                    unbanUser: isBanAppeal ? modal.querySelector('#ticketUnbanCheck')?.checked : false
                });
                this.showToast('تم الرد وحل التذكرة', 'success');
                modal.remove();
                this.loadSupportTickets();
            } catch (error) { this.showToast(error.message, 'error'); }
        });
    }

    // ================= Logs =================
        async loadLogs(page = 1) {
        const severity = document.getElementById('logsSeverityFilter')?.value || '';
        try {
            const data = await this.api('GET', `/logs?page=${page}&limit=50${severity ? '&severity=' + severity : ''}`);
            const c = document.getElementById('logsListContainer');
            if (!data.logs || !data.logs.length) { c.innerHTML = '<div class="empty-state"><i class="fas fa-history fa-2x"></i><p>لا توجد سجلات</p></div>'; this.renderPagination('logsPagination', 0, 1, () => {}); return; }

            c.innerHTML = `<table class="table table-hover"><thead><tr><th>المدير</th><th>الإجراء</th><th>الهدف</th><th>الخطورة</th><th>التاريخ</th><th>تفاصيل</th></tr></thead><tbody>
                ${data.logs.map((log, i) => `
                    <tr>
                        <td>${escapeHtml(log.admin?.username || '-')}</td>
                        <td>${this.actionText(log.action)}</td>
                        <td>${escapeHtml(log.targetUser?.username || '-')}</td>
                        <td><span class="status-badge ${log.severity === 'critical' || log.severity === 'error' ? 'status-banned' : log.severity === 'warning' ? 'status-pending' : 'status-online'}">${log.severity}</span></td>
                        <td>${formatDate(log.createdAt)}</td>
                        <td><button class="btn-action btn-view" data-log-details="${i}"><i class="fas fa-eye"></i></button></td>
                    </tr>
                `).join('')}
            </tbody></table>`;

            c.querySelectorAll('[data-log-details]').forEach(btn => btn.addEventListener('click', () => {
                this.showLogDetailsModal(data.logs[btn.dataset.logDetails]);
            }));

            this.renderPagination('logsPagination', data.totalPages, data.currentPage, (p) => this.loadLogs(p));
        } catch (error) { this.showToast(error.message, 'error'); }
    }

    showLogDetailsModal(log) {
        this.openModal(`
            <div class="modal-overlay active">
                <div class="modal-content" style="max-width:600px;">
                    <div class="modal-header"><h3><i class="fas fa-file-alt"></i> تفاصيل الحدث</h3><button class="modal-close"><i class="fas fa-times"></i></button></div>
                    <div class="modal-body">
                        <table class="table table-sm">
                            <tr><th>المدير</th><td>${escapeHtml(log.admin?.username || '-')}</td></tr>
                            <tr><th>الإجراء</th><td>${this.actionText(log.action)}</td></tr>
                            <tr><th>الهدف</th><td>${escapeHtml(log.targetUser?.username || '-')}</td></tr>
                            <tr><th>الخطورة</th><td>${log.severity}</td></tr>
                            <tr><th>عنوان IP</th><td>${escapeHtml(log.ipAddress || '-')}</td></tr>
                            <tr><th>التاريخ</th><td>${formatDate(log.createdAt)}</td></tr>
                        </table>
                        <p class="small text-muted mb-1">البيانات الكاملة:</p>
                        <pre style="background:#f5f5f5;padding:12px;border-radius:8px;font-size:0.8rem;max-height:250px;overflow:auto;direction:ltr;text-align:left;">${escapeHtml(JSON.stringify(log.details || {}, null, 2))}</pre>
                    </div>
                </div>
            </div>
        `);
    }

    // ================= Client Errors (أخطاء يواجهها المستخدمون بالواجهة) =================
    async loadClientErrors(page = 1, search) {
        try {
            const q = search !== undefined ? search : (document.getElementById('clientErrorsSearch')?.value || '');
            const data = await this.api('GET', `/client-errors?page=${page}&limit=50${q ? '&q=' + encodeURIComponent(q) : ''}`);
            const c = document.getElementById('clientErrorsListContainer');
            if (!data.errors || !data.errors.length) { c.innerHTML = '<div class="empty-state"><i class="fas fa-bug fa-2x"></i><p>لا توجد أخطاء مسجّلة</p></div>'; this.renderPagination('clientErrorsPagination', 0, 1, () => {}); return; }

            c.innerHTML = `<table class="table table-hover"><thead><tr><th>المستخدم</th><th>الرسالة</th><th>السياق</th><th>الرابط</th><th>التاريخ</th><th>تفاصيل</th></tr></thead><tbody>
                ${data.errors.map((err, i) => `
                    <tr>
                        <td>${escapeHtml(err.username || 'غير مسجَّل')}</td>
                        <td>${escapeHtml((err.message || '').slice(0, 80))}</td>
                        <td><span class="status-badge status-pending">${escapeHtml(err.context || '-')}</span></td>
                        <td style="max-width:200px;overflow:hidden;text-overflow:ellipsis;direction:ltr;text-align:left;">${escapeHtml(err.url || '-')}</td>
                        <td>${formatDate(err.createdAt)}</td>
                        <td><button class="btn-action btn-view" data-client-error-details="${i}"><i class="fas fa-eye"></i></button></td>
                    </tr>
                `).join('')}
            </tbody></table>`;

            c.querySelectorAll('[data-client-error-details]').forEach(btn => btn.addEventListener('click', () => {
                this.showClientErrorDetailsModal(data.errors[btn.dataset.clientErrorDetails]);
            }));

            this.renderPagination('clientErrorsPagination', data.totalPages, data.currentPage, (p) => this.loadClientErrors(p, q));
        } catch (error) { this.showToast(error.message, 'error'); }
    }

    async loadClientCompat() {
        try {
            const data = await this.api('GET', '/client-compat');
            document.getElementById('compatTotalCount').textContent = data.total || 0;

            const FEATURE_LABELS = {
                containerQueries: 'استعلامات الحاوية (container queries)',
                hasSelector: 'محدّد :has()',
                aspectRatio: 'aspect-ratio',
                webSocket: 'WebSocket',
                webRTC: 'WebRTC',
                optionalChaining: 'الربط الاختياري (?.)'
            };

            const CATEGORY_LABELS = { 'in-app': 'متصفح تطبيق مدمج / WebRTC فقط ناقصة', legacy: 'متصفح قديم فعلياً' };
            const cc = document.getElementById('compatByCategoryContainer');
            cc.innerHTML = !data.byCategory || !data.byCategory.length
                ? '<div class="empty-state"><i class="fas fa-check-circle fa-2x"></i><p>لا بيانات مسجَّلة</p></div>'
                : `<table class="table table-hover"><thead><tr><th>الفئة</th><th>العدد</th></tr></thead><tbody>
                    ${data.byCategory.map(c => `
                        <tr><td>${escapeHtml(CATEGORY_LABELS[c.category] || c.category)}</td><td>${c.count}</td></tr>
                    `).join('')}
                </tbody></table>`;

            const bc = document.getElementById('compatByBrowserContainer');
            bc.innerHTML = !data.byBrowser || !data.byBrowser.length
                ? '<div class="empty-state"><i class="fas fa-check-circle fa-2x"></i><p>لا زيارات بمتصفح غير مدعوم مسجَّلة</p></div>'
                : `<table class="table table-hover"><thead><tr><th>المتصفح</th><th>الإصدار</th><th>العدد</th><th>آخر ظهور</th></tr></thead><tbody>
                    ${data.byBrowser.map(b => `
                        <tr>
                            <td>${escapeHtml(b.uaFamily || 'غير معروف')}</td>
                            <td>${escapeHtml(b.uaVersion || '-')}</td>
                            <td>${b.count}</td>
                            <td>${formatDate(b.lastSeen)}</td>
                        </tr>
                    `).join('')}
                </tbody></table>`;

            const fc = document.getElementById('compatByFeatureContainer');
            fc.innerHTML = !data.byFeature || !data.byFeature.length
                ? '<div class="empty-state"><i class="fas fa-check-circle fa-2x"></i><p>لا ميزات ناقصة مسجَّلة</p></div>'
                : `<table class="table table-hover"><thead><tr><th>الميزة</th><th>العدد</th></tr></thead><tbody>
                    ${data.byFeature.map(f => `
                        <tr><td>${escapeHtml(FEATURE_LABELS[f.feature] || f.feature)}</td><td>${f.count}</td></tr>
                    `).join('')}
                </tbody></table>`;
        } catch (error) { this.showToast(error.message, 'error'); }
    }

    // ================= System Health (chore/dependency-health) =================
    async loadSystemHealth() {
        this.loadWalletHealth();
        try {
            const data = await this.api('GET', '/system-health');

            document.getElementById('systemHealthLastCheck').textContent =
                `آخر فحص: ${data.lastCheckAt ? formatDate(data.lastCheckAt) : 'لم يُفحص بعد'}`;

            const sc = data.severityCounts || {};
            document.getElementById('shCriticalCount').textContent = sc.critical || 0;
            document.getElementById('shHighCount').textContent = sc.high || 0;
            document.getElementById('shModerateCount').textContent = sc.moderate || 0;
            document.getElementById('shLowCount').textContent = (sc.low || 0) + (sc.info || 0);

            document.getElementById('shLegacyCount').textContent = data.clientCompat?.legacy || 0;
            document.getElementById('shInAppCount').textContent = data.clientCompat?.inApp || 0;

            const SEVERITY_LABELS = { critical: 'حرجة', high: 'عالية', moderate: 'متوسطة', low: 'منخفضة', info: 'معلوماتية' };
            const vc = document.getElementById('systemHealthVulnsContainer');
            vc.innerHTML = !data.vulnerabilities || !data.vulnerabilities.length
                ? '<div class="empty-state"><i class="fas fa-shield-halved fa-2x"></i><p>لا ثغرات مرصودة</p></div>'
                : `<table class="table table-hover"><thead><tr><th>الحزمة</th><th>الخطورة</th><th>الوصف</th></tr></thead><tbody>
                    ${data.vulnerabilities.map(v => `
                        <tr${v.severity === 'critical' || v.severity === 'high' ? ' class="text-danger fw-bold"' : ''}>
                            <td style="direction:ltr;text-align:left;">${escapeHtml(v.package)}</td>
                            <td>${escapeHtml(SEVERITY_LABELS[v.severity] || v.severity || '-')}</td>
                            <td>${/^https:\/\//i.test(v.advisoryUrl || '')
                                ? `<a href="${escapeHtml(v.advisoryUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(v.advisoryTitle || v.advisoryUrl)}</a>`
                                : escapeHtml(v.advisoryTitle || '-')}</td>
                        </tr>
                    `).join('')}
                </tbody></table>`;

            const oc = document.getElementById('systemHealthOutdatedContainer');
            oc.innerHTML = !data.outdated || !data.outdated.length
                ? '<div class="empty-state"><i class="fas fa-check-circle fa-2x"></i><p>كل الحزم محدَّثة</p></div>'
                : `<table class="table table-hover"><thead><tr><th>الحزمة</th><th>الحالية</th><th>المطلوبة</th><th>الأحدث</th><th></th></tr></thead><tbody>
                    ${data.outdated.map(o => `
                        <tr>
                            <td style="direction:ltr;text-align:left;">${escapeHtml(o.package)}</td>
                            <td style="direction:ltr;text-align:left;">${escapeHtml(o.current)}</td>
                            <td style="direction:ltr;text-align:left;">${escapeHtml(o.wanted)}</td>
                            <td style="direction:ltr;text-align:left;">${escapeHtml(o.latest)}</td>
                            <td>${o.isMajorUpdate ? '<span class="badge bg-warning text-dark">يحتاج مراجعة</span>' : ''}</td>
                        </tr>
                    `).join('')}
                </tbody></table>`;

            const ec = document.getElementById('systemHealthErrorsContainer');
            ec.innerHTML = !data.errors || !data.errors.length ? '' : data.errors.map(e => `
                <div class="alert alert-danger"><i class="fas fa-triangle-exclamation"></i> فشل فحص ${escapeHtml(e.source || '')}: ${escapeHtml(e.message || '')}</div>
            `).join('');
        } catch (error) { this.showToast(error.message, 'error'); }
    }

    async runSystemHealthCheckNow() {
        const btn = document.getElementById('systemHealthCheckNowBtn');
        if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> جارٍ الفحص...'; }
        try {
            await this.api('POST', '/system-health/check-now');
            this.showToast('تم تنفيذ الفحص بنجاح', 'success');
            await this.loadSystemHealth();
        } catch (error) {
            this.showToast(error.message, 'error');
        } finally {
            if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fas fa-rotate"></i> فحص الآن'; }
        }
    }

    async loadWalletHealth() {
        try {
            const data = await this.api('GET', '/wallet-health');

            document.getElementById('walletHealthLastCheck').textContent =
                `آخر فحص: ${data.lastCheckAt ? formatDate(data.lastCheckAt) : 'لم يُفحص بعد'}`;
            document.getElementById('whUsersChecked').textContent = data.usersChecked || 0;
            document.getElementById('whMismatchCount').textContent = data.mismatchCount || 0;
            document.getElementById('whLiability').textContent = `$${(data.liabilityUsd || 0).toFixed(2)}`;
            document.getElementById('whCashReceived').textContent = `$${(data.cashReceivedUsd || 0).toFixed(2)}`;

            const mc = document.getElementById('walletHealthMismatchesContainer');
            mc.innerHTML = !data.mismatches || !data.mismatches.length
                ? '<div class="empty-state"><i class="fas fa-circle-check fa-2x"></i><p>لا تعارضات — كل الأرصدة تطابق دفتر الأستاذ</p></div>'
                : `<table class="table table-hover"><thead><tr><th>المستخدم</th><th>المحفظة</th><th>دفتر الأستاذ</th><th>الرصيد المخزَّن</th><th>الفرق</th></tr></thead><tbody>
                    ${data.mismatches.map(m => `
                        <tr class="text-danger fw-bold">
                            <td>${escapeHtml(m.user ? (m.user.username || m.user.id) : 'غير معروف')}</td>
                            <td style="direction:ltr;text-align:left;">${escapeHtml(m.wallet)}</td>
                            <td>${m.ledgerSum}</td>
                            <td>${m.cachedBalance}</td>
                            <td>${m.diff > 0 ? '+' : ''}${m.diff}</td>
                        </tr>
                    `).join('')}
                </tbody></table>`;
        } catch (error) { this.showToast(error.message, 'error'); }
    }

    async runWalletHealthCheckNow() {
        const btn = document.getElementById('walletHealthCheckNowBtn');
        if (btn) { btn.disabled = true; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> جارٍ الفحص...'; }
        try {
            await this.api('POST', '/wallet-health/check-now');
            this.showToast('تم تنفيذ الفحص بنجاح', 'success');
            await this.loadWalletHealth();
        } catch (error) {
            this.showToast(error.message, 'error');
        } finally {
            if (btn) { btn.disabled = false; btn.innerHTML = '<i class="fas fa-rotate"></i> فحص الآن'; }
        }
    }

    showClientErrorDetailsModal(err) {
        this.openModal(`
            <div class="modal-overlay active">
                <div class="modal-content" style="max-width:600px;">
                    <div class="modal-header"><h3><i class="fas fa-bug"></i> تفاصيل الخطأ</h3><button class="modal-close"><i class="fas fa-times"></i></button></div>
                    <div class="modal-body">
                        <table class="table table-sm">
                            <tr><th>المستخدم</th><td>${escapeHtml(err.username || 'غير مسجَّل')}</td></tr>
                            <tr><th>السياق</th><td>${escapeHtml(err.context || '-')}</td></tr>
                            <tr><th>الرابط</th><td style="direction:ltr;text-align:left;">${escapeHtml(err.url || '-')}</td></tr>
                            <tr><th>المتصفح</th><td style="direction:ltr;text-align:left;">${escapeHtml(err.userAgent || '-')}</td></tr>
                            <tr><th>التاريخ</th><td>${formatDate(err.createdAt)}</td></tr>
                        </table>
                        <p class="small text-muted mb-1">الرسالة الكاملة:</p>
                        <pre style="background:#f5f5f5;padding:12px;border-radius:8px;font-size:0.8rem;max-height:120px;overflow:auto;white-space:pre-wrap;">${escapeHtml(err.message || '-')}</pre>
                        ${err.stack ? `<p class="small text-muted mb-1">تتبّع الخطأ (Stack):</p>
                        <pre style="background:#f5f5f5;padding:12px;border-radius:8px;font-size:0.75rem;max-height:200px;overflow:auto;direction:ltr;text-align:left;">${escapeHtml(err.stack)}</pre>` : ''}
                    </div>
                </div>
            </div>
        `);
    }

    actionText(action) {
        const m = {
            login: 'تسجيل دخول', logout: 'تسجيل خروج', ban_user: 'حظر مستخدم', unban_user: 'فك حظر',
            manual_transaction: 'تعديل رصيد يدوي', approve_deposit: 'قبول شحن', reject_deposit: 'رفض شحن',
            approve_withdrawal: 'قبول سحب', reject_withdrawal: 'رفض سحب', update_permissions: 'تحديث صلاحيات',
            create_gift: 'إضافة هدية', update_gift: 'تعديل هدية', delete_gift: 'حذف هدية',
            update_settings: 'تحديث إعدادات', system_maintenance: 'إجراء نظامي', mass_notification: 'إشعار جماعي'
        };
        return m[action] || action;
    }

       async loadSettings() {
        try {
            const data = await this.api('GET', '/settings');
            const s = data.settings;
            const c = document.getElementById('settingsFormContainer');
            c.innerHTML = `
                <div class="row">
                    <div class="col-md-6">
                        <h6 class="mb-3"><i class="fas fa-coins text-warning"></i> إعدادات الكوينز والشحن</h6>
                        <div class="form-group"><label>سعر صرف الكوينز (كوينز لكل 1$)</label><input type="number" class="form-control" id="s-coinRate" value="${s.coinExchangeRate}"></div>
                        <div class="form-group"><label>الحد الأدنى للشحن ($)</label><input type="number" class="form-control" id="s-minPurchase" value="${s.minPurchaseUSD}"></div>
                        <div class="form-group"><label>الحد الأقصى للشحن ($)</label><input type="number" class="form-control" id="s-maxPurchase" value="${s.maxPurchaseUSD}"></div>
                    </div>
                    <div class="col-md-6">
                        <h6 class="mb-3"><i class="fas fa-money-bill-wave text-success"></i> إعدادات السحب</h6>
                        <div class="form-group"><label>الحد الأدنى للسحب ($)</label><input type="number" class="form-control" id="s-minWithdraw" value="${s.minWithdrawUSD}"></div>
                        <div class="form-group"><label>رسوم السحب (لكل 10$)</label><input type="number" step="0.01" class="form-control" id="s-withdrawFee" value="${s.withdrawalFeePer10USD}"></div>
                        <div class="form-group"><label>الحد الأقصى للسحب اليومي ($)</label><input type="number" class="form-control" id="s-maxDailyWithdraw" value="${s.maxDailyWithdrawalUSD}"></div>
                        <div class="form-group"><label>فترة أمان الألماس قبل صرفه نقداً (ساعات)</label><input type="number" class="form-control" id="s-beanHoldHours" value="${s.beanHoldHours}"></div>
                        <div class="form-group"><label>حظر السحب بعد إعادة تعيين/تغيير رمز السحب (ساعات)</label><input type="number" class="form-control" id="s-pinPostResetBlockHours" value="${s.withdrawalPinPostResetBlockHours}"></div>
                    </div>
                </div>
                <hr>
                <h6 class="mb-3"><i class="fas fa-wallet" style="color:#ffcf5a"></i> شحن الكوينزات عبر شام كاش (العروض)</h6>
                <div class="row">
                    <div class="col-md-4">
                        <div class="form-group"><label>الحد الأقصى لكل طلب شحن ($)</label><input type="number" class="form-control" id="s-maxDeposit" value="${s.maxDepositUsd}"></div>
                        <div class="form-group"><label>الحد الأقصى للطلبات المفتوحة لكل مستخدم</label><input type="number" class="form-control" id="s-maxOpenIntents" value="${s.maxOpenDepositIntentsPerUser}"></div>
                        <div class="form-group"><label>الحد اليومي للشحن لكل مستخدم ($)</label><input type="number" class="form-control" id="s-dailyDepositCap" value="${s.dailyDepositCapUsd}"></div>
                        <div class="form-group"><label>صلاحية طلب الشحن (دقائق)</label><input type="number" class="form-control" id="s-depositExpiry" value="${s.depositIntentExpiryMinutes}"></div>
                    </div>
                    <div class="col-md-4">
                        <div class="form-group"><label>بونص شام كاش %</label><input type="number" class="form-control" id="s-shamBonusPct" value="${s.shamCashBonusPct}"></div>
                        <div class="form-group"><label><input type="checkbox" id="s-firstRechargeEnabled" ${s.firstRechargeEnabled ? 'checked' : ''}> تفعيل عرض أول شحنة</label></div>
                        <div class="form-group"><label>مضاعفة أول شحنة حتى ($)</label><input type="number" class="form-control" id="s-firstRechargeMax" value="${s.firstRechargeMultiplierUpToUsd}"></div>
                        <div class="form-group"><label>مدة عرض أول شحنة (ساعات من أول زيارة)</label><input type="number" class="form-control" id="s-firstRechargeHours" value="${s.firstRechargeOfferHours}"></div>
                    </div>
                    <div class="col-md-4">
                        <div class="form-group"><label>باقات الشحن (JSON: [{"usd":10,"bonusPct":10,"hot":true}])</label>
                            <textarea class="form-control" id="s-depositPackages" rows="6">${escapeHtml(JSON.stringify((s.depositPackages || []).map(p => ({ usd: p.usd, bonusPct: p.bonusPct, hot: !!p.hot })), null, 2))}</textarea>
                        </div>
                    </div>
                </div>
                <hr>
                <h6 class="mb-3"><i class="fas fa-exchange-alt text-pink-400"></i> استبدال هدايا المستقبِل</h6>
                <div class="row">
                    <div class="col-md-6">
                        <div class="form-group"><label>سعر الاستبدال (كوينز لكل 1$)</label><input type="number" class="form-control" id="s-redeemCoinRate" value="${s.coinsToUsdRedemptionRate}">
                            <small class="text-muted">اجعلها مساوية لسعر الشراء (${s.coinExchangeRate}) لتكافؤ عادل.</small>
                        </div>
                    </div>
                    <div class="col-md-6">
                        <div class="form-group"><label>نسبة الاسترداد الفعلية %</label><input type="number" class="form-control" id="s-redeemHaircut" value="${s.giftRedemptionHaircutPercent}">
                            <small class="text-muted">الباقي يُعتبر رسم حماية من التلاعب.</small>
                        </div>
                    </div>
                </div>
                <hr>
                <h6 class="mb-3"><i class="fas fa-palette" style="color:#3be0b0"></i> الهدايا المخصّصة</h6>
                <div class="row">
                    <div class="col-md-6">
                        <div class="form-group"><label>رسم التصميم (كوينز، لمرة واحدة)</label><input type="number" class="form-control" id="s-customGiftFee" value="${s.customGiftDesignFeeCoins}"></div>
                    </div>
                    <div class="col-md-6">
                        <div class="form-group"><label>سعر كل إرسال (كوينز)</label><input type="number" class="form-control" id="s-customGiftSendPrice" value="${s.customGiftSendPriceCoins}"></div>
                    </div>
                </div>
                <hr>
                <h6 class="mb-3"><i class="fas fa-bullhorn" style="color:#ff9f43"></i> عرض إطلاق صرف البينز</h6>
                <p class="text-muted small">النسبة الأسخى (${s.payoutLaunchPct}%) تُطبَّق فقط بين وقت البدء ووقت الانتهاء معاً. اتركهما فارغين/الحالة الافتراضية لعدم بدء العرض (تُطبَّق النسبة الأساسية).</p>
                <div class="row">
                    <div class="col-md-4">
                        <div class="form-group"><label>نسبة الإطلاق %</label><input type="number" class="form-control" id="s-launchPct" value="${s.payoutLaunchPct}"></div>
                        <div class="form-group"><label>وقت البدء</label><input type="datetime-local" class="form-control" id="s-launchStarts" value="${toLocalInputValue(s.payoutLaunchStartsAt)}">
                            <small class="text-muted">فارغ = العرض لم يبدأ بعد (الافتراضي).</small>
                        </div>
                    </div>
                    <div class="col-md-4">
                        <div class="form-group"><label>النسبة الأساسية % (بعد الانتهاء/قبل البدء)</label><input type="number" class="form-control" id="s-basePct" value="${s.payoutBasePct}"></div>
                        <div class="form-group"><label>وقت الانتهاء</label><input type="datetime-local" class="form-control" id="s-launchEnds" value="${toLocalInputValue(s.payoutLaunchEndsAt)}"></div>
                    </div>
                    <div class="col-md-4">
                        <div class="form-group"><label>نسبة المضيفين عالي المستوى %</label><input type="number" class="form-control" id="s-highPct" value="${s.payoutHighPct}"></div>
                        <div class="form-group"><label>الحدّ الأدنى لمستوى "عالي" (بصرف النظر عن الفترة)</label><input type="number" class="form-control" id="s-highHostLevel" value="${s.highHostLevel}"></div>
                    </div>
                </div>
                <hr>
                <h6 class="mb-3"><i class="fas fa-microphone-lines" style="color:#f472b6"></i> مسبح المضيفين الأسبوعي</h6>
                <div class="row">
                    <div class="col-md-4">
                        <div class="form-group"><label>الحد الأدنى لساعات البث المؤهّلة</label><input type="number" class="form-control" id="s-poolMinHours" value="${s.poolMinHours}"></div>
                    </div>
                    <div class="col-md-4">
                        <div class="form-group"><label>الحد الأدنى لألماس الأسبوع</label><input type="number" class="form-control" id="s-poolMinBeans" value="${s.poolMinBeans}"></div>
                    </div>
                    <div class="col-md-4">
                        <div class="form-group"><label>الحد الأدنى للمستمعين الحقيقيين لكل تِك</label><input type="number" class="form-control" id="s-poolMinListeners" value="${s.poolMinListeners}"></div>
                    </div>
                </div>
                <hr>
                <div class="row">
                    <div class="col-md-6">
                        <h6 class="mb-3"><i class="fas fa-wallet text-info"></i> محفظة شام كاش</h6>
                        <div class="form-group"><label>رقم المحفظة</label><input type="text" class="form-control" id="s-shamWallet" value="${escapeHtml(s.shamCashWallet)}"></div>
                        <div class="form-group"><label>اسم صاحب الحساب</label><input type="text" class="form-control" id="s-shamHolder" value="${escapeHtml(s.shamCashHolderName)}"></div>
                        <div class="form-group"><label>رابط صورة QR</label><input type="text" class="form-control" id="s-shamQr" value="${escapeHtml(s.shamCashQrUrl)}"></div>
                        <div class="form-group">
                            <label><input type="checkbox" id="s-depositCentsEnabled" ${s.depositUniqueCentsEnabled !== false ? 'checked' : ''}> السنتات الفريدة هي آلية المطابقة الرئيسية (الافتراضي)</label>
                            <small class="text-muted d-block">عند التعطيل: المبلغ الدقيق = مبلغ الباقة بالضبط (أرقام صحيحة فقط)، والمطابقة تعتمد على رقم العملية (+ اسم المرسل الاختياري) بدل السنتات.</small>
                        </div>
                    </div>
                    <div class="col-md-6">
                        <h6 class="mb-3"><i class="fas fa-credit-card text-primary"></i> بطاقة فيزا</h6>
                        <div class="form-group"><label>رقم البطاقة</label><input type="text" class="form-control" id="s-visaNumber" value="${escapeHtml(s.visaCardNumber)}"></div>
                        <div class="form-group"><label>اسم صاحب البطاقة</label><input type="text" class="form-control" id="s-visaHolder" value="${escapeHtml(s.visaHolderName)}"></div>
                    </div>
                </div>
                <hr>
                <h6 class="mb-3"><i class="fas fa-circle-question text-info"></i> صور مساعدة "أين أجد رقم العملية؟"</h6>
                <div class="row">
                    <div class="col-md-6">
                        <div class="form-group">
                            <label>صورة 1 — قائمة التحويلات</label>
                            ${s.shamCashHelpImage1 ? `<img src="${escapeHtml(s.shamCashHelpImage1)}" class="d-block mb-2" style="max-width:160px;border-radius:8px;border:1px solid var(--admin-border)">` : ''}
                            <input type="file" class="form-control" id="s-shamHelpImg1File" accept="image/*">
                            <button type="button" class="btn btn-sm btn-outline-primary mt-2" id="s-shamHelpImg1Btn"><i class="fas fa-upload"></i> رفع</button>
                        </div>
                    </div>
                    <div class="col-md-6">
                        <div class="form-group">
                            <label>صورة 2 — إشعار التحويل</label>
                            ${s.shamCashHelpImage2 ? `<img src="${escapeHtml(s.shamCashHelpImage2)}" class="d-block mb-2" style="max-width:160px;border-radius:8px;border:1px solid var(--admin-border)">` : ''}
                            <input type="file" class="form-control" id="s-shamHelpImg2File" accept="image/*">
                            <button type="button" class="btn btn-sm btn-outline-primary mt-2" id="s-shamHelpImg2Btn"><i class="fas fa-upload"></i> رفع</button>
                        </div>
                    </div>
                </div>
                <hr>
                <h6 class="mb-3"><i class="fas fa-tools text-danger"></i> وضع الصيانة</h6>
                <div class="form-group">
                    <label><input type="checkbox" id="s-maintenance" ${s.maintenanceMode ? 'checked' : ''}> تفعيل وضع الصيانة (يمنع تسجيل الدخول لغير المدراء)</label>
                </div>
                <div class="form-group"><label>رسالة الصيانة</label><textarea class="form-control" id="s-maintenanceMsg" rows="2">${escapeHtml(s.maintenanceMessage)}</textarea></div>
                <button class="btn btn-primary mt-2" id="saveSettingsBtn"><i class="fas fa-save"></i> حفظ كل التغييرات</button>
            `;

            document.getElementById('saveSettingsBtn').addEventListener('click', async () => {
                const payload = {
                    coinExchangeRate: parseFloat(document.getElementById('s-coinRate').value),
                    minPurchaseUSD: parseFloat(document.getElementById('s-minPurchase').value),
                    maxPurchaseUSD: parseFloat(document.getElementById('s-maxPurchase').value),
                    minWithdrawUSD: parseFloat(document.getElementById('s-minWithdraw').value),
                    beanHoldHours: parseFloat(document.getElementById('s-beanHoldHours').value),
                    withdrawalPinPostResetBlockHours: parseFloat(document.getElementById('s-pinPostResetBlockHours').value),
                    poolMinHours: parseFloat(document.getElementById('s-poolMinHours').value),
                    poolMinBeans: parseFloat(document.getElementById('s-poolMinBeans').value),
                    poolMinListeners: parseFloat(document.getElementById('s-poolMinListeners').value),
                    withdrawalFeePer10USD: parseFloat(document.getElementById('s-withdrawFee').value),
                    maxDailyWithdrawalUSD: parseFloat(document.getElementById('s-maxDailyWithdraw').value),
                    coinsToUsdRedemptionRate: parseFloat(document.getElementById('s-redeemCoinRate').value),
                    giftRedemptionHaircutPercent: parseFloat(document.getElementById('s-redeemHaircut').value),
                    customGiftDesignFeeCoins: parseFloat(document.getElementById('s-customGiftFee').value),
                    customGiftSendPriceCoins: parseFloat(document.getElementById('s-customGiftSendPrice').value),
                    payoutLaunchPct: parseFloat(document.getElementById('s-launchPct').value),
                    payoutBasePct: parseFloat(document.getElementById('s-basePct').value),
                    payoutHighPct: parseFloat(document.getElementById('s-highPct').value),
                    highHostLevel: parseInt(document.getElementById('s-highHostLevel').value),
                    payoutLaunchStartsAt: document.getElementById('s-launchStarts').value || null,
                    payoutLaunchEndsAt: document.getElementById('s-launchEnds').value || null,
                    shamCashWallet: document.getElementById('s-shamWallet').value.trim(),
                    shamCashHolderName: document.getElementById('s-shamHolder').value.trim(),
                    shamCashQrUrl: document.getElementById('s-shamQr').value.trim(),
                    depositUniqueCentsEnabled: document.getElementById('s-depositCentsEnabled').checked,
                    visaCardNumber: document.getElementById('s-visaNumber').value.trim(),
                    visaHolderName: document.getElementById('s-visaHolder').value.trim(),
                    maintenanceMode: document.getElementById('s-maintenance').checked,
                    maintenanceMessage: document.getElementById('s-maintenanceMsg').value.trim(),
                    maxDepositUsd: parseFloat(document.getElementById('s-maxDeposit').value),
                    maxOpenDepositIntentsPerUser: parseInt(document.getElementById('s-maxOpenIntents').value),
                    dailyDepositCapUsd: parseFloat(document.getElementById('s-dailyDepositCap').value),
                    depositIntentExpiryMinutes: parseInt(document.getElementById('s-depositExpiry').value),
                    shamCashBonusPct: parseFloat(document.getElementById('s-shamBonusPct').value),
                    firstRechargeEnabled: document.getElementById('s-firstRechargeEnabled').checked,
                    firstRechargeMultiplierUpToUsd: parseFloat(document.getElementById('s-firstRechargeMax').value),
                    firstRechargeOfferHours: parseFloat(document.getElementById('s-firstRechargeHours').value)
                };
                try {
                    const depositPackagesRaw = document.getElementById('s-depositPackages').value.trim();
                    if (depositPackagesRaw) {
                        const parsed = JSON.parse(depositPackagesRaw);
                        if (!Array.isArray(parsed)) throw new Error('باقات الشحن يجب أن تكون مصفوفة JSON');
                        payload.depositPackages = parsed;
                    }
                } catch (e) {
                    this.showToast('صيغة باقات الشحن غير صالحة (JSON): ' + e.message, 'error');
                    return;
                }
                try {
                    await this.api('POST', '/settings', payload);
                    this.showToast('تم حفظ الإعدادات بنجاح', 'success');
                } catch (error) { this.showToast(error.message, 'error'); }
            });

            // ✅ صور مساعدة "أين أجد رقم العملية؟" — رفع صورة فقط (middleware بايتات حقيقية
            // مطابق لرفع الإيصالات)، منفصل عن حفظ باقي الإعدادات JSON
            [1, 2].forEach(slot => {
                document.getElementById(`s-shamHelpImg${slot}Btn`)?.addEventListener('click', async () => {
                    const fileInput = document.getElementById(`s-shamHelpImg${slot}File`);
                    const file = fileInput.files[0];
                    if (!file) { this.showToast('اختر صورة أولاً', 'error'); return; }
                    const formData = new FormData();
                    formData.append('file', file);
                    try {
                        await this.apiUpload('POST', `/settings/sham-cash-help-image/${slot}`, formData);
                        this.showToast('تم رفع الصورة بنجاح', 'success');
                        this.loadSettings();
                    } catch (error) { this.showToast(error.message, 'error'); }
                });
            });
        } catch (error) { this.showToast(error.message, 'error'); }
    }
    txTypeText(type) {
        const m = { deposit: 'شحن', withdrawal: 'سحب', bet: 'رهان', win: 'فوز', loss: 'خسارة', gift_send: 'إرسال هدية', gift_receive: 'استلام هدية', commission: 'عمولة' };
        return m[type] || type;
    }
    statusText(status) {
        const m = { pending: 'قيد الانتظار', completed: 'مكتمل', failed: 'فشل', cancelled: 'ملغي' };
        return m[status] || status;
    }
    updateAdminInfo() {
        const el = document.getElementById('adminName');
        if (el && this.adminData.username) el.textContent = this.adminData.username;
        const imgEl = document.getElementById('adminAvatarImg');
        if (imgEl) imgEl.src = this.adminData.profileImage || 'https://i.ibb.co/601T5nRV/7d580cf284dbd895ae2db4b598ec8bb2.jpg';
    }

    initSocket() {
        const socketUrl = window.location.hostname === 'localhost' ? 'http://localhost:5000' : window.location.origin;
        this.socket = io(`${socketUrl}/admin`, { auth: { token: this.token } });
        this.socket.on('connect', () => console.log('✅ Admin socket connected'));
        this.socket.on('admin-notification', (n) => {
            this.showToast(n.message, n.type);
            // ✅ لو كنت أصلاً بصفحة الاقتراحات — حدّثها فوراً بدل الاكتفاء بالإشعار
            if (this.currentPage === 'suggestions') this.loadSuggestions();
        });
    }

    startAutoRefresh() {
        setInterval(() => { if (this.currentPage === 'dashboard') this.loadDashboard(); }, 30000);
    }

    logout() {
        if (this.socket) this.socket.disconnect();
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        window.location.href = '/login.html';
    }

        showToast(message, type = 'info') {
        document.querySelectorAll('.admin-toast').forEach(t => t.remove());
        const toast = document.createElement('div');
        toast.className = `admin-toast toast-${type}`;
        toast.innerHTML = `<div class="toast-content"><i class="fas fa-${type === 'success' ? 'check-circle' : type === 'error' ? 'exclamation-circle' : 'info-circle'}"></i><span>${escapeHtml(message)}</span></div><button class="toast-close"><i class="fas fa-times"></i></button>`;
        // ✅ ربط الإغلاق عبر addEventListener بدل onclick المضمّن (متوافق مع CSP الصارم)
        toast.querySelector('.toast-close').addEventListener('click', () => toast.remove());
        document.body.appendChild(toast);
        setTimeout(() => toast.remove(), 5000);
    }

    loadCurrentPage() {
        const hash = window.location.hash.substring(1) || 'dashboard';
        this.switchPage(hash);
        window.addEventListener('hashchange', () => {
            const h = window.location.hash.substring(1) || 'dashboard';
            if (h !== this.currentPage) this.switchPage(h);
        });
    }
}

const toastCSS = `
    .admin-toast { position: fixed; top: 20px; left: 20px; right: 20px; max-width: 400px; margin: 0 auto; background: white; border-radius: 10px; padding: 15px 20px; box-shadow: 0 5px 20px rgba(0,0,0,0.15); display: flex; align-items: center; justify-content: space-between; z-index: 9999; animation: slideDown 0.3s ease; }
    .toast-success { border-right: 4px solid #27ae60; } .toast-error { border-right: 4px solid #e74c3c; }
    .toast-warning { border-right: 4px solid #f39c12; } .toast-info { border-right: 4px solid #3498db; }
    .toast-content { display: flex; align-items: center; gap: 10px; flex: 1; }
    .toast-success .toast-content i { color: #27ae60; } .toast-error .toast-content i { color: #e74c3c; }
    .toast-warning .toast-content i { color: #f39c12; } .toast-info .toast-content i { color: #3498db; }
    .toast-close { background: none; border: none; color: #95a5a6; cursor: pointer; padding: 5px; }
    @keyframes slideDown { from { opacity:0; transform: translateY(-20px);} to { opacity:1; transform: translateY(0);} }
`;
const style = document.createElement('style');
style.textContent = toastCSS;
document.head.appendChild(style);

const admin = new AdminDashboard();
window.admin = admin;
