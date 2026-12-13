/*
 * Saath School Run — parents in the same society take turns driving their children to the same school.
 *   · Trust comes from the society circle (invite code), not from KYC: only members see a pool's children.
 *   · No money changes hands. A running "turns" balance keeps it fair: the driver earns one credit for every
 *     other family's child carried; each family spends one credit per child carried by someone else.
 *   · The roster picks the next driver automatically (volunteers first, then the lowest balance).
 *   · Gate-to-gate handover: the driver checks each child in (scan the child's card or tap) at pickup and
 *     out at drop; the parent gets a WhatsApp message at both points, and a late alert if a drop is overdue.
 * Runs on the server and in the browser demo, over the same store interface as service.js.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./engine'));
  else root.SaathSchoolRun = factory(root.SaathEngine);
})(typeof self !== 'undefined' ? self : this, function (E) {
  'use strict';

  function createSchoolRun(ctx) {
    const { S, now, id, user, must, fail, send, randomDigits, exposeOtp } = ctx;
    const DAY = 864e5, MIN = 6e4, AHEAD = 5;
    const first = n => String(n || '').split(' ')[0];
    const nm = c => E.BY_CODE[c]?.name || c;
    const pad = n => String(n).padStart(2, '0');
    const hm = ts => { const d = new Date(ts); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
    const ymd = ts => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
    const atOn = (date, hhmm) => { const [y, mo, d] = date.split('-').map(Number), [h, m] = hhmm.split(':').map(Number); return new Date(y, mo - 1, d, h, m).getTime(); };
    const isTime = s => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(s || ''));
    const isDate = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || ''));
    const dayName = date => new Date(atOn(date, '12:00')).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });

    const circlesOf = uid => S.find('members', { user_id: uid, status: 'active' }).map(m => m.circle_id);
    const poolOr404 = pid => S.get('pools', pid) || fail(404, 'NO_POOL', 'School run not found');
    const membersOf = pid => S.find('poolmembers', { pool_id: pid, status: 'active' }).sort((a, b) => a.joined_at - b.joined_at);
    const memberOf = (pid, uid) => S.find('poolmembers', { pool_id: pid, user_id: uid, status: 'active' })[0];
    const inCircle = (uid, circleId) => circlesOf(uid).includes(circleId);
    const places = p => {
      const gate = `${S.get('circles', p.circle_id)?.name || 'Society'} gate`;
      return p.direction === 'from_school' ? { pickup: p.school, drop: gate } : { pickup: gate, drop: p.school };
    };
    const cleanKids = kids => (Array.isArray(kids) ? kids : []).slice(0, 4).map(k => ({ name: String(k?.name || '').trim().slice(0, 24), grade: String(k?.grade || '').trim().slice(0, 12) })).filter(k => k.name.length >= 2);

    // ---------- turns balance (from completed runs) ----------
    function balances(pid) {
      const bal = {}, drives = {};
      for (const m of membersOf(pid)) { bal[m.user_id] = 0; drives[m.user_id] = 0; }
      for (const r of S.find('runs', { pool_id: pid, status: 'done' })) apply(bal, drives, r.driver_id, r.kids.filter(k => r.events.some(e => e.kid_id === k.kid_id && e.stage === 'dropped')));
      return { bal, drives };
    }
    function apply(bal, drives, driverId, kids) {
      drives[driverId] = (drives[driverId] || 0) + 1;
      for (const k of kids) if (k.parent_id !== driverId) { bal[driverId] = (bal[driverId] || 0) + 1; bal[k.parent_id] = (bal[k.parent_id] || 0) - 1; }
    }

    // ---------- roster ----------
    function schoolDays(p, from = now(), n = AHEAD) {
      const out = []; let t = from;
      for (let i = 0; out.length < n && i < 21; i++, t += DAY) {
        const date = ymd(t);
        if (!p.days.includes(new Date(atOn(date, '12:00')).getDay())) continue;
        if (atOn(date, p.time) + 2 * 3600e3 < from) continue; // today's run is long over
        out.push(date);
      }
      return out;
    }
    function kidsGoing(pid, date) {
      const out = [];
      for (const m of membersOf(pid)) if (!(m.kids_off || []).includes(date)) for (const k of m.kids) out.push({ kid_id: k.id, parent_id: m.user_id, name: k.name, grade: k.grade });
      return out;
    }
    // Choose drivers for one date: volunteers first, then lowest balance, fewest drives, longest member.
    function allocate(p, date, bal, drives) {
      const kids = kidsGoing(p.id, date);
      if (!kids.length) return { cars: [], unassigned: [] };
      const mem = membersOf(p.id);
      const order = mem.filter(m => m.can_drive && !(m.cant_drive || []).includes(date))
        .map((m, i) => ({ m, i, vol: (m.volunteer || []).includes(date) ? 0 : 1, own: kids.some(k => k.parent_id === m.user_id) ? 0 : 1 }))
        .sort((a, b) => a.vol - b.vol || a.own - b.own || (bal[a.m.user_id] || 0) - (bal[b.m.user_id] || 0) || (drives[a.m.user_id] || 0) - (drives[b.m.user_id] || 0) || a.i - b.i);
      const cars = [], left = [...kids];
      for (const { m } of order) {
        if (!left.length) break;
        const cap = Math.max(1, Math.min(7, m.seats || p.seats || 4));
        const mine = left.filter(k => k.parent_id === m.user_id), rest = left.filter(k => k.parent_id !== m.user_id);
        const load = [...mine, ...rest].slice(0, cap);
        for (const k of load) left.splice(left.indexOf(k), 1);
        cars.push({ driver_id: m.user_id, kids: load });
      }
      return { cars, unassigned: left };
    }
    // Projected roster for the coming school days; persisted runs (today / tomorrow) are shown as they are.
    function roster(p) {
      const { bal, drives } = balances(p.id), proj = { ...bal }, pd = { ...drives }, days = [];
      for (const date of schoolDays(p)) {
        const saved = S.find('runs', { pool_id: p.id, date }, r => r.status !== 'cancelled');
        let cars, unassigned = [];
        if (saved.length) cars = saved.map(r => ({ driver_id: r.driver_id, kids: r.kids, run_id: r.id, status: r.status }));
        else { const a = allocate(p, date, proj, pd); cars = a.cars || []; unassigned = a.unassigned || []; }
        for (const c of cars) apply(proj, pd, c.driver_id, c.kids);
        days.push({ date, at: atOn(date, p.time), cars, unassigned });
      }
      return { days, bal, drives };
    }
    // Fix the runs for today and tomorrow, so drivers get their reminder and can start.
    async function materialize(p, { notify = true } = {}) {
      const r = roster(p), horizon = ymd(now() + DAY);
      for (const d of r.days) {
        if (d.date > horizon || d.cars.some(c => c.run_id)) continue;
        for (const c of d.cars) {
          const run = { id: id('run'), pool_id: p.id, date: d.date, at: d.at, driver_id: c.driver_id, kids: c.kids, events: [], status: 'planned', created_at: now() };
          S.insert('runs', run);
          if (notify) await remindDriver(p, run);
        }
      }
    }
    async function remindDriver(p, run) {
      if (run.reminded_at) return;
      const u = S.get('users', run.driver_id), pl = places(p);
      const when = run.date === ymd(now()) ? 'today' : run.date === ymd(now() + DAY) ? 'tomorrow' : dayName(run.date);
      await send(u.phone, `Saath School Run: your turn ${when} at ${p.time} — ${pl.pickup} → ${pl.drop}. Children: ${run.kids.map(k => k.name).join(', ')}. Can't make it? Tap "I can't drive" in the app and the next parent is asked.`, 'school_turn');
      S.update('runs', run.id, { reminded_at: now() });
    }

    // ---------- views ----------
    function kidView(k, mine) { return { id: k.id, name: k.name, grade: k.grade, ...(mine ? { code: k.code } : {}) }; }
    function poolCard(p, uid) {
      const mem = membersOf(p.id), me = uid ? memberOf(p.id, uid) : null, c = S.get('circles', p.circle_id);
      return { id: p.id, school: p.school, area: p.area, areaName: nm(p.area), home: p.home, homeName: nm(p.home), direction: p.direction, time: p.time, days: p.days, seats: p.seats,
        circle: c ? { id: c.id, name: c.name } : null, families: mem.length, kids: mem.reduce((a, m) => a + m.kids.length, 0), drivers: mem.filter(m => m.can_drive).length, joined: !!me, ...places(p) };
    }
    function runView(r, uid, p) {
      const isDriver = r.driver_id === uid, d = S.get('users', r.driver_id), v = S.find('vehicles', { user_id: r.driver_id })[0];
      const kids = r.kids.filter(k => isDriver || k.parent_id === uid || memberOf(p.id, uid));
      return { id: r.id, date: r.date, at: r.at, status: r.status, isDriver, driver: { id: d.id, name: first(d.name) }, car: v ? { model: v.model, plate: v.plate, color: v.color } : null,
        kids: kids.map(k => { const ev = r.events.filter(e => e.kid_id === k.kid_id); const b = ev.find(e => e.stage === 'boarded'), dr = ev.find(e => e.stage === 'dropped');
          return { id: k.kid_id, name: k.name, grade: k.grade, mine: k.parent_id === uid, parent: first(S.get('users', k.parent_id)?.name), boardedAt: b?.at || null, droppedAt: dr?.at || null, how: b?.how || null }; }),
        live: r.status === 'started' && r.last_at ? { lat: r.last_lat, lng: r.last_lng, at: r.last_at } : null, startedAt: r.started_at || null, doneAt: r.done_at || null };
    }

    // ---------- API ----------
    async function listPools(uid) {
      const mine = uid ? circlesOf(uid) : [];
      const societies = mine.map(c => S.get('circles', c)).filter(c => c && c.kind === 'society');
      const pools = S.find('pools', { active: 1 }, p => mine.includes(p.circle_id)).map(p => poolCard(p, uid)).sort((a, b) => b.joined - a.joined || a.time.localeCompare(b.time));
      const today = [];
      if (uid) for (const p of S.find('pools', { active: 1 }, p => memberOf(p.id, uid))) {
        await materialize(p);
        for (const r of S.find('runs', { pool_id: p.id, date: ymd(now()) }, r => r.status !== 'cancelled' && (r.driver_id === uid || r.kids.some(k => k.parent_id === uid)))) today.push({ pool: poolCard(p, uid), run: runView(r, uid, p) });
      }
      return { societies: societies.map(c => ({ id: c.id, name: c.name })), pools, today, demo: !!exposeOtp };
    }
    async function createPool(uid, { circleId, school, area, home, direction, time, days, seats, kids, canDrive }) {
      user(uid);
      const c = S.get('circles', circleId);
      must(c && c.kind === 'society', 400, 'SOCIETY', 'Choose your society — school runs are only shared inside a society');
      must(inCircle(uid, c.id), 403, 'NOT_MEMBER', 'Join your society on Saath first');
      school = String(school || '').trim().slice(0, 60);
      must(school.length >= 3, 400, 'SCHOOL', 'Enter the school name');
      must(E.BY_CODE[area], 400, 'AREA', 'Choose the area the school is in');
      must(!home || E.BY_CODE[home], 400, 'HOME', 'Choose the area your society is in');
      must(['to_school', 'from_school'].includes(direction || 'to_school'), 400, 'DIRECTION', 'Choose morning drop or afternoon pickup');
      must(isTime(time), 400, 'TIME', 'Set the time, e.g. 07:45');
      days = [...new Set((Array.isArray(days) && days.length ? days : [1, 2, 3, 4, 5]).map(Number).filter(d => d >= 0 && d <= 6))].sort();
      must(!S.find('pools', { circle_id: c.id, active: 1 }, p => p.school.toLowerCase() === school.toLowerCase() && p.direction === (direction || 'to_school') && p.time === time).length, 409, 'EXISTS', 'This school run already exists — join it instead');
      const p = { id: id('pool'), circle_id: c.id, school, area, home: home || null, direction: direction || 'to_school', time, days, seats: Math.max(1, Math.min(7, Number(seats) || 4)), created_by: uid, active: 1, created_at: now() };
      S.insert('pools', p);
      if (cleanKids(kids).length) await joinPool(uid, p.id, { kids, canDrive, seats });
      return poolDetail(uid, p.id);
    }
    async function joinPool(uid, pid, { kids, canDrive = true, seats } = {}) {
      const p = poolOr404(pid);
      must(inCircle(uid, p.circle_id), 403, 'NOT_MEMBER', 'Only members of this society can join its school runs');
      kids = cleanKids(kids);
      must(kids.length, 400, 'KIDS', "Add your child's name");
      const row = { kids: kids.map(k => ({ id: id('kid'), ...k, code: 'SRK-' + randomDigits(8) })), can_drive: canDrive ? 1 : 0, seats: Math.max(1, Math.min(7, Number(seats) || p.seats)), status: 'active' };
      const ex = S.find('poolmembers', { pool_id: pid, user_id: uid })[0];
      if (ex) S.update('poolmembers', ex.id, { ...row, kids: [...(ex.status === 'active' ? ex.kids : []), ...row.kids].slice(0, 4) });
      else S.insert('poolmembers', { id: id('pm'), pool_id: pid, user_id: uid, ...row, kids_off: [], cant_drive: [], volunteer: [], joined_at: now() });
      await replanOpen(p, null);
      return poolDetail(uid, pid);
    }
    async function leavePool(uid, pid) {
      const p = poolOr404(pid), m = memberOf(pid, uid);
      if (m) { S.update('poolmembers', m.id, { status: 'left' }); await replanOpen(p, null); }
      return { ok: true };
    }
    async function poolDetail(uid, pid) {
      const p = poolOr404(pid), me = memberOf(pid, uid);
      must(inCircle(uid, p.circle_id), 403, 'NOT_MEMBER', 'Only members of this society can see this school run');
      const card = poolCard(p, uid);
      if (!me) return { pool: card, joined: false };
      await materialize(p);
      const r = roster(p), mem = membersOf(pid);
      const name = u => first(S.get('users', u)?.name);
      return { pool: card, joined: true,
        me: { kids: me.kids.map(k => kidView(k, true)), canDrive: !!me.can_drive, seats: me.seats, balance: r.bal[uid] || 0, drives: r.drives[uid] || 0, kidsOff: me.kids_off || [], cantDrive: me.cant_drive || [], volunteer: me.volunteer || [] },
        families: mem.map(m => ({ id: m.user_id, name: name(m.user_id), you: m.user_id === uid, kids: m.kids.map(k => ({ name: k.name, grade: k.grade })), canDrive: !!m.can_drive, balance: r.bal[m.user_id] || 0, drives: r.drives[m.user_id] || 0 })),
        roster: r.days.map(d => ({ date: d.date, label: dayName(d.date), at: d.at, unassigned: d.unassigned.map(k => k.name),
          cars: d.cars.map(c => ({ driver: { id: c.driver_id, name: name(c.driver_id), you: c.driver_id === uid }, kids: c.kids.map(k => ({ name: k.name, mine: k.parent_id === uid })), runId: c.run_id || null, status: c.status || 'planned' })),
          myKidsOff: (me.kids_off || []).includes(d.date), iCantDrive: (me.cant_drive || []).includes(d.date), iVolunteer: (me.volunteer || []).includes(d.date) })),
        runs: S.find('runs', { pool_id: pid }, x => x.status !== 'cancelled' && x.date >= ymd(now() - DAY)).sort((a, b) => a.at - b.at).map(x => runView(x, uid, p)),
        history: S.find('runs', { pool_id: pid, status: 'done' }).sort((a, b) => b.at - a.at).slice(0, 6).map(x => ({ date: x.date, label: dayName(x.date), driver: name(x.driver_id), kids: x.kids.length })) };
    }
    // Re-plan any not-yet-started runs (on/after `onlyDate` if given) after a change, and tell drivers who changed.
    async function replanOpen(p, onlyDate) {
      const open = S.find('runs', { pool_id: p.id, status: 'planned' }, r => r.date >= ymd(now()) && (!onlyDate || r.date === onlyDate));
      const before = {};
      const told = {};
      for (const r of open) { (before[r.date] ||= []).push(r.driver_id); if (r.reminded_at) (told[r.date] ||= []).push(r.driver_id); S.update('runs', r.id, { status: 'cancelled' }); }
      await materialize(p, { notify: false });
      for (const r of S.find('runs', { pool_id: p.id, status: 'planned' }, r => !r.reminded_at && !before[r.date])) await remindDriver(p, r);
      for (const date of Object.keys(before)) {
        const now_ = S.find('runs', { pool_id: p.id, date, status: 'planned' });
        for (const r of now_) if ((told[date] || []).includes(r.driver_id)) S.update('runs', r.id, { reminded_at: now() }); else await remindDriver(p, r);
        for (const old of before[date]) if (!now_.some(r => r.driver_id === old)) await send(S.get('users', old).phone, `Saath School Run: you're no longer driving on ${dayName(date)} — ${now_.map(r => first(S.get('users', r.driver_id).name)).join(' & ') || 'no car needed'} will take the children.`, 'school_change');
      }
    }
    async function setDay(uid, pid, { date, kidsOff, cantDrive, volunteer }) {
      const p = poolOr404(pid), m = memberOf(pid, uid);
      must(m, 403, 'NOT_IN_POOL', 'Join this school run first');
      must(isDate(date) && date >= ymd(now()), 400, 'DATE', 'Choose a coming school day');
      must(!S.find('runs', { pool_id: pid, date }, r => ['started', 'done'].includes(r.status)).length, 409, 'STARTED', "That day's run has already started");
      const tog = (list, on) => { const s = new Set(list || []); on ? s.add(date) : s.delete(date); return [...s].filter(d => d >= ymd(now())).sort(); };
      const patch = {};
      if (kidsOff !== undefined) patch.kids_off = tog(m.kids_off, !!kidsOff);
      if (cantDrive !== undefined) { patch.cant_drive = tog(m.cant_drive, !!cantDrive); if (cantDrive) patch.volunteer = tog(m.volunteer, false); }
      if (volunteer !== undefined) { must(m.can_drive, 400, 'NO_DRIVE', 'Turn on "I can drive" first'); patch.volunteer = tog(m.volunteer, !!volunteer); if (volunteer) patch.cant_drive = tog(m.cant_drive, false); }
      S.update('poolmembers', m.id, patch);
      await replanOpen(p, date);
      return poolDetail(uid, pid);
    }
    async function updateMe(uid, pid, { canDrive, seats }) {
      const p = poolOr404(pid), m = memberOf(pid, uid);
      must(m, 403, 'NOT_IN_POOL', 'Join this school run first');
      S.update('poolmembers', m.id, { ...(canDrive !== undefined ? { can_drive: canDrive ? 1 : 0 } : {}), ...(seats ? { seats: Math.max(1, Math.min(7, Number(seats))) } : {}) });
      await replanOpen(p, null);
      return poolDetail(uid, pid);
    }
    function runFor(uid, runId, driverOnly = true) {
      const r = S.get('runs', runId) || fail(404, 'NO_RUN', 'Run not found');
      if (driverOnly) must(r.driver_id === uid, 403, 'NOT_DRIVER', 'Only the driver on turn can do this');
      return { r, p: poolOr404(r.pool_id) };
    }
    const parentPhones = r => [...new Set(r.kids.map(k => k.parent_id))].filter(x => x !== r.driver_id).map(x => S.get('users', x).phone);
    async function startRun(uid, runId) {
      const { r, p } = runFor(uid, runId);
      must(r.status === 'planned', 409, 'STATE', r.status === 'started' ? 'Already started' : 'This run is over');
      must(exposeOtp || r.at - now() < 90 * MIN, 400, 'EARLY', `You can start from ${hm(r.at - 90 * MIN)}`);
      S.update('runs', r.id, { status: 'started', started_at: now() });
      const d = first(S.get('users', uid).name), v = S.find('vehicles', { user_id: uid })[0], pl = places(p);
      for (const ph of parentPhones(r)) await send(ph, `Saath School Run: ${d} has started today's run to ${pl.drop}${v ? ` in a ${v.color} ${v.model} (${v.plate})` : ''}. You'll get a message when your child gets in and when they're dropped.`, 'school_start');
      return runView(S.get('runs', r.id), uid, p);
    }
    async function checkin(uid, runId, { kidId, code, stage }) {
      const { r, p } = runFor(uid, runId);
      must(r.status === 'started', 409, 'STATE', r.status === 'planned' ? 'Start the run first' : 'This run is over');
      must(['boarded', 'dropped'].includes(stage), 400, 'STAGE', 'Choose in car or dropped');
      let kid = null, how = 'tap';
      if (code) {
        const mem = membersOf(p.id), hit = mem.flatMap(m => m.kids).find(k => k.code === String(code).trim());
        kid = hit && r.kids.find(k => k.kid_id === hit.id);
        must(kid, 400, 'WRONG_CHILD', hit ? `${hit.name} isn't in your car today` : "That card isn't from this school run");
        how = 'scan';
      } else kid = r.kids.find(k => k.kid_id === kidId) || fail(404, 'NO_KID', 'Child not in this run');
      const has = s => r.events.some(e => e.kid_id === kid.kid_id && e.stage === s);
      must(!has(stage), 409, 'DONE', stage === 'boarded' ? `${kid.name} is already in the car` : `${kid.name} is already dropped`);
      if (stage === 'dropped') must(has('boarded'), 400, 'NOT_BOARDED', `Check ${kid.name} into the car first`);
      const events = [...r.events, { kid_id: kid.kid_id, stage, at: now(), how }];
      const allDropped = r.kids.every(k => events.some(e => e.kid_id === k.kid_id && e.stage === 'dropped'));
      S.update('runs', r.id, { events, ...(allDropped ? { status: 'done', done_at: now() } : {}) });
      const d = first(S.get('users', uid).name), v = S.find('vehicles', { user_id: uid })[0], pl = places(p);
      if (kid.parent_id !== uid) {
        const msg = stage === 'boarded'
          ? `Saath School Run: ${kid.name} is in ${d}'s car${v ? ` (${v.plate})` : ''} at ${pl.pickup}, ${hm(now())}${how === 'scan' ? ' — card scanned' : ''}.`
          : `Saath School Run: ${kid.name} has been dropped at ${pl.drop} at ${hm(now())} by ${d}. ✅`;
        await send(S.get('users', kid.parent_id).phone, msg, stage === 'boarded' ? 'school_boarded' : 'school_dropped');
      }
      if (allDropped) {
        const others = new Set(r.kids.filter(k => k.parent_id !== uid).map(k => k.parent_id)).size;
        await send(S.get('users', uid).phone, `Saath School Run: all children dropped — thanks, ${d}! You earned ${r.kids.filter(k => k.parent_id !== uid).length} turn credit${r.kids.filter(k => k.parent_id !== uid).length === 1 ? '' : 's'} from ${others} famil${others === 1 ? 'y' : 'ies'}.`, 'school_done');
      }
      return runView(S.get('runs', r.id), uid, p);
    }
    async function runLocation(uid, runId, { lat, lng }) {
      const { r } = runFor(uid, runId);
      must(r.status === 'started', 409, 'STATE', 'Run not started');
      must(Number.isFinite(+lat) && Number.isFinite(+lng), 400, 'LOCATION', 'Bad location');
      S.update('runs', r.id, { last_lat: +lat, last_lng: +lng, last_at: now() });
      return { ok: true };
    }
    async function getRun(uid, runId) {
      const r = S.get('runs', runId) || fail(404, 'NO_RUN', 'Run not found'), p = poolOr404(r.pool_id);
      must(r.driver_id === uid || memberOf(p.id, uid), 403, 'FORBIDDEN', 'Not your school run');
      return runView(r, uid, p);
    }
    // Demo only: a practice run right now with today's children, so the flow can be tried on any day.
    async function practiceRun(uid, pid) {
      must(exposeOtp, 404, 'NOT_AVAILABLE', 'Not available');
      const p = poolOr404(pid), m = memberOf(pid, uid);
      must(m && m.can_drive, 400, 'NO_DRIVE', 'Join as a parent who can drive');
      const date = ymd(now()), all = kidsGoing(pid, date), kids = [...all.filter(k => k.parent_id === uid), ...all.filter(k => k.parent_id !== uid)].slice(0, Math.max(1, m.seats));
      for (const r of S.find('runs', { pool_id: pid, date }, r => r.status === 'planned')) S.update('runs', r.id, { status: 'cancelled' });
      const run = { id: id('run'), pool_id: pid, date, at: now() + 5 * MIN, driver_id: uid, kids, events: [], status: 'planned', practice: 1, reminded_at: now(), created_at: now() };
      S.insert('runs', run);
      return poolDetail(uid, pid);
    }

    // ---------- every minute ----------
    async function tick(t = now()) {
      for (const p of S.find('pools', { active: 1 })) {
        // Evening before (from 6 pm) — and on the morning itself — fix the run and remind the driver.
        const h = new Date(t).getHours();
        if (h >= 18 || (h >= 5 && atOn(ymd(t), p.time) > t)) await materialize(p);
        for (const r of S.find('runs', { pool_id: p.id, status: 'started' })) {
          // Late-drop alert: a child got in but hasn't been dropped 75 minutes after the start time.
          if (!r.late_alerted && t > Math.max(r.at, r.started_at || 0) + 75 * MIN) {
            const stuck = r.kids.filter(k => r.events.some(e => e.kid_id === k.kid_id && e.stage === 'boarded') && !r.events.some(e => e.kid_id === k.kid_id && e.stage === 'dropped'));
            if (stuck.length) {
              const d = S.get('users', r.driver_id);
              for (const k of stuck) if (k.parent_id !== r.driver_id) await send(S.get('users', k.parent_id).phone, `Saath School Run: ${k.name} hasn't been marked as dropped yet. Call ${first(d.name)} on ${d.phone} to check.`, 'school_late');
              await send(d.phone, `Saath School Run: please mark ${stuck.map(k => k.name).join(', ')} as dropped, or call their parents.`, 'school_late');
              S.update('runs', r.id, { late_alerted: t });
            }
          }
        }
      }
    }

    // Demo only: the WhatsApp/SMS messages Saath sent to this user, so testers can see the alerts.
    async function myMessages(uid) {
      must(exposeOtp, 404, 'NOT_AVAILABLE', 'Not available');
      const u = user(uid);
      return S.find('notifications', { to_phone: u.phone }).sort((a, b) => b.created_at - a.created_at).slice(0, 30).map(n => ({ text: n.text, kind: n.kind, at: n.created_at }));
    }

    return {
      tick,
      api: { myMessages,
        schoolPools: listPools, schoolCreate: createPool, schoolJoin: joinPool, schoolLeave: leavePool, schoolPool: poolDetail,
        schoolDay: setDay, schoolMe: updateMe, schoolStart: startRun, schoolCheckin: checkin, schoolLocation: runLocation, schoolRun: getRun, schoolPractice: practiceRun
      }
    };
  }

  return { createSchoolRun };
});
