// Demo driver for the voice-panel mockups: cycles through call states with fake levels and text.
// Each mockup provides handlers: state(name, label), level(mic, out), text(str), note(obj), reset().
window.Sim = function (h) {
  const LABEL = { idle: '点按钮开始说话', connecting: '接通中…', listening: '在听…', thinking: '在想…', speaking: '在说…', ended: '已结束' };
  const script = [
    ['idle', 1800],
    ['connecting', 1300],
    ['listening', 2600, { mic: true }],
    ['thinking', 900],
    ['speaking', 3000, { out: true, text: '这个月餐饮花了 1,280 元，预算还剩 720 元。' }],
    ['listening', 2200, { mic: true }],
    ['thinking', 800],
    ['speaking', 2600, { out: true, text: '记好了：午饭 35 元，支付宝。', note: { kind: '记账', text: '午饭 35 元 支付宝', state: '已发出' } }],
    ['listening', 2400, { mic: true }],
    ['ended', 2200],
  ];
  let i = -1, until = 0, cur = null, typed = '', t0 = 0, mic = 0, out = 0;
  function next() {
    i = (i + 1) % script.length;
    if (i === 0) { h.reset && h.reset(); }
    const [name, ms, opt = {}] = script[i];
    cur = { name, opt }; until = performance.now() + ms; t0 = performance.now(); typed = '';
    h.state(name, LABEL[name]);
    if (opt.note) setTimeout(() => h.note(opt.note), ms * 0.55);
  }
  function frame(now) {
    if (now > until) next();
    const k = (now - t0) / 1000;
    const tm = cur.opt.mic ? 0.25 + 0.55 * Math.abs(Math.sin(k * 5.3) * Math.sin(k * 1.7 + 1)) + Math.random() * 0.15 : 0;
    const to = cur.opt.out ? 0.3 + 0.5 * Math.abs(Math.sin(k * 6.1) * Math.cos(k * 2.3)) + Math.random() * 0.1 : 0;
    mic += (tm - mic) * 0.35; out += (to - out) * 0.35;
    h.level(mic, out, cur.name, k);
    if (cur.opt.text) {
      const n = Math.min(cur.opt.text.length, Math.floor(k * 14));
      if (n !== typed.length) { typed = cur.opt.text.slice(0, n); h.text(typed); }
    }
    requestAnimationFrame(frame);
  }
  next(); requestAnimationFrame(frame);
};

window.ICON = {
  mic: '<svg viewBox="0 0 24 24" width="30" height="30" fill="currentColor"><path d="M12 15a3.5 3.5 0 0 0 3.5-3.5v-6a3.5 3.5 0 1 0-7 0v6A3.5 3.5 0 0 0 12 15Zm6.25-3.5a.75.75 0 0 0-1.5 0 4.75 4.75 0 0 1-9.5 0 .75.75 0 0 0-1.5 0 6.25 6.25 0 0 0 5.5 6.2V20H9a.75.75 0 0 0 0 1.5h6a.75.75 0 0 0 0-1.5h-2.25v-2.3a6.25 6.25 0 0 0 5.5-6.2Z"/></svg>',
  stop: '<svg viewBox="0 0 24 24" width="26" height="26" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="3"/></svg>',
  down: '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>',
  gear: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/></svg>',
  check: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>',
};
