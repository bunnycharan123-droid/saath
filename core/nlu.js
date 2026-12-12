/*
 * Saath NLU: turns a free-text or spoken request into a trip.
 *   "KPHB to Hitec 9am" · "కూకట్‌పల్లి నుండి హైటెక్ సిటీ ఉదయం 9 గంటలకు" · "अमीरपेट से हाईटेक सिटी शाम 6 बजे" · "امیر پیٹ سے ہائی ٹیک سٹی"
 * Used by the WhatsApp bot (server) and voice search (browser). No dependencies.
 *   parse(text, { places: [{code, name}], now }) -> { lang, from, to, at, seats, intent, matched: [...] }
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SaathNlu = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Common names, spellings and scripts for Hyderabad places (English / Telugu / Hindi / Urdu).
  const ALIASES = {
    HTC: ['hitec', 'hitech', 'hi tech city', 'hitech city', 'hitec city', 'cyber towers', 'హైటెక్ సిటీ', 'హైటెక్', 'हाईटेक सिटी', 'हाइटेक सिटी', 'हाईटेक', 'ہائی ٹیک سٹی', 'ہائی ٹیک'],
    GCB: ['gachibowli', 'gachibouli', 'gachi bowli', 'గచ్చిబౌలి', 'गच्चीबौली', 'गाचीबौली', 'گچی باؤلی'],
    MDP: ['madhapur', 'madapur', 'మాదాపూర్', 'माधापुर', 'मादापुर', 'مادھاپور'],
    KDP: ['kondapur', 'కొండాపూర్', 'कोंडापुर', 'کونڈاپور'],
    FND: ['financial district', 'fin district', 'fd', 'ఫైనాన్షియల్ డిస్ట్రిక్ట్', 'फाइनेंशियल डिस्ट्रिक्ट', 'فنانشل ڈسٹرکٹ'],
    NKG: ['nanakramguda', 'nanakram guda', 'నానక్‌రామ్‌గూడ', 'నానక్రామ్‌గూడ', 'नानकरामगुडा'],
    KKP: ['kokapet', 'కోకాపేట్', 'कोकापेट'],
    MNK: ['manikonda', 'మణికొండ', 'मणिकोंडा'],
    KPY: ['kukatpally', 'kukatpalli', 'kkp', 'కూకట్‌పల్లి', 'కూకట్పల్లి', 'कूकटपल्ली', 'कुकटपल्ली', 'کوکٹ پلی', 'کوکٹپلی'],
    KPH: ['kphb', 'kphb colony', 'k p h b', 'కేపీహెచ్‌బీ', 'కెపిహెచ్‌బి', 'केपीएचबी', 'کے پی ایچ بی'],
    MYP: ['miyapur', 'మియాపూర్', 'मियापुर', 'میاں پور', 'میاپور'],
    LGP: ['lingampally', 'lingampalli', 'లింగంపల్లి', 'लिंगमपल्ली', 'لنگم پلی'],
    BCP: ['bachupally', 'bachupalli', 'బాచుపల్లి', 'बाचुपल्ली'],
    AMP: ['ameerpet', 'amirpet', 'అమీర్‌పేట్', 'అమీర్పేట', 'अमीरपेट', 'امیر پیٹ', 'امیرپیٹ'],
    BGP: ['begumpet', 'బేగంపేట్', 'బేగంపేట', 'बेगमपेट', 'بیگم پیٹ'],
    BJH: ['banjara hills', 'banjara', 'బంజారా హిల్స్', 'बंजारा हिल्स', 'بنجارہ ہلز'],
    JBH: ['jubilee hills', 'jubilee', 'జూబ్లీ హిల్స్', 'जुबली हिल्स', 'جوبلی ہلز'],
    PJG: ['panjagutta', 'punjagutta', 'పంజాగుట్ట', 'पंजागुट्टा', 'پنجہ گٹہ'],
    MHP: ['mehdipatnam', 'mehdipatnum', 'మెహదీపట్నం', 'मेहदीपट्टनम', 'मेहदीपटनम', 'مہدی پٹنم'],
    SRN: ['sr nagar', 's r nagar', 'srnagar', 'ఎస్ఆర్ నగర్', 'ఎస్.ఆర్.నగర్', 'एसआर नगर', 'ایس آر نگر'],
    SC: ['secunderabad', 'secunderabad station', 'secbad', "sec'bad", 'scb', 'సికింద్రాబాద్', 'सिकंदराबाद', 'सिकन्दराबाद', 'سکندرآباد', 'سکندر آباد'],
    TNK: ['tarnaka', 'తార్నాక', 'तारनाका', 'ترناکا'],
    MKG: ['malkajgiri', 'మల్కాజిగిరి', 'मल्काजगिरी', 'ملکاجگیری'],
    ALW: ['alwal', 'అల్వాల్', 'अलवाल', 'الوال'],
    KMP: ['kompally', 'kompalli', 'కొంపల్లి', 'कोम्पल्ली', 'کومپلی'],
    LLG: ['lalaguda', 'lalagudem', 'లాలాగూడ', 'लालागुडा', 'لالہ گوڈا'],
    UPL: ['uppal', 'ఉప్పల్', 'उप्पल', 'اپل'],
    LBN: ['lb nagar', 'l b nagar', 'lbnagar', 'ఎల్బీ నగర్', 'ఎల్‌బీ నగర్', 'एलबी नगर', 'ایل بی نگر'],
    DSN: ['dilsukhnagar', 'dilsukh nagar', 'dsnr', 'దిల్‌సుఖ్‌నగర్', 'దిల్సుఖ్‌నగర్', 'दिलसुखनगर', 'دلسکھ نگر'],
    HBG: ['habsiguda', 'హబ్సిగూడ', 'हब्सीगुडा', 'حبسی گوڈا'],
    CHM: ['charminar', 'old city', 'చార్మినార్', 'चारमीनार', 'चार मीनार', 'چارمینار', 'چار مینار'],
    ABD: ['abids', 'ఆబిడ్స్', 'आबिड्स', 'عابڈز'],
    KTI: ['koti', 'kothi', 'కోఠి', 'कोठी', 'کوٹھی'],
    RGI: ['airport', 'rgia', 'rgi airport', 'shamshabad airport', 'ఎయిర్‌పోర్ట్', 'ఎయిర్పోర్ట్', 'విమానాశ్రయం', 'एयरपोर्ट', 'हवाई अड्डा', 'ایئرپورٹ', 'ہوائی اڈہ'],
    ATP: ['attapur', 'అత్తాపూర్', 'अत्तापुर', 'عطا پور'],
    RJN: ['rajendranagar', 'rajendra nagar', 'రాజేంద్రనగర్', 'राजेंद्रनगर', 'راجندر نگر'],
    KCG: ['kacheguda', 'kacheguda station', 'కాచిగూడ', 'काचीगुडा', 'کاچی گوڈا'],
    HYB: ['nampally', 'hyderabad station', 'hyderabad deccan', 'నాంపల్లి', 'नामपल्ली', 'نامپلی']
  };
  const WORDS = {
    from: ['from', 'నుండి', 'నుంచి', 'से', 'سے'],
    to: ['to', 'కి', 'కు', 'వరకు', 'तक', 'को', 'تک', 'کو'],
    tomorrow: ['tomorrow', 'tmrw', 'tmr', 'రేపు', 'कल', 'کل'],
    now: ['now', 'right now', 'asap', 'ippudu', 'ఇప్పుడు', 'अभी', 'ابھی'],
    am: ['am', 'a.m', 'morning', 'ఉదయం', 'పొద్దున', 'सुबह', 'صبح'],
    pm: ['pm', 'p.m', 'evening', 'afternoon', 'night', 'సాయంత్రం', 'మధ్యాహ్నం', 'రాత్రి', 'शाम', 'दोपहर', 'रात', 'شام', 'دوپہر', 'رات'],
    home: ['home', 'ఇంటికి', 'ఇల్లు', 'घर', 'گھر'],
    office: ['office', 'work', 'ఆఫీస్', 'ఆఫీసు', 'ऑफिस', 'दफ्तर', 'آفس', 'دفتر']
  };

  const digits = s => s.replace(/[౦-౯]/g, c => c.charCodeAt(0) - 0x0C66).replace(/[०-९]/g, c => c.charCodeAt(0) - 0x0966).replace(/[۰-۹]/g, c => c.charCodeAt(0) - 0x06F0).replace(/[٠-٩]/g, c => c.charCodeAt(0) - 0x0660);
  const norm = s => digits(String(s || '')).replace(/[‌‍]/g, '').toLowerCase().replace(/(\d)[.:](\d)/g, '$1:$2').replace(/[,!?;"“”'’()]|[.:](?!\d)|(?<!\d)[.:]/g, ' ').replace(/\s+/g, ' ').trim();
  const has = (t, list) => list.some(w => new RegExp(`(^|\\s)${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|\\s)`, 'u').test(t) || (!/^[a-z0-9 .']+$/.test(w) && t.includes(w)));

  function detectLang(text) {
    if (/[ఀ-౿]/.test(text)) return 'te';
    if (/[ऀ-ॿ]/.test(text)) return 'hi';
    if (/[؀-ۿ]/.test(text)) return 'ur';
    return 'en';
  }

  function findPlaces(t, places) {
    const cands = [];
    const push = (code, alias) => {
      const a = norm(alias); if (!a || a.length < 2) return;
      let i = -1;
      while ((i = t.indexOf(a, i + 1)) !== -1) {
        const before = t[i - 1], after = t[i + a.length];
        const latin = /^[a-z0-9 ]+$/.test(a);
        if (latin && ((before && /[a-z0-9]/.test(before)) || (after && /[a-z0-9]/.test(after)))) continue;
        cands.push({ code, at: i, len: a.length });
      }
    };
    for (const p of places) push(p.code, p.name);
    for (const [code, list] of Object.entries(ALIASES)) if (places.some(p => p.code === code)) list.forEach(a => push(code, a));
    // longest match wins at each position, no overlaps
    cands.sort((a, b) => a.at - b.at || b.len - a.len);
    const out = [];
    for (const c of cands) if (!out.some(o => c.at < o.at + o.len && o.at < c.at + c.len)) out.push(c);
    return out;
  }

  function parseTime(t, now) {
    const base = new Date(now);
    if (has(t, WORDS.now)) return { at: now, explicit: true };
    let day = 0;
    if (has(t, WORDS.tomorrow)) day = 1;
    const m = /(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a m|p m)?/.exec(t.replace(/\b(\d{1,2})\s*(seats?|సీట్లు|सीट|سیٹ)/g, ''));
    if (!m) return day ? { at: new Date(base.getFullYear(), base.getMonth(), base.getDate() + day, 9, 0).getTime(), explicit: false } : { at: null, explicit: false };
    let h = +m[1], min = +(m[2] || 0);
    if (h > 23 || min > 59) return { at: null, explicit: false };
    const mer = (m[3] || '').replace(' ', '');
    if (mer === 'pm' || (!mer && has(t, WORDS.pm))) { if (h < 12) h += 12; }
    else if (mer === 'am' || has(t, WORDS.am)) { if (h === 12) h = 0; }
    else if (h >= 1 && h <= 6) h += 12; // "6" on its own means 6 pm for a commute
    let at = new Date(base.getFullYear(), base.getMonth(), base.getDate() + day, h, min).getTime();
    if (!day && at < now - 30 * 6e4) at += 864e5; // a time already past today means tomorrow
    return { at, explicit: true };
  }

  function parse(text, { places = [], now = Date.now(), home = null, office = null } = {}) {
    const lang = detectLang(text), t = norm(text);
    const out = { lang, from: null, to: null, at: null, seats: 1, intent: 'trip', matched: [] };
    if (/^\s*[1-9]\s*$/.test(t)) return { ...out, intent: 'choose', choice: +t };
    if (/^(hi|hello|hey|help|menu|start|namaste|namaskaram|నమస్కారం|नमस्ते|سلام|ہیلو)\b/.test(t)) return { ...out, intent: 'help' };
    if (/^(trips|my trips|bookings|my rides|నా ట్రిప్స్|मेरी यात्राएं|میری بکنگ)/.test(t)) return { ...out, intent: 'trips' };
    if (/^(cancel|రద్దు|रद्द|منسوخ)/.test(t)) return { ...out, intent: 'cancel', choice: +((/\d+/.exec(t) || [])[0] || 0) || null };
    const ps = findPlaces(t, places);
    const fromIdx = WORDS.from.map(w => t.indexOf(norm(w))).filter(i => i >= 0);
    let from = null, to = null;
    if (ps.length >= 2) {
      [from, to] = [ps[0], ps[1]];
      // "to X from Y": the place right after "from" (English) is the pickup.
      const fe = /\bfrom\s+/.exec(t);
      if (fe && ps[1].at > fe.index && ps[0].at < fe.index) [from, to] = [ps[1], ps[0]];
      out.from = from.code; out.to = to.code;
    } else if (ps.length === 1) {
      const p = ps[0];
      // Telugu/Hindi/Urdu put the postposition after the place: "X నుండి" / "X से" / "X سے" marks the pickup.
      const after = t.slice(p.at + p.len, p.at + p.len + 8).trim();
      const isFrom = /^(నుండి|నుంచి|से|سے)/.test(after) || (/\bfrom\s*$/.test(t.slice(0, p.at)));
      if (isFrom) out.from = p.code; else out.to = p.code;
    }
    if (!out.to && has(t, WORDS.office) && office) out.to = office;
    if (!out.to && has(t, WORDS.home) && home) out.to = home;
    if (!out.from && out.to && home && out.to !== home) out.from = home;
    if (!out.from && out.to === home && office) out.from = office;
    const s = /(\d)\s*(seats?|సీట్లు|सीट|سیٹ|people|persons)/.exec(t); if (s) out.seats = Math.min(4, Math.max(1, +s[1]));
    const tm = parseTime(t, now); out.at = tm.at; out.timeGiven = tm.explicit;
    out.matched = ps.map(p => p.code);
    void fromIdx;
    return out;
  }

  return { parse, detectLang, ALIASES, norm };
});
