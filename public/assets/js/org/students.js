import { org } from './api.js';
import { esc, toast, dialog, confirmDialog, busy } from './ui.js';
import { formatDate, formatDuration, scoreBadge } from '../util.js';
import { gradeLabel } from '../catalog.js';

// Student accounts. When email reset is not set up, the organizer gives a temporary password here.
export async function studentsView(el, _params, _ctx, alive) {
  const { students } = await org.get('/students');
  if (!alive()) return;
  let q = '';
  const draw = () => {
    const needle = q.toLocaleLowerCase('kk');
    const list = students.filter((s) => !needle || `${s.display_name} ${s.email || ''} ${s.username}`.toLocaleLowerCase('kk').includes(needle));
    el.querySelector('[data-rows]').innerHTML = list.length
      ? list
          .map(
            (s) => `<li class="o-row" data-id="${s.id}">
              <span class="o-row-icon">${esc(s.display_name.slice(0, 1).toUpperCase())}</span>
              <div class="o-row-body"><a href="/organizer/students/${s.id}" data-link title="Прогресін ашу"><b>${esc(s.display_name)}</b></a>${s.reset_requested_at ? `<span class="o-reset-ask">Құпиясөзді ұмытты · ${esc(formatDate(s.reset_requested_at))}</span>` : ''}<small>${esc(s.email || '@' + s.username)} · ${esc(formatDate(s.created_at).split(',')[0])} · ${s.attempts} тест тапсырған${s.reworks ? ` · ${s.reworks} рет қатемен жұмыс` : ''}</small></div>
              <div class="o-row-actions"><a class="btn btn-ghost btn-sm" href="/organizer/students/${s.id}" data-link>Прогресі</a><button type="button" class="btn btn-ghost btn-sm" data-reset>Уақытша құпиясөз беру</button></div>
            </li>`,
          )
          .join('')
      : '<p class="o-muted">Оқушы табылмады.</p>';
  };
  el.innerHTML = `
    <section class="o-card">
      <div class="o-card-head"><div><h2>Оқушылар · ${students.length}</h2>
        <p class="o-muted">Оқушы «Құпиясөзді ұмыттым» батырмасын басса және хат жіберілмесе, ол тізімнің басында «Құпиясөзді ұмытты» белгісімен тұрады. Оған осы жерден уақытша құпиясөз беріңіз. Оқушы кіргеннен кейін оны «Профиль» бетінде өзгертеді.</p></div></div>
      <label class="o-field o-search"><span class="visually-hidden">Іздеу</span><input type="search" data-q placeholder="Аты немесе пошта бойынша іздеу" /></label>
      <ol class="o-rows" data-rows></ol>
    </section>`;
  el.querySelector('[data-q]').addEventListener('input', (e) => {
    q = e.target.value.trim();
    draw();
  });
  el.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-reset]');
    if (!btn) return;
    const s = students.find((x) => x.id === Number(btn.closest('.o-row').dataset.id));
    if (!(await confirmDialog('Уақытша құпиясөз', `${s.display_name} үшін жаңа құпиясөз жасалады. Ескі құпиясөз жұмыс істемейді, барлық құрылғыдан шығарылады.`, { ok: 'Жасау' }))) return;
    await busy(btn, async () => {
      const { password } = await org.post(`/students/${s.id}/password`);
      await dialog({
        title: 'Уақытша құпиясөз',
        body: `<p>Оқушыға беріңіз (бұл терезе жабылғаннан кейін құпиясөз қайта көрсетілмейді):</p>
          <p class="o-temp-pass"><b>Кіру:</b> ${esc(s.email || s.username)}<br /><b>Құпиясөз:</b> <code>${esc(password)}</code></p>`,
        buttons: [{ label: 'Жабу', value: true, kind: 'primary' }],
      });
      s.reset_requested_at = null;
      draw();
      toast('Құпиясөз ауыстырылды.');
    });
  });
  draw();
}

// ─── One student: tests with results, books read, quizzes, mock exams ───

/** Active time as "2 сағ 15 мин" / "15 мин" / "0 мин". */
const hours = (sec) => {
  const m = Math.round((sec || 0) / 60);
  return m >= 60 ? `${Math.floor(m / 60)} сағ ${m % 60} мин` : `${m} мин`;
};
const day = (value) => (value ? formatDate(value) : '—');
const quizName = (t) => String(t || '').replace(/\s*\(QUIZ\)\s*$/i, '');
const BOOK_STATUS = { finished: ['Оқып бітірді', 'o-badge-on'], reading: ['Оқып жатыр', 'o-badge-warn'] };

const table = (head, rows, empty) =>
  rows.length
    ? `<div class="o-table-wrap"><table class="o-table"><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`
    : `<p class="o-muted">${empty}</p>`;

export async function studentView(el, [id], _ctx, alive) {
  let data;
  try {
    data = await org.get(`/students/${id}`);
  } catch (err) {
    if (err.status !== 404) throw err;
    if (!alive()) return;
    el.innerHTML = `<section class="o-card"><p>${esc(err.message || 'Оқушы табылмады.')}</p><a class="o-back" href="/organizer/students" data-link>← Оқушылар</a></section>`;
    return;
  }
  if (!alive()) return;
  const { student: st, summary: sm, tests, books, quizzes, mocks } = data;
  document.getElementById('o-title').textContent = st.display_name;
  document.title = `${st.display_name} · Организатор кабинеті`;

  const finished = tests.filter((t) => t.status === 'finished');
  const testRows = tests.map(
    (t) => `<tr>
      <td>${esc(day(t.at))}</td>
      <td><b>${esc(t.title)}</b>${t.topic_title && t.topic_title !== t.title ? `<br /><small class="o-muted">${esc(t.topic_title)}</small>` : ''}</td>
      <td>${t.status === 'finished' ? `${t.correct} / ${t.total}` : '—'}</td>
      <td>${t.status === 'finished' && t.max_score ? `${Math.round(t.score * 10) / 10} / ${t.max_score}` : '—'}</td>
      <td>${t.status === 'finished' ? esc(formatDuration(t.duration_sec)) : '—'}</td>
      <td>${t.status === 'finished' ? scoreBadge(t.percent) : '<span class="o-badge o-badge-off">Аяқталмаған</span>'}</td>
    </tr>`,
  );
  const bookRows = books.map((b) => {
    const [label, cls] = BOOK_STATUS[b.status] || ['', ''];
    const meta = [gradeLabel(b.grade), b.publisher].filter(Boolean).join(' | ');
    return `<tr>
      <td><b>${esc(b.title)}</b>${meta ? `<br /><small class="o-muted">${esc(meta)}</small>` : ''}</td>
      <td>${b.pages_read}${b.page_count ? ` / ${b.page_count}` : ''} бет</td>
      <td>${b.progress}%</td>
      <td>${esc(hours(b.reading_sec))}</td>
      <td>${esc(day(b.started_at))}</td>
      <td>${esc(day(b.last_opened_at))}</td>
      <td><span class="o-badge ${cls}">${label}</span></td>
    </tr>`;
  });
  const quizRows = quizzes.map(
    (q) => `<tr>
      <td>${esc(day(q.finished_at || q.started_at))}</td>
      <td><b>${esc(quizName(q.title))}</b></td>
      <td>${q.first_correct} / ${q.total}</td>
      <td>${q.wrong_answers}</td>
      <td>${esc(formatDuration(q.duration_sec))}</td>
      <td>${q.finished ? '<span class="o-badge o-badge-on">Аяқталды</span>' : `<span class="o-badge o-badge-warn">${q.done} / ${q.total}</span>`}</td>
    </tr>`,
  );
  const mockRows = mocks.map(
    (m) => `<tr>
      <td>${esc(day(m.created_at))}</td>
      <td>${m.variant ? `${m.variant}-нұсқа` : 'Сынақ'}</td>
      <td>${m.correct} / ${m.total}</td>
      <td><b>${Math.round(m.score * 10) / 10}</b> / ${m.max_score}</td>
      <td>${esc(formatDuration(m.duration_sec))}</td>
    </tr>`,
  );
  const stat = (num, label) => `<div class="o-stat"><b>${num}</b><span>${label}</span></div>`;

  el.innerHTML = `
    <a class="o-back o-back-top" href="/organizer/students" data-link>← Барлық оқушылар</a>
    <section class="o-card">
      <div class="o-card-head"><div><h2>${esc(st.display_name)}</h2>
        <p class="o-muted">${esc(st.login)} · тіркелген: ${esc(day(st.created_at).split(',')[0])} · соңғы белсенділік: ${data.last_activity_at ? esc(formatDate(data.last_activity_at.replace('T', ' ').slice(0, 19))) : '—'}</p></div></div>
      <div class="o-stats">
        ${stat(sm.tests_done, 'тест тапсырды')}
        ${stat(sm.finished, 'рет тапсырды')}
        ${stat(sm.average_percent === null ? '—' : `${sm.average_percent}%`, 'орташа нәтиже')}
        ${stat(sm.reworks, 'қатемен жұмыс')}
        ${stat(sm.books_opened, 'кітап ашты')}
        ${stat(sm.books_finished, 'кітап бітірді')}
        ${stat(esc(hours(sm.total_sec)), 'сайтта болды')}
        ${stat(esc(hours(sm.reading_sec)), 'кітап оқыды')}
      </div>
    </section>
    <section class="o-card">
      <div class="o-card-head"><h2>Тесттер · ${finished.length}${sm.unfinished ? ` <small class="o-muted">(+${sm.unfinished} аяқталмаған)</small>` : ''}</h2></div>
      ${table(['Күні', 'Тест', 'Дұрыс', 'Балл', 'Уақыт', 'Нәтиже'], testRows, 'Оқушы әлі тест тапсырған жоқ.')}
    </section>
    <section class="o-card">
      <div class="o-card-head"><div><h2>Оқыған кітаптары · ${books.length}</h2>
      <p class="o-muted">Бет оқылды деп саналады, егер оқушы оған бір күнде кемінде 30 секунд қараса. Беттердің 90%-ы оқылса, кітап бітті деп есептеледі.</p></div></div>
      ${table(['Кітап', 'Оқылған бет', 'Прогресс', 'Оқу уақыты', 'Алғаш ашты', 'Соңғы рет', 'Күйі'], bookRows, 'Оқушы әлі кітап ашқан жоқ.')}
    </section>
    ${quizzes.length ? `<section class="o-card"><div class="o-card-head"><h2>Quiz · ${quizzes.length}</h2></div>${table(['Күні', 'Quiz', 'Бірден дұрыс', 'Қате жауап', 'Уақыт', 'Күйі'], quizRows, '')}</section>` : ''}
    ${mocks.length ? `<section class="o-card"><div class="o-card-head"><h2>ҰБТ сынақ тесттері · ${mocks.length}</h2></div>${table(['Күні', 'Нұсқа', 'Дұрыс', 'Балл', 'Уақыт'], mockRows, '')}</section>` : ''}`;
}
