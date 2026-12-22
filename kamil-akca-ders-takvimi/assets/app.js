/* Ders Takvimi — öğrenci ve öğretmen arayüzü */
(() => {
  'use strict';

  const MODE = document.body.dataset.mode; // 'student' | 'admin'
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* gizli sekme */ } },
    del(k) { try { localStorage.removeItem(k); } catch {} },
  };

  /* ---------------- Sunucu ---------------- */
  let adminPw = MODE === 'admin' ? store.get('dt.pw', '') : '';

  async function api(action, data = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (adminPw) headers['X-Admin-Password'] = adminPw;
    let res, json;
    try {
      res = await fetch('api.php?a=' + action, { method: 'POST', headers, body: JSON.stringify(data) });
      json = await res.json();
    } catch {
      throw new Error('Sunucuya ulaşılamadı. İnternet bağlantınızı kontrol edin.');
    }
    if (!json.ok) {
      const err = new Error(json.error || 'Bir hata oluştu.');
      err.status = res.status;
      throw err;
    }
    return json;
  }

  /* ---------------- Bildirim & pencere ---------------- */
  let toastTimer;
  function toast(msg, type = '') {
    const t = $('#toast');
    t.textContent = msg;
    t.className = 'toast ' + type;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), 4500);
  }

  const dlg = $('#dlg');
  function openDialog(html, ready) {
    $('#dlgBody').innerHTML = html;
    if (!dlg.open) dlg.showModal();
    if (ready) ready($('#dlgBody'));
  }
  const closeDialog = () => dlg.open && dlg.close();
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg || e.target.closest('[data-close]')) closeDialog();
  });

  // Kopyala düğmeleri (her yerde)
  document.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-copy]');
    if (!b) return;
    const input = b.parentElement.querySelector('input');
    input.select();
    try {
      await navigator.clipboard.writeText(input.value);
    } catch {
      try { document.execCommand('copy'); } catch {}
    }
    const old = b.textContent;
    b.textContent = 'Kopyalandı ✓';
    setTimeout(() => (b.textContent = old), 1800);
  });

  // Silme gibi işlemler için iki adımlı onay (tarayıcı uyarı kutusu yerine)
  function twoStep(btn, label, run) {
    btn.addEventListener('click', async () => {
      if (!btn.classList.contains('sure')) {
        btn.classList.add('sure');
        btn.textContent = label;
        return;
      }
      btn.disabled = true;
      await run();
    });
  }

  /* ---------------- Haftalık tekrar ---------------- */
  // Seçilen gün ve saatin her hafta tekrarlanması için form alanı
  function repeatField(date, h, max, def) {
    if (max < 2) return '';
    const day = week.days.find((x) => x.date === date).name;
    const hr = week.hours.find((x) => x.h === h).label;
    let opts = '';
    for (let n = 2; n <= max; n++) opts += `<option value="${n}"${n === def ? ' selected' : ''}>${n} hafta</option>`;
    return `<div class="repeat">
      <label class="check"><input type="checkbox" name="rep"> <span>Her hafta tekrarla <em>her ${esc(day)} ${hr}</em></span></label>
      <div class="repeat-n" hidden><select name="weeks">${opts}</select> <span class="sub">boyunca</span></div>
    </div>`;
  }
  function bindRepeat(f) {
    const cb = f.elements.rep;
    if (cb) cb.addEventListener('change', () => (f.querySelector('.repeat-n').hidden = !cb.checked));
  }
  const repeatValue = (f) => (f.elements.rep && f.elements.rep.checked ? +f.elements.weeks.value : 1);
  const weeksBetween = (a, b) => Math.floor((Date.parse(b) - Date.parse(a)) / 864e5 / 7);

  function resultHtml(r) {
    let h = `<p class="slotlbl">${esc(r.label)}</p>`;
    if (r.count > 1) {
      h += `<p><b>${r.count} haftalık ders</b> ayrıldı:</p><ul class="datelist">${r.labels.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>`;
    }
    if (r.skipped && r.skipped.length) {
      h += `<p class="hint warn">Şu tarihler dolu ya da kapalı olduğu için atlandı:<br>${r.skipped.map(esc).join('<br>')}</p>`;
    }
    return h;
  }

  // Tekrarlayan derslerde iptal seçenekleri
  function cancelButtons(series, canCancel = true) {
    if (!canCancel) return '';
    return series
      ? '<button type="button" class="btn danger" id="cancelOne">Sadece bu dersi iptal et</button><button type="button" class="btn danger" id="cancelAll">Bu ve sonraki tüm dersleri iptal et</button>'
      : '<button type="button" class="btn danger" id="cancelOne">Dersi iptal et</button>';
  }
  function bindCancel(root, run) {
    const one = $('#cancelOne', root), all = $('#cancelAll', root);
    if (one) twoStep(one, 'Emin misiniz? Evet, iptal et', () => run(false));
    if (all) twoStep(all, 'Emin misiniz? Tümünü iptal et', () => run(true));
  }

  /* ---------------- Takvim çizimi ---------------- */
  let week = null;
  let currentStart = null;
  let selectedDay = null;
  let adminMode = 'date';
  const mqMobile = matchMedia('(max-width: 760px)');

  function setWeek(w) {
    week = w;
    currentStart = w.start;
    render();
  }

  function slotLabel(date, h) {
    const d = week.days.find((x) => x.date === date);
    const hr = week.hours.find((x) => x.h === h);
    return `${d.name}, ${d.label} · ${hr.label}–${hr.end}`;
  }

  function render() {
    if (!week) return;
    $('#weekTitle').textContent = week.title;
    $('#prev').disabled = !week.canPrev;
    $('#next').disabled = !week.canNext;
    if (!week.days.some((d) => d.date === selectedDay)) {
      selectedDay = (week.days.find((d) => d.today) || week.days[0]).date;
    }
    $('#grid').innerHTML = MODE === 'student' && mqMobile.matches ? renderDayList() : renderTable();
  }

  function renderTable() {
    const adm = MODE === 'admin';
    let h = '<table class="grid"><thead><tr><th class="hcol" scope="col">Saat</th>';
    for (const d of week.days) {
      h += `<th scope="col" class="day${d.today ? ' today' : ''}${adm ? ' clickable' : ''}" data-day="${d.date}"
              ${adm ? 'title="Tüm günü aç / kapat"' : ''}><span class="dn">${esc(d.name)}</span><span class="dd">${esc(d.label)}</span></th>`;
    }
    h += '</tr></thead><tbody>';
    for (const hr of week.hours) {
      h += `<tr><th scope="row" class="hcol${adm ? ' clickable' : ''}" data-row="${hr.h}" ${adm ? 'title="Bu saati tüm hafta aç / kapat"' : ''}>
              <span class="t">${hr.label}</span><span class="te">${hr.end}</span></th>`;
      for (const d of week.days) {
        const c = week.cells[d.date][hr.h];
        h += `<td>${adm ? adminCell(c, d.date, hr.h) : studentCell(c, d.date, hr.h)}</td>`;
      }
      h += '</tr>';
    }
    return h + '</tbody></table>';
  }

  function renderDayList() {
    let h = '<div class="daytabs">';
    for (const d of week.days) {
      const free = week.hours.filter((hr) => week.cells[d.date][hr.h].s === 'open').length;
      const mine = week.hours.some((hr) => week.cells[d.date][hr.h].s === 'mine');
      h += `<button type="button" class="daytab${d.date === selectedDay ? ' on' : ''}${d.today ? ' today' : ''}" data-tab="${d.date}">
              <span>${esc(d.short)}</span><b>${esc(d.num)}</b>
              <small>${mine ? '<i class="dot"></i>' : ''}${free ? free + ' boş' : '—'}</small></button>`;
    }
    const day = week.days.find((d) => d.date === selectedDay);
    h += `</div><h3 class="dayhead">${esc(day.name)}, ${esc(day.label)}</h3><ul class="slots">`;
    for (const hr of week.hours) {
      h += `<li><span class="slot-t">${hr.label}<small>${hr.end}</small></span>${studentCell(week.cells[selectedDay][hr.h], selectedDay, hr.h)}</li>`;
    }
    return h + '</ul>';
  }

  function studentCell(c, date, h) {
    const a = `data-date="${date}" data-hour="${h}"`;
    switch (c.s) {
      case 'open':
        return `<button type="button" class="cell open" ${a}><span>Müsait</span></button>`;
      case 'mine':
        return `<button type="button" class="cell mine${c.past ? ' was' : ''}" ${a} data-id="${c.id}">
                  <b>${c.series ? '<i class="rep" title="Her hafta">↻</i>' : ''}${esc(c.name)}</b><small>${c.past ? 'Geçmiş dersiniz' : 'Sizin dersiniz'}</small></button>`;
      case 'busy':
        return '<div class="cell busy"><span>Dolu</span></div>';
      default:
        return '<div class="cell past" aria-hidden="true"></div>';
    }
  }

  function adminCell(c, date, h) {
    const a = `data-date="${date}" data-hour="${h}"`;
    if (c.b) {
      return `<button type="button" class="cell booked${c.past ? ' was' : ''}" ${a}>
                <b>${c.b.series ? '<i class="rep" title="Her hafta">↻</i>' : ''}${esc(c.b.name)}</b>${c.b.contact ? `<small>${esc(c.b.contact)}</small>` : ''}</button>`;
    }
    const st = adminMode === 'week' ? c.w : c.e;
    if (adminMode !== 'week' && c.past) return `<div class="cell past ${st}"></div>`;
    const over = adminMode === 'date' && c.d ? '<i class="ovr" title="Sadece bu hafta için değiştirildi"></i>' : '';
    const txt = adminMode === 'add' ? '+ Ekle' : st === 'open' ? 'Açık' : 'Kapalı';
    return `<button type="button" class="cell ${st === 'open' ? 'open' : 'closed'}" ${a}>${over}<span>${txt}</span></button>`;
  }

  /* ================================================================
   *  ÖĞRENCİ
   * ================================================================ */
  const KEYS = 'dt.keys';
  const validKey = (k) => typeof k === 'string' && /^[a-f0-9]{32,64}$/.test(k);
  const getKeys = () => (Array.isArray(store.get(KEYS, [])) ? store.get(KEYS, []).filter(validKey) : []);
  const setKeys = (k) => store.set(KEYS, [...new Set(k)]);
  function myKey() {
    let k = getKeys();
    if (!k.length) {
      const a = new Uint8Array(16);
      crypto.getRandomValues(a);
      k = [[...a].map((b) => b.toString(16).padStart(2, '0')).join('')];
      setKeys(k);
    }
    return k[0];
  }
  const personalLink = () => location.origin + location.pathname + '#k=' + getKeys().join('.');
  const linkBox = () =>
    `<div class="linkbox"><input readonly value="${esc(personalLink())}"><button type="button" class="btn" data-copy>Kopyala</button></div>`;

  let lessons = [];

  async function loadStudent(start = currentStart) {
    try {
      const r = await api('week', { start, keys: getKeys() });
      if (r.site) {
        $('#siteTitle').textContent = r.site.title;
        $('#siteSub').textContent = `${r.site.teacher} · Online ders saatleri · her ders ${r.site.minutes} dakika`;
        document.title = r.site.title;
      }
      lessons = r.lessons || [];
      renderMine();
      setWeek(r.week);
    } catch (e) {
      toast(e.message, 'err');
    }
  }

  function renderMine() {
    const box = $('#mine');
    if (!lessons.length) { box.hidden = true; return; }
    box.hidden = false;
    box.innerHTML = `<h3>Derslerim</h3><ul class="lessonlist">${lessons
      .map((l) => `<li><span><b>${esc(l.label)}</b><small>${esc(l.name)}${l.series ? ' · <i class="rep">↻</i> her hafta' : ''}</small></span>
          <button type="button" class="btn small" data-lesson="${l.id}">Detay</button></li>`)
      .join('')}</ul>
      <details class="linkdetails"><summary>Başka cihazdan görmek için kişisel bağlantım</summary>
      <p class="sub">Bu bağlantıyı telefonunuza kaydedin veya kendinize mesaj atın. Bağlantıyı açtığınızda derslerinizi adınızla görürsünüz. Kimseyle paylaşmayın.</p>${linkBox()}</details>`;
  }

  function bookDialog(date, h) {
    const p = store.get('dt.profile', {});
    openDialog(
      `<h3>Dersi ayır</h3><p class="slotlbl">${esc(slotLabel(date, h))}</p>
      <form id="bookForm" class="form">
        <label>Adınız Soyadınız <input name="fullname" required minlength="2" maxlength="60" autocomplete="name" value="${esc(p.name || '')}"></label>
        <label>Telefon veya e-posta <em>isteğe bağlı · yalnızca öğretmen görür</em>
          <input name="contact" maxlength="100" autocomplete="tel" value="${esc(p.contact || '')}"></label>
        <label>Not <em>isteğe bağlı</em><textarea name="note" maxlength="300" rows="2" placeholder="Örn. konu, seviye…"></textarea></label>
        ${repeatField(date, h, weeksBetween(date, week.maxDate) + 1, Math.min(4, weeksBetween(date, week.maxDate) + 1))}
        <p class="hint">🔒 Diğer öğrenciler bu saati yalnızca <b>“Dolu”</b> olarak görür. Adınızı sadece siz ve öğretmeniniz görürsünüz.</p>
        <div class="actions"><button type="button" class="btn ghost" data-close>Vazgeç</button><button class="btn primary">Dersi ayır</button></div>
      </form>`,
      (root) => {
        const f = $('#bookForm', root);
        const el = f.elements;
        if (!el.fullname.value) el.fullname.focus();
        bindRepeat(f);
        f.addEventListener('submit', async (ev) => {
          ev.preventDefault();
          const btn = f.querySelector('.primary');
          btn.disabled = true;
          btn.textContent = 'Kaydediliyor…';
          try {
            const data = { date, hour: h, name: el.fullname.value, contact: el.contact.value, note: el.note.value, key: myKey(), repeat: repeatValue(f) };
            const r = await api('book', data);
            store.set('dt.profile', { name: data.name.trim(), contact: data.contact.trim() });
            openDialog(`<div class="success"><div class="check">✓</div><h3>${r.booking.count > 1 ? 'Dersleriniz ayrıldı' : 'Dersiniz ayrıldı'}</h3>
              ${resultHtml(r.booking)}
              <p>Bu cihazda takvimde kendi adınızı göreceksiniz. <b>Başka bir cihazdan</b> görmek ya da iptal etmek için kişisel bağlantınızı saklayın:</p>
              ${linkBox()}
              <div class="actions"><button type="button" class="btn primary" data-close>Tamam</button></div></div>`);
          } catch (err) {
            toast(err.message, 'err');
            closeDialog();
          }
          loadStudent();
        });
      }
    );
  }

  function lessonDialog(id) {
    const l = lessons.find((x) => x.id === id);
    if (!l) {
      // Geçmiş ders: sadece bilgi
      const c = Object.values(week.cells).flatMap((d) => Object.values(d)).find((x) => x.id === id);
      return openDialog(`<h3>${esc(c ? c.name : 'Ders')}</h3><p class="sub">Bu ders tamamlandı.</p>
        <div class="actions"><button type="button" class="btn primary" data-close>Kapat</button></div>`);
    }
    openDialog(
      `<h3>Dersiniz</h3><p class="slotlbl">${esc(l.label)}</p><p><b>${esc(l.name)}</b>
       ${l.series ? '<br><span class="sub"><i class="rep">↻</i> Her hafta tekrarlanan ders</span>' : ''}</p>
       ${l.canCancel ? '' : '<p class="hint">Derse az kaldığı için çevrim içi iptal kapalı. Lütfen öğretmeninizle iletişime geçin.</p>'}
       <div class="actions stack">${cancelButtons(l.series, l.canCancel)}
         <button type="button" class="btn primary" data-close>Kapat</button></div>`,
      (root) => bindCancel(root, async (all) => {
        let n = 0;
        for (const key of getKeys()) {
          try { n = (await api('cancel', { id, key, all })).count; break; } catch (e) { if (!/bulunamadı/.test(e.message)) { toast(e.message, 'err'); break; } }
        }
        closeDialog();
        if (n) toast(n > 1 ? `${n} ders iptal edildi.` : 'Dersiniz iptal edildi.', 'ok');
        loadStudent();
      })
    );
  }

  function initStudent() {
    // Kişisel bağlantıyla gelindiyse anahtarları bu cihaza kaydet
    const m = location.hash.match(/k=([a-f0-9.]+)/);
    if (m) {
      setKeys([...getKeys(), ...m[1].split('.').filter(validKey)]);
      history.replaceState(null, '', location.pathname + location.search);
      toast('Dersleriniz bu cihaza eklendi.', 'ok');
    }

    $('#grid').addEventListener('click', (e) => {
      const tab = e.target.closest('[data-tab]');
      if (tab) { selectedDay = tab.dataset.tab; render(); return; }
      const b = e.target.closest('button.cell');
      if (!b) return;
      if (b.classList.contains('open')) bookDialog(b.dataset.date, +b.dataset.hour);
      else if (b.classList.contains('mine')) lessonDialog(+b.dataset.id);
    });
    $('#mine').addEventListener('click', (e) => {
      const b = e.target.closest('[data-lesson]');
      if (b) lessonDialog(+b.dataset.lesson);
    });
    $('#prev').onclick = () => loadStudent(week.prev);
    $('#next').onclick = () => loadStudent(week.next);
    $('#todayBtn').onclick = () => loadStudent(null);
    mqMobile.addEventListener('change', render);
    // Takvimi güncel tut
    setInterval(() => { if (!dlg.open && !document.hidden) loadStudent(); }, 60000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && !dlg.open) loadStudent(); });
    loadStudent(null);
  }

  /* ================================================================
   *  ÖĞRETMEN
   * ================================================================ */
  const HINTS = {
    date: 'Bir saate tıklayarak <b>yalnızca bu hafta</b> için açın veya kapatın. Gün ya da saat başlığına tıklayarak tüm satırı/sütunu değiştirebilirsiniz.',
    week: 'Burada yaptığınız değişiklikler <b>her hafta</b> tekrarlanır (ör. her pazartesi 09:00 kapalı). Belirli bir haftayı ayrıca “Bu haftayı düzenle” ile değiştirebilirsiniz.',
    add: 'Telefonla/mesajla ders alan bir öğrenciyi eklemek için bir saate tıklayın. İsterseniz dersi her hafta tekrarlatabilirsiniz. Size öğrenciye gönderebileceğiniz bir bağlantı verilir.',
  };

  let adminLessons = [];
  let teacherName = '';

  /* --- tarih yardımcıları (UTC ile, saat dilimi kayması olmadan) --- */
  const DAYS = ['Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi', 'Pazar'];
  const toD = (s) => new Date(s + 'T00:00:00Z');
  const addDays = (s, n) => { const d = toD(s); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const isoDow = (s) => ((toD(s).getUTCDay() + 6) % 7) + 1;

  /* --- WhatsApp --- */
  // "0532 123 45 67", "532...", "+90 532..." → 905321234567
  function waNumber(contact) {
    if (!contact || /@/.test(contact)) return '';
    const d = String(contact).replace(/\D/g, '');
    if (d.length === 10 && d[0] === '5') return '90' + d;
    if (d.length === 11 && d[0] === '0') return '9' + d;
    if (d.length >= 11 && d.length <= 15) return d;
    return '';
  }

  function shareHtml({ key, name, contact, title, lines, all }) {
    const link = studentUrl() + '#k=' + key;
    let msg = `Merhaba ${name},\n${title}\n`;
    if (lines && lines.length) msg += lines.map((l) => '• ' + l).join('\n') + '\n';
    if (all && all.length && (!lines || all.join() !== lines.join())) {
      msg += '\nTüm yaklaşan dersleriniz:\n' + all.map((l) => '• ' + l).join('\n') + '\n';
    }
    msg += `\nDerslerinizi görmek için bu bağlantıyı açın (kimseyle paylaşmayın):\n${link}`;
    if (teacherName) msg += `\n\n${teacherName}`;
    const n = waNumber(contact);
    const href = `https://wa.me/${n}?text=${encodeURIComponent(msg)}`;
    return `<div class="sharebox">
      <a class="btn wa" href="${esc(href)}" target="_blank" rel="noopener">
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.2-.4.3-.4.8-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6.5-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.2-1.2-.1-.1-.3-.2-.5-.3Z"/></svg>
        WhatsApp ile gönder</a>
      <small class="sub">${n ? esc(contact) + ' numarasına gönderilecek' : 'Kayıtlı telefon yok, WhatsApp’ta kişiyi siz seçeceksiniz'}</small>
      <details><summary>Mesajı ve bağlantıyı gör</summary>
        <textarea readonly rows="7">${esc(msg)}</textarea>
        <div class="linkbox"><input readonly value="${esc(link)}"><button type="button" class="btn" data-copy>Kopyala</button></div>
      </details>
    </div>`;
  }

  async function loadAdmin(start = currentStart) {
    try {
      const r = await api('admin_week', { start });
      renderLessons(r.lessons);
      setWeek(r.week);
    } catch (e) {
      if (e.status === 401) return logout();
      toast(e.message, 'err');
    }
  }

  function renderLessons(list) {
    adminLessons = list;
    const box = $('#lessons');
    if (!list.length) { box.innerHTML = '<p class="sub">Henüz yaklaşan ders yok.</p>'; return; }
    box.innerHTML = `<ul class="lessonlist">${list
      .map((l) => `<li><span><b>${esc(l.name)}</b><small>${esc(l.label)}${l.contact ? ' · ' + esc(l.contact) : ''}</small>
        ${l.note ? `<small class="note">“${esc(l.note)}”</small>` : ''}</span>
        <button type="button" class="btn small" data-goto="${l.date}" data-h="${l.hour}">Göster</button></li>`)
      .join('')}</ul>`;
  }

  async function setStates(cells, state) {
    if (!cells.length) return;
    // Önce ekranda güncelle (hızlı his), sonra kaydet
    for (const { date, hour } of cells) {
      const c = week.cells[date][hour];
      if (adminMode === 'week') { c.w = state; if (!c.d) c.e = state; }
      else { c.e = state; c.d = state !== c.w; }
    }
    render();
    try {
      const r = await api('admin_set', { scope: adminMode, cells, state, start: currentStart });
      setWeek(r.week);
    } catch (e) {
      toast(e.message, 'err');
      loadAdmin();
    }
  }

  function editableCells(filter) {
    const out = [];
    for (const d of week.days) for (const hr of week.hours) {
      const c = week.cells[d.date][hr.h];
      if (!filter(d.date, hr.h) || c.b || (adminMode === 'date' && c.past)) continue;
      out.push({ date: d.date, hour: hr.h, cur: adminMode === 'week' ? c.w : c.e });
    }
    return out;
  }

  function bulkToggle(filter) {
    const cells = editableCells(filter);
    if (!cells.length) return;
    const target = cells.some((c) => c.cur === 'open') ? 'closed' : 'open';
    setStates(cells.map(({ date, hour }) => ({ date, hour })), target);
  }

  function bookingDialog(date, h) {
    const b = week.cells[date][h].b;
    openDialog(
      `<h3>${esc(b.name)}</h3><p class="slotlbl">${esc(slotLabel(date, h))}</p>
       <dl class="info">${b.contact ? `<dt>İletişim</dt><dd>${esc(b.contact)}</dd>` : ''}${b.note ? `<dt>Not</dt><dd>${esc(b.note)}</dd>` : ''}
         ${b.series ? '<dt>Tekrar</dt><dd><i class="rep">↻</i> Her hafta</dd>' : ''}</dl>
       <div class="actions grid2">
         <button type="button" class="btn" id="editBtn">✎ Değiştir / taşı</button>
         <button type="button" class="btn" id="sendBtn">WhatsApp’tan bağlantı gönder</button>
       </div>
       <div class="actions stack">${cancelButtons(b.series)}
       <button type="button" class="btn primary" data-close>Kapat</button></div>`,
      (root) => {
        $('#editBtn', root).onclick = () => editDialog(b, date, h);
        $('#sendBtn', root).onclick = async (e) => {
          e.target.disabled = true;
          try {
            const r = await api('admin_link', { id: b.id });
            openDialog(`<h3>Bağlantıyı gönder</h3><p class="sub">${esc(r.name)} için yeni bir kişisel bağlantı oluşturuldu. Öğrencinin eski bağlantısı da çalışmaya devam eder.</p>
              ${shareHtml({ ...r, title: 'Ders takviminiz:', lines: r.all })}
              <div class="actions"><button type="button" class="btn primary" data-close>Kapat</button></div>`);
          } catch (err) { toast(err.message, 'err'); e.target.disabled = false; }
        };
        bindCancel(root, async (all) => {
          try {
            const r = await api('admin_cancel', { id: b.id, all, start: currentStart });
            renderLessons(r.lessons);
            setWeek(r.week);
            toast('Ders iptal edildi, saat yeniden açıldı.', 'ok');
          } catch (e) { toast(e.message, 'err'); }
          closeDialog();
        });
      }
    );
  }

  /* --- Bir veya birden çok dersi değiştir / taşı --- */
  function editDialog(b, date, h) {
    let list = b.series ? adminLessons.filter((l) => l.series === b.series) : [];
    if (!list.some((l) => l.id === b.id)) list = [{ id: b.id, date, hour: h, label: slotLabel(date, h) }, ...list];
    const hourOpts = week.hours.map((x) => `<option value="${x.h}"${x.h === h ? ' selected' : ''}>${x.label}–${x.end}</option>`).join('');
    const dayOpts = DAYS.map((d, i) => `<option value="${i + 1}"${i + 1 === isoDow(date) ? ' selected' : ''}>${d}</option>`).join('');
    const picker = list.length > 1
      ? `<div class="pick"><b>Hangi dersler değişsin?</b>
          <div class="quick"><button type="button" class="chip" data-q="one">Sadece bu</button>
            <button type="button" class="chip" data-q="after">Bu ve sonrakiler</button>
            <button type="button" class="chip" data-q="all">Tümü</button></div>
          <ul class="checklist">${list.map((l) => `<li><label><input type="checkbox" name="sel" value="${l.id}" data-date="${l.date}"${l.id === b.id ? ' checked' : ''}>
            <span>${esc(l.label)}</span></label></li>`).join('')}</ul></div>`
      : `<input type="checkbox" name="sel" value="${b.id}" data-date="${date}" checked hidden>`;

    openDialog(
      `<h3>Dersi değiştir</h3><p class="slotlbl">${esc(b.name)}</p>
      <form id="editForm" class="form">
        ${picker}
        <fieldset class="when"><legend>Yeni zaman</legend>
          <div class="row one"><label>Tarih <input type="date" name="date" value="${date}" required></label>
            <label>Saat <select name="hour1">${hourOpts}</select></label></div>
          <div class="row many" hidden><label>Gün <select name="dow">${dayOpts}</select></label>
            <label>Saat <select name="hourN">${hourOpts}</select></label>
            <p class="hint">Seçilen her ders kendi haftası içinde bu gün ve saate taşınır.</p></div>
        </fieldset>
        <details class="moreinfo"><summary>Öğrenci bilgilerini düzenle</summary>
          <label>Ad soyad <input name="fullname" maxlength="60" value="${esc(b.name)}"></label>
          <label>Telefon veya e-posta <input name="contact" maxlength="100" value="${esc(b.contact || '')}"></label>
          <label>Not <textarea name="note" rows="2" maxlength="300">${esc(b.note || '')}</textarea></label>
        </details>
        <div class="actions"><button type="button" class="btn ghost" data-close>Vazgeç</button><button class="btn primary">Kaydet</button></div>
      </form>`,
      (root) => {
        const f = $('#editForm', root);
        const el = f.elements;
        const boxes = () => $$('[name=sel]', f);
        const selected = () => boxes().filter((x) => x.checked);
        const sync = () => {
          const many = selected().length > 1;
          $('.row.one', f).hidden = many;
          $('.row.many', f).hidden = !many;
          el.date.required = !many;
        };
        f.addEventListener('change', (e) => { if (e.target.name === 'sel') sync(); });
        $$('[data-q]', f).forEach((btn) => (btn.onclick = () => {
          const q = btn.dataset.q;
          boxes().forEach((x) => (x.checked = q === 'all' || +x.value === b.id || (q === 'after' && x.dataset.date >= date)));
          sync();
        }));
        sync();

        f.addEventListener('submit', async (ev) => {
          ev.preventDefault();
          const sel = selected();
          if (!sel.length) return toast('En az bir ders seçin.', 'err');
          const many = sel.length > 1;
          const moves = sel.map((x) => many
            ? { id: +x.value, date: addDays(x.dataset.date, +el.dow.value - isoDow(x.dataset.date)), hour: +el.hourN.value }
            : { id: +x.value, date: el.date.value, hour: +el.hour1.value });
          const payload = { moves, start: currentStart };
          if (el.fullname.value.trim() !== b.name || el.contact.value.trim() !== (b.contact || '') || el.note.value.trim() !== (b.note || '')) {
            Object.assign(payload, { name: el.fullname.value, contact: el.contact.value, note: el.note.value });
          }
          const btn = f.querySelector('.primary');
          btn.disabled = true;
          try {
            const r = await api('admin_move', payload);
            renderLessons(r.lessons);
            setWeek(r.week);
            const title = r.changed.length > 1 ? 'Ders saatleriniz güncellendi. Yeni zamanlar:' : 'Ders saatiniz güncellendi. Yeni zaman:';
            openDialog(`<div class="success"><div class="check">✓</div><h3>Değişiklik kaydedildi</h3>
              <ul class="datelist">${r.changed.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>
              <p>Öğrencinize yeni zamanı ve kişisel bağlantısını gönderin:</p>
              ${shareHtml({ ...r, title, lines: r.changed })}
              <div class="actions"><button type="button" class="btn primary" data-close>Tamam</button></div></div>`);
          } catch (e) {
            toast(e.message, 'err');
            btn.disabled = false;
          }
        });
      }
    );
  }

  function addDialog(date, h) {
    openDialog(
      `<h3>Öğrenci ekle</h3><p class="slotlbl">${esc(slotLabel(date, h))}</p>
      <form id="addForm" class="form">
        <label>Öğrencinin adı soyadı <input name="fullname" required minlength="2" maxlength="60"></label>
        <label>Telefon <em>WhatsApp’tan bağlantı göndermek için</em><input name="contact" maxlength="100" inputmode="tel" placeholder="05xx xxx xx xx"></label>
        <label>Not <em>isteğe bağlı</em><textarea name="note" maxlength="300" rows="2"></textarea></label>
        ${repeatField(date, h, 52, 12)}
        <div class="actions"><button type="button" class="btn ghost" data-close>Vazgeç</button><button class="btn primary">Ekle</button></div>
      </form>`,
      (root) => {
        const f = $('#addForm', root);
        f.elements.fullname.focus();
        bindRepeat(f);
        f.addEventListener('submit', async (ev) => {
          ev.preventDefault();
          f.querySelector('.primary').disabled = true;
          try {
            const el = f.elements;
            const r = await api('admin_book', { date, hour: h, name: el.fullname.value, contact: el.contact.value, note: el.note.value, repeat: repeatValue(f), start: currentStart });
            renderLessons(r.lessons);
            setWeek(r.week);
            openDialog(`<div class="success"><div class="check">✓</div><h3>${r.booking.count > 1 ? 'Dersler eklendi' : 'Ders eklendi'}</h3>${resultHtml(r.booking)}
              <p>Bağlantıyı öğrencinize gönderin. Açtığında derslerini kendi adıyla görür:</p>
              ${shareHtml({ key: r.key, name: r.name, contact: r.contact, title: 'Ders kaydınız oluşturuldu:', lines: r.booking.labels })}
              <div class="actions"><button type="button" class="btn primary" data-close>Tamam</button></div></div>`);
          } catch (e) {
            toast(e.message, 'err');
            f.querySelector('.primary').disabled = false;
          }
        });
      }
    );
  }

  const studentUrl = () => new URL('./', location.href).href;

  function setMode(m) {
    adminMode = m;
    document.body.dataset.edit = m;
    $$('.seg button').forEach((b) => b.classList.toggle('on', b.dataset.mode === m));
    $('#modeHint').innerHTML = HINTS[m];
    render();
  }

  function logout() {
    adminPw = '';
    store.del('dt.pw');
    $('#panel').hidden = true;
    $('#login').hidden = false;
  }

  async function showPanel() {
    $('#login').hidden = true;
    $('#panel').hidden = false;
    $('#shareLink').value = studentUrl();
    setMode(adminMode);
    api('admin_login').then((r) => (teacherName = r.site.teacher)).catch(() => {});
    await loadAdmin(null);
  }

  function initAdmin() {
    $('#loginForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const btn = e.target.querySelector('button');
      btn.disabled = true;
      adminPw = e.target.elements.pw.value;
      try {
        await api('admin_login');
        store.set('dt.pw', adminPw);
        e.target.reset();
        showPanel();
      } catch (err) {
        adminPw = '';
        toast(err.message, 'err');
      }
      btn.disabled = false;
    });

    $('#grid').addEventListener('click', (e) => {
      const dayTh = e.target.closest('th[data-day]');
      const rowTh = e.target.closest('th[data-row]');
      if (adminMode !== 'add' && dayTh) return bulkToggle((d) => d === dayTh.dataset.day);
      if (adminMode !== 'add' && rowTh) return bulkToggle((d, h) => h === +rowTh.dataset.row);
      const b = e.target.closest('button.cell');
      if (!b) return;
      const date = b.dataset.date;
      const h = +b.dataset.hour;
      if (b.classList.contains('booked')) return bookingDialog(date, h);
      if (adminMode === 'add') return addDialog(date, h);
      const c = week.cells[date][h];
      const cur = adminMode === 'week' ? c.w : c.e;
      setStates([{ date, hour: h }], cur === 'open' ? 'closed' : 'open');
    });

    $('#lessons').addEventListener('click', async (e) => {
      const b = e.target.closest('[data-goto]');
      if (!b) return;
      await loadAdmin(b.dataset.goto);
      const cell = $(`#grid [data-date="${b.dataset.goto}"][data-hour="${b.dataset.h}"]`);
      if (cell) {
        cell.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
        cell.classList.add('flash');
      }
    });

    $$('.seg button').forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));
    $('#prev').onclick = () => loadAdmin(week.prev);
    $('#next').onclick = () => loadAdmin(week.next);
    $('#todayBtn').onclick = () => loadAdmin(null);
    $('#logoutBtn').onclick = logout;
    $('#printBtn').onclick = () => window.print();
    setInterval(() => { if (!dlg.open && !document.hidden && adminPw) loadAdmin(); }, 60000);

    if (adminPw) showPanel();
  }

  MODE === 'admin' ? initAdmin() : initStudent();
})();
