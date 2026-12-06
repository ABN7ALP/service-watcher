// ملف: public/js/dailyCheckinPopupRender.js
// ✅ fix/checkin-admin-simple: دالة واحدة تبني بطاقة نافذة الدخول اليومي كعناصر DOM حقيقية
// بأنماط inline كاملة — نفس نمط announcementPopupRender.js/bubble-frame-render.js بالضبط.
// ملف خارجي مستقل (لا مضمَّن داخل app.js أو admin.js) كي تصل الصفحتان لنسخة واحدة فعلياً:
// التطبيق الرئيسي (app.js) ومعاينة لوحة التحكم الحيّة (admin.js، لا يُحمِّل dist/style.css
// إطلاقاً) — الاعتماد على أنماط inline وحدها يضمن تطابق المعاينة مع الحقيقة 100%

function dailyCheckinRewardNode(reward) {
    const wrap = document.createElement('span');
    wrap.className = 'ic-wrap';
    Object.assign(wrap.style, { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '2px' });
    if (!reward) return wrap;

    if (reward.type === 'xp') {
        const big = document.createElement('span');
        big.textContent = reward.xpAmount || 0;
        Object.assign(big.style, { fontSize: '18px', fontWeight: '800', color: '#93c5fd' });
        const lbl = document.createElement('span');
        lbl.textContent = 'XP';
        Object.assign(lbl.style, { fontSize: '10.5px', lineHeight: '1.3' });
        wrap.append(big, lbl);
    } else if (reward.type === 'coins') {
        const ic = document.createElement('span');
        ic.innerHTML = '<i class="fas fa-coins" style="color:#fbbf24;font-size:20px"></i>';
        const big = document.createElement('span');
        big.textContent = (reward.coinsAmount || 0).toLocaleString('en-US');
        Object.assign(big.style, { fontSize: '18px', fontWeight: '800', color: '#fbbf24' });
        wrap.append(ic, big);
    } else if (reward.type === 'cosmetic') {
        const typeLabel = reward.cosmeticType === 'frame' ? 'إطار' : (reward.cosmeticType === 'entrance' ? 'دخولية' : 'فقاعة');
        const ic = document.createElement('span');
        ic.innerHTML = '<i class="fas fa-gift" style="color:#f0abfc;font-size:22px"></i>';
        const lbl = document.createElement('span');
        lbl.textContent = `${typeLabel} ${reward.cosmeticDays || 1} يوم`;
        Object.assign(lbl.style, { fontSize: '10.5px', lineHeight: '1.3' });
        wrap.append(ic, lbl);
    }
    return wrap;
}

// ✅ data: نفس شكل استجابة GET /api/checkin/status بالضبط
// {alreadyClaimedToday, currentDay, cycle:[{day,reward,source,claimed,isToday}], theme, popupReappearMinutes}
// opts.claimable=false (معاينة الأدمن) يعطّل زر الاستلام ويزيل data-role الأحداث الحقيقية
function buildDailyCheckinPopupCard(data, opts) {
    opts = opts || {};
    const theme = data.theme;
    const card = document.createElement('div');
    card.className = 'daily-checkin-modal-card';
    Object.assign(card.style, {
        position: 'relative', width: '100%', maxWidth: '340px', boxSizing: 'border-box',
        background: `linear-gradient(170deg, ${theme?.themeColors?.primary || '#3b1d68'}, ${theme?.themeColors?.secondary || '#1c1233'} 55%)`,
        border: '1px solid #3a2b5e', borderRadius: '22px', padding: '16px 14px 16px',
        fontFamily: '"Tajawal", system-ui, "Segoe UI", Tahoma, sans-serif', color: '#f3edff'
    });

    if (opts.closable !== false) {
        const closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.className = 'daily-checkin-close-btn';
        closeBtn.setAttribute('data-role', 'daily-checkin-close');
        closeBtn.textContent = '×';
        Object.assign(closeBtn.style, {
            position: 'absolute', top: '8px', insetInlineStart: '8px', width: '32px', height: '32px',
            borderRadius: '50%', border: '0', background: 'rgba(0,0,0,.35)', color: '#f3edff',
            fontSize: '18px', cursor: 'pointer'
        });
        card.appendChild(closeBtn);
    }

    const header = document.createElement('p');
    header.className = 'daily-checkin-header';
    Object.assign(header.style, { textAlign: 'center', fontWeight: '800', fontSize: '19px', color: '#fbbf24', margin: '4px 0 2px' });
    header.textContent = theme ? (theme.title || theme.name) : 'الدخول اليومي';
    const small = document.createElement('small');
    small.textContent = 'استلم هديتك اليوم';
    Object.assign(small.style, { display: 'block', fontSize: '12px', fontWeight: '500', color: '#a99bc9', marginTop: '2px' });
    header.appendChild(small);
    card.appendChild(header);

    const streak = document.createElement('p');
    streak.className = 'daily-checkin-streak';
    streak.textContent = `اليوم ${data.currentDay} من 7`;
    Object.assign(streak.style, { fontSize: '12px', color: '#a99bc9', textAlign: 'center', marginBottom: '10px' });
    card.appendChild(streak);

    const days = document.createElement('div');
    days.className = 'daily-checkin-days';
    Object.assign(days.style, { display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: '7px' });

    (data.cycle || []).forEach((d) => {
        const cell = document.createElement('div');
        cell.className = 'daily-checkin-day' + (d.claimed ? ' claimed' : '') + (d.isToday ? ' today' : '') + (d.day === 7 ? ' d7' : '');
        const isD7 = d.day === 7;
        Object.assign(cell.style, {
            position: 'relative', background: 'rgba(0,0,0,.28)', border: '1px solid ' + (d.isToday ? '#fbbf24' : '#3a2b5e'),
            borderRadius: '12px', padding: isD7 ? '8px 12px' : '6px 4px', textAlign: isD7 ? 'start' : 'center',
            minHeight: isD7 ? '70px' : '92px', display: 'flex', flexDirection: isD7 ? 'row' : 'column',
            alignItems: 'center', justifyContent: isD7 ? 'space-between' : 'center', gap: '3px',
            gridColumn: isD7 ? '1 / -1' : 'auto', opacity: d.claimed ? '.5' : '1',
            boxShadow: d.isToday ? '0 0 0 1px #fbbf24, 0 0 16px rgba(251,191,36,.4)' : 'none'
        });
        if (d.source === 'special') {
            const badge = document.createElement('span');
            badge.className = 'daily-checkin-special';
            badge.textContent = 'خاص';
            Object.assign(badge.style, {
                position: 'absolute', top: '-7px', insetInlineEnd: '6px', fontSize: '9px', background: '#fbbf24',
                color: '#2b1600', borderRadius: '999px', padding: '0 6px', fontWeight: '800'
            });
            cell.appendChild(badge);
        }
        const n = document.createElement('span');
        n.className = 'n';
        n.textContent = `يوم ${d.day}`;
        Object.assign(n.style, { fontSize: '11px', color: d.isToday ? '#fbbf24' : '#a99bc9', fontWeight: '700' });
        cell.appendChild(n);
        cell.appendChild(dailyCheckinRewardNode(d.reward));
        if (d.claimed) {
            const check = document.createElement('span');
            check.textContent = '✓';
            Object.assign(check.style, {
                position: 'absolute', inset: '0', display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontSize: '28px', color: '#34d399', fontWeight: '800'
            });
            cell.appendChild(check);
        }
        days.appendChild(cell);
    });
    card.appendChild(days);

    const claimBtn = document.createElement('button');
    claimBtn.type = 'button';
    claimBtn.className = 'daily-checkin-claim-btn';
    claimBtn.textContent = 'استلام الهدية';
    if (opts.claimable !== false) claimBtn.setAttribute('data-role', 'daily-checkin-claim');
    Object.assign(claimBtn.style, {
        marginTop: '12px', width: '100%', border: '0', borderRadius: '999px', padding: '12px',
        font: '800 16px inherit', color: '#2b1600', background: 'linear-gradient(#fbbf24, #f59e0b)',
        cursor: opts.claimable === false ? 'default' : 'pointer'
    });
    if (data.alreadyClaimedToday || opts.claimable === false) {
        claimBtn.disabled = true;
        claimBtn.style.opacity = '.6';
        claimBtn.style.cursor = 'default';
    }
    card.appendChild(claimBtn);

    return card;
}

if (typeof window !== 'undefined') {
    window.DailyCheckinPopupRender = { buildCard: buildDailyCheckinPopupCard };
}
